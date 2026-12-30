// kilocode_change - new file
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import * as path from "path"
import { readFile } from "fs/promises"
import * as Tool from "../../tool/tool"
import * as Auth from "../../auth"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import * as Log from "@opencode-ai/core/util/log"
import { assertExternalDirectoryEffect } from "../../tool/external-directory"
import { Config } from "@/config/config"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import { gatewayBase, KeyRejected, keyGateway } from "@/kilocode/provider/uts-gateway"
import { serveAccount } from "@/kilocode/account/serve"
import { AccountError, GatewayReauthorizationRequired } from "@/kilocode/account/uts"
import DESCRIPTION from "./generate-image.txt"

const log = Log.create({ service: "tool.generate_image" })

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"

/** Fallback catalog used when the gateway is unreachable or the user is offline. */
export const FALLBACK_IMAGE_MODELS = [
  { value: "openrouter/auto", label: "Auto Router" },
  { value: "google/gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image" },
  { value: "google/gemini-3-pro-image-preview", label: "Gemini 3 Pro Image Preview" },
  { value: "openai/gpt-5-image", label: "GPT-5 Image" },
  { value: "openai/gpt-5-image-mini", label: "GPT-5 Image Mini" },
  { value: "black-forest-labs/flux.2-flex", label: "Black Forest Labs FLUX.2 Flex" },
  { value: "black-forest-labs/flux.2-pro", label: "Black Forest Labs FLUX.2 Pro" },
] as const

export const DEFAULT_MODEL = "openrouter/auto"

/** Kept for test compatibility. */
export const IMAGE_MODELS = FALLBACK_IMAGE_MODELS

export type ImageFormat = "png" | "jpeg"

const DATA_URL_RE = /^data:image\/(png|jpeg|jpg);base64,(.+)$/

export function parseImageResponse(body: string): { format: ImageFormat; base64: string } | null {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    return null
  }
  const choices = (json as any)?.choices
  const url = choices?.[0]?.message?.images?.[0]?.image_url?.url
  if (typeof url !== "string") return null
  const m = url.match(DATA_URL_RE)
  if (!m) return null
  const format = (m[1] === "jpg" ? "jpeg" : m[1]) as ImageFormat
  return { format, base64: m[2] }
}

export type ResolvedProvider =
  | { url: string; provider: "kilo"; version: string }
  | { url: string; provider: "openrouter"; token: string }

/** The BYOK OpenRouter fallback; a managed Kilo account is resolved separately through the UTS gateway. */
export function resolveProvider(openRouterKey: string | undefined): ResolvedProvider | null {
  if (openRouterKey) {
    return { url: OPENROUTER_URL, token: openRouterKey, provider: "openrouter" }
  }
  return null
}

/** Runs the write approval, then checks for a Stop that arrived while the user was deciding. */
export const writeAfterApproval = <AskError, AskContext, WriteError, WriteContext>(input: {
  ask: Effect.Effect<void, AskError, AskContext>
  abort: AbortSignal
  write: Effect.Effect<void, WriteError, WriteContext>
}) =>
  Effect.gen(function* () {
    yield* input.ask
    if (input.abort.aborted) return false
    yield* input.write
    return true
  })

export function ensureExtension(relPath: string, format: ImageFormat): string {
  const ext = format === "jpeg" ? "jpg" : format
  const match = relPath.match(/\.([a-z]+)$/i)
  if (!match) return `${relPath}.${ext}`
  const existing = match[1].toLowerCase()
  const imageExts = ["png", "jpg", "jpeg"]
  if (!imageExts.includes(existing)) return `${relPath}.${ext}`
  const matches = ext === "jpg" ? ["jpg", "jpeg"] : ["png"]
  if (matches.includes(existing)) return relPath
  return `${relPath.slice(0, -match[0].length)}.${ext}`
}

type ResolvedRequest = { url: string; headers: Record<string, string>; body: string }

