// kilocode_change - new file
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import * as path from "path"
import * as Tool from "../../tool/tool"
import * as Auth from "../../auth"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import * as Log from "@opencode-ai/core/util/log"
import { assertExternalDirectoryEffect } from "../../tool/external-directory"
import { Config } from "@/config/config"
import { MAX_BASE64_BYTES } from "@/image/image"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import { gatewayBase } from "@/kilocode/provider/uts-gateway"
import { serveAccount } from "@/kilocode/account/serve"
import { AccountError, GatewayReauthorizationRequired } from "@/kilocode/account/uts"
import DESCRIPTION from "./generate-image.txt"
import * as Images from "../image-generation"
import { Options } from "@opencode-ai/core/kilocode/image-generation"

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

function buildRequest(resolved: ResolvedProvider, prompt: string, model: string, images: string[]): ResolvedRequest {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  }
  if (resolved.provider === "openrouter") headers.Authorization = `Bearer ${resolved.token}`

  const content = images.length
    ? [{ type: "text", text: prompt }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))]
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
  ...Options.fields,
  prompt: Schema.String.annotate({ description: "Text description of the image to generate or the edits to apply" }),
  path: Schema.String.annotate({
    description: "Filesystem path (relative to the workspace) where the resulting image should be saved",
  }),
  image: Schema.optional(Schema.String).annotate({
    description:
      "Optional path (relative to the workspace) to an existing image to edit; supports PNG, JPG, JPEG, GIF, and WEBP",
  }),
  images: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMinLength(1))).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
  ).annotate({
    description:
      "Ordered reference image paths, relative to the workspace. Use either image or images, not both. Up to 10 references; custom endpoints support PNG/JPEG.",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Model ID to use for image generation. Omit to use the configured default.",
  }),
})

type Meta = {
  format?: ImageFormat
  filepath?: string
  provider?: "kilo" | "openrouter" | "custom"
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
          if (params.image != null && params.images != null) throw new Error("Provide either image or images, not both")
          const cfg = yield* configSvc.get()
          const custom = Images.source(yield* configSvc.getGlobal())
          const options = {
            size: params.size ?? custom?.options?.size,
            background: params.background ?? custom?.options?.background,
            seed: params.seed ?? custom?.options?.seed,
            steps: params.steps ?? custom?.options?.steps,
          }
          if (!custom && Object.values(options).some((value) => value != null))
            throw new Error("Image size, background, seed, and steps options require a custom Images API endpoint")
          const account = custom ? undefined : yield* Effect.promise(() => serveAccount.read())
          const resolved: ResolvedProvider | null = custom
            ? null
            : account?.state.state === "signed_in" && account.state.version !== undefined
              ? { url: `${gatewayBase()}/chat/completions`, provider: "kilo", version: account.state.version }
              : resolveProvider(process.env["OPENROUTER_API_KEY"])
          if (!custom && !resolved) {
            return {
              title: "Image generation unavailable",
              output: "Configure a custom image endpoint, log in to Kilo, or set OPENROUTER_API_KEY, then try again.",
              metadata: { error: "no-provider" } as Meta,
            }
          }

          const provider = resolved?.provider ?? "custom"
          yield* ctx.metadata({
            title: `Generate image "${params.prompt.slice(0, 60)}"`,
            metadata: { provider },
          })

          const paths = params.images ?? (params.image ? [params.image] : [])
          const limit = cfg.attachment?.image?.max_base64_bytes ?? MAX_BASE64_BYTES
          const max = Math.floor(limit / 4) * 3
          const input = yield* Effect.forEach(paths, (name) =>
            Effect.gen(function* () {
              const file = path.resolve(instance.directory, name)
              yield* assertExternalDirectoryEffect(ctx, file)
              yield* ctx.ask({
                permission: "read",
                patterns: [path.relative(instance.worktree, file)],
                always: ["*"],
                metadata: { filepath: file },
              })
              const ext = path.extname(file).slice(1).toLowerCase() || "png"
              const mime = `image/${ext === "jpg" ? "jpeg" : ext}`
              if (custom && mime !== "image/png" && mime !== "image/jpeg")
                throw new Error("Custom image edits support PNG and JPEG reference images")
              const blob = Bun.file(file)
              const error = () =>
                new Error(`Reference image ${name} exceeds the image attachment limit (${limit} base64 bytes)`)
              if (blob.size > max) return yield* Effect.fail(error())
              const bytes = yield* Effect.tryPromise(() => blob.slice(0, max + 1).bytes())
              if (bytes.byteLength > max) return yield* Effect.fail(error())
              return { bytes, mime, name: path.basename(file) }
            }),
          )
          const model =
            params.model ?? (custom ? custom.model : (cfg.experimental?.image_generation_model ?? DEFAULT_MODEL))
          yield* checkInference({
            credential:
              resolved?.provider === "kilo"
                ? ManagedInference.kilo(undefined, undefined, URL.parse(resolved.url))
                : { local: true },
          })
          let parsed: ReturnType<typeof parseImageResponse> = null
          if (custom) {
            parsed = yield* Images.generate(http, custom, {
              prompt: params.prompt,
              model,
              images: input,
              options,
              signal: ctx.abort,
            })
          } else if (resolved) {
            const req = buildRequest(
              resolved,
              params.prompt,
              model ?? DEFAULT_MODEL,
              input.map((image) => `data:${image.mime};base64,${Buffer.from(image.bytes).toString("base64")}`),
            )
            let status: number
            let text: string
            if (resolved.provider === "kilo") {
              const outcome = yield* Effect.result(
                Effect.tryPromise({
                  try: () =>
                    serveAccount.gateway(resolved.version, req.url, {
                      method: "POST",
                      headers: req.headers,
                      body: req.body,
                      signal: AbortSignal.any([ctx.abort, AbortSignal.timeout(300_000)]),
                    }),
                  catch: (error) => error,
                }),
              )
              if (outcome._tag === "Failure") {
                const failure = outcome.failure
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
                metadata: { provider, error: "http-error" } as Meta,
              }
            }

            parsed = parseImageResponse(text)
          }

          if (!parsed) {
            return {
              title: "Image generation produced no image",
              output: "The model did not return an image. Try a different prompt or model.",
              metadata: { provider, error: "no-image" } as Meta,
            }
          }

          const finalPath = ensureExtension(params.path, parsed.format)
          const cancelled = () => ({
            title: "Image generation cancelled",
            output: "The image generation was cancelled before the file was written.",
            metadata: { provider, error: "aborted" } as Meta,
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
              provider,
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