function buildRequest(resolved: ResolvedProvider, prompt: string, model: string, inputImage?: string): ResolvedRequest {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  }
  if (resolved.provider === "openrouter") headers.Authorization = `Bearer ${resolved.token}`

  const content = inputImage
    ? [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: inputImage } },
      ]
    : prompt

  return {
    url: resolved.url,
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content }],
      modalities: ["image", "text"],
    }),
  }
}

const Parameters = Schema.Struct({
  prompt: Schema.String.annotate({ description: "Text description of the image to generate or the edits to apply" }),
  path: Schema.String.annotate({
    description: "Filesystem path (relative to the workspace) where the resulting image should be saved",
  }),
  image: Schema.optional(Schema.String).annotate({
    description:
      "Optional path (relative to the workspace) to an existing image to edit; supports PNG, JPG, JPEG, GIF, and WEBP",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Model ID to use for image generation. Omit to use the configured default.",
  }),
})

type Meta = {
  format?: ImageFormat
  filepath?: string
  provider?: "kilo" | "openrouter"
  error?: string
}

export const GenerateImageTool = Tool.define(
  "generate_image",
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const authSvc = yield* Auth.Service
    const configSvc = yield* Config.Service
    const http = yield* HttpClient.HttpClient
    const checkInference = ManagedInference.check(authSvc, configSvc)

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const instance = yield* InstanceState.context
          // KILO_API_KEY, when set, is the only Kilo credential: the saved login is neither read nor spent (D14).
          const key = keyGateway()
          if (key?.kind === "refused") {
            return {
              title: "Kilo API key not accepted",
              output: key.message,
              metadata: { provider: "kilo", error: "reauth" } as Meta,
            }
          }
          const account = key ? undefined : yield* Effect.promise(() => serveAccount.read())
          const resolved: ResolvedProvider | null = key
            ? { url: `${key.base}/chat/completions`, provider: "kilo", version: "static" }
            : account?.state.state === "signed_in" && account.state.version !== undefined
              ? { url: `${gatewayBase()}/chat/completions`, provider: "kilo", version: account.state.version }
              : resolveProvider(process.env["OPENROUTER_API_KEY"])
          if (!resolved) {
            return {
              title: "Image generation unavailable",
              output:
                "No image generation provider available. Log in to Kilo or set OPENROUTER_API_KEY, then try again.",
              metadata: { error: "no-provider" } as Meta,
            }
          }

          yield* ctx.metadata({
            title: `Generate image "${params.prompt.slice(0, 60)}"`,
            metadata: { provider: resolved.provider },
          })

          let inputImage: string | undefined
          if (params.image) {
            const imgPath = path.isAbsolute(params.image) ? params.image : path.join(instance.directory, params.image)
            yield* assertExternalDirectoryEffect(ctx, imgPath)
            const buf = yield* Effect.tryPromise(() => readFile(imgPath))
            const ext = path.extname(imgPath).slice(1).toLowerCase() || "png"
            const mime = ext === "jpg" ? "jpeg" : ext
            inputImage = `data:image/${mime};base64,${buf.toString("base64")}`
          }

          const cfg = yield* configSvc.get()
          const model = params.model ?? cfg.experimental?.image_generation_model ?? DEFAULT_MODEL
          const req = buildRequest(resolved, params.prompt, model, inputImage)

          yield* checkInference({
            credential:
              resolved.provider === "kilo"
                ? ManagedInference.kilo(undefined, undefined, URL.parse(req.url))
                : { local: true },
          })
          let status: number
          let text: string
          if (resolved.provider === "kilo") {
            const outcome = yield* Effect.result(
              Effect.tryPromise({
                try: () => {
                  const init = {
                    method: "POST",
                    headers: req.headers,
                    body: req.body,
                    signal: AbortSignal.any([ctx.abort, AbortSignal.timeout(300_000)]),
                  }
                  return key ? key.fetch(req.url, init) : serveAccount.gateway(resolved.version, req.url, init)
                },
                catch: (error) => error,
              }),
            )
            if (outcome._tag === "Failure") {
              const failure = outcome.failure
              if (failure instanceof KeyRejected) {
                return {
                  title: "Kilo API key not accepted",
                  output: failure.message,
                  metadata: { provider: "kilo", error: "reauth" } as Meta,
                }
              }
              const credential =
                failure instanceof GatewayReauthorizationRequired ||
                (failure instanceof AccountError &&
                  (failure.reason === "inactive" ||
                    failure.reason === "reconnect_required" ||
                    failure.reason === "not_available_in_this_mode"))
              const message =
                failure instanceof AccountError && failure.reason === "inactive"
                  ? "Your Kilo sign-in is inactive. Run `kilo account logout`, then `kilo account login`."
                  : failure instanceof Error
                    ? failure.message
                    : "Image generation request failed."
              if (credential) {
                return {
                  title: "Kilo sign-in required",
                  output: message,
                  metadata: { provider: "kilo", error: "reauth" } as Meta,
                }
              }
              return {
                title: "Kilo image generation is temporarily unavailable",
                output: message,
                metadata: { provider: "kilo", error: "transient" } as Meta,
              }
            }
            status = outcome.success.status
            text = yield* Effect.promise(() => outcome.success.text())
          } else {
            const result = yield* http.execute(
              HttpClientRequest.post(req.url).pipe(
                HttpClientRequest.setHeaders(req.headers),
                HttpClientRequest.bodyText(req.body, "application/json"),
              ),
            )
            status = result.status
            text = yield* result.text
          }

          if (status < 200 || status >= 300) {
            log.warn("image generation failed", { status, errText: text.slice(0, 200) })
            return {
              title: "Image generation failed",
              output: `Image generation request failed (HTTP ${status}).`,
              metadata: { provider: resolved.provider, error: "http-error" } as Meta,
            }
          }

          const parsed = parseImageResponse(text)
          if (!parsed) {
            return {
              title: "Image generation produced no image",
              output: "The model did not return an image. Try a different prompt or model.",
              metadata: { provider: resolved.provider, error: "no-image" } as Meta,
            }
          }

          const finalPath = ensureExtension(params.path, parsed.format)
          const cancelled = () => ({
            title: "Image generation cancelled",
            output: "The image generation was cancelled before the file was written.",
            metadata: { provider: resolved.provider, error: "aborted" } as Meta,
          })
          if (ctx.abort.aborted) return cancelled()
          const absPath = path.isAbsolute(finalPath) ? finalPath : path.join(instance.directory, finalPath)
          yield* assertExternalDirectoryEffect(ctx, absPath)
          if (ctx.abort.aborted) return cancelled()
          const written = yield* writeAfterApproval({
            ask: ctx.ask({
              permission: "write",
              patterns: [path.relative(instance.worktree, absPath)],
              always: ["*"],
              metadata: { filepath: absPath },
            }),
            abort: ctx.abort,
            // Decode only after the final abort check has passed.
            write: Effect.suspend(() => fs.writeWithDirs(absPath, Buffer.from(parsed.base64, "base64"))),
          })
          if (!written) return cancelled()

          return {
            title: path.relative(instance.worktree, absPath),
            output: `Image saved to ${finalPath}.`,
            metadata: {
              format: parsed.format,
              filepath: absPath,
              provider: resolved.provider,
            } as Meta,
            // Inline data so clients can render the image: the processor drops non-data image
            // attachments, and webviews cannot load workspace file:// URLs.
            attachments: [
              {
                type: "file" as const,
                mime: `image/${parsed.format}`,
                url: `data:image/${parsed.format};base64,${parsed.base64}`,
                filename: path.basename(absPath),
              },
            ],
          }
        }).pipe(Effect.orDie),
    }
  }),
)
