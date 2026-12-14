export * as GatewayRouters from "./routers.js"

import { KiloCustomRouter } from "@kilocode/gateway-core"
import type { RpcCallContext, RpcHandlers } from "@opencode/plugin/effect/rpc"
import type { SessionDomain, SessionHooks } from "@opencode/plugin/effect/session"
import type { Credential } from "@opencode/schema/credential"
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Model } from "@opencode/schema/model"
import type { Provider } from "@opencode/schema/provider"
import { Effect, Schema, Scope } from "effect"
import { GatewayRefusal } from "./refusal.js"

// Custom auto routers (ADR 0005, v1 #15183 and #15245). The routing decision and the Cloud contract live in
// KiloCustomRouter (@kilocode/gateway-core); this file maps v2 requests, catalog models, and credentials onto them.

type Route = SessionHooks["route"]

export interface RouteInput {
  readonly account: KiloCustomRouter.Account | undefined
  /** The client pick of each session's current request per kind, for `stamp`. */
  readonly routes: Map<string, { readonly provider: string; readonly model: string }>
  readonly models: Effect.Effect<readonly Model.Info[]>
  readonly machineID: Effect.Effect<string | undefined>
  /** Runs before the first request to a client pick's provider, to set up `stamp` for it. */
  readonly onClient?: (providerID: string) => Effect.Effect<void>
}

// A custom router with a client entry this client can serve asks the routing worker for a decision, then sends the
// request to the picked model itself. Without a servable client entry the custom model ID goes to the Gateway.
// v1 resolved the pick in session/llm.ts before the request was built.
export function route(event: Route, input: RouteInput) {
  // A title request runs next to the primary step of the same session, so each request kind has its own route.
  const key = `${event.sessionID}:${event.kind}`
  return Effect.gen(function* () {
    input.routes.delete(key)
    if (event.model.providerID !== "kilo" || !KiloCustomRouter.parseModelID(event.model.id)) return
    // No client-side router authority (an organization-scoped selection has none): the custom model ID goes to
    // the Gateway unchanged instead of failing the request with `resolve`'s unauthorized.
    if (!input.account) return
    const models = yield* input.models
    const servable = (entry: { readonly provider: string; readonly model: string }) =>
      models.some((model) => model.providerID === entry.provider && model.id === entry.model)
    const pick = yield* KiloCustomRouter.resolve({
      account: input.account,
      modelID: event.model.id,
      messages: openaiMessages(event.messages),
      tools: openaiTools(event.tools),
      sessionID: event.sessionID,
      requestID: event.messages.findLast((message) => message.role === "user")?.id,
      mode: event.agent,
      machineID: yield* input.machineID,
      servable,
    })
    if (!pick) return
    const base = models.find((model) => model.providerID === event.model.providerID && model.id === event.model.id)
    const routed = target({ ...pick, variant: pick.variant ?? event.model.variant ?? null }, base, models)
    if (!routed)
      return yield* Effect.fail(new Error(KiloCustomRouter.errorMessage("custom_router_unavailable", event.model.id)))
    event.target = routed
    if (pick.kind !== "client") return
    if (input.routes.size >= 500) input.routes.delete(input.routes.keys().next().value!)
    input.routes.set(key, { provider: pick.provider, model: pick.model })
    if (input.onClient) yield* input.onClient(pick.provider)
  }).pipe(Effect.orDie)
}

/**
 * Dispatches custom-router decisions during inference. The response stamp runs only for providers that served a
 * client pick, so other providers keep the plain request path (a session HTTP hook makes the request builder copy
 * every request body). The hooks live in the activation scope, so a reload disposes them with the rest of the plugin.
 */
export function hook(
  session: Pick<SessionDomain, "hook">,
  input: Omit<RouteInput, "account" | "routes" | "onClient"> & {
    readonly account: () => KiloCustomRouter.Account | undefined
  },
) {
  return Effect.gen(function* () {
    const scope = yield* Scope.Scope
    const routes = new Map<string, { provider: string; model: string }>()
    const onClient = stampOnce(routes, (providerID, handler) =>
      session.hook("http.response", handler, { providerID }).pipe(Effect.provideService(Scope.Scope, scope), Effect.asVoid),
    )
    // No provider filter: every request clears the session's previous client route, so a later direct request to
    // the same provider is never stamped. `route` itself only routes `kilo` custom routers.
    yield* session.hook("route", (event) =>
      route(event, { account: input.account(), routes, models: input.models, machineID: input.machineID, onClient }),
    )
  })
}

/**
 * The `onClient` of one Gateway plugin: the first client pick a provider serves installs the response
 * stamp for that provider (through the caller's scoped `register`), and later picks reuse it, so providers
 * that never serve a client pick keep the plain request path.
 */
export function stampOnce<E>(
  routes: RouteInput["routes"],
  register: (
    providerID: string,
    handler: (event: SessionHooks["http.response"]) => Effect.Effect<void>,
  ) => Effect.Effect<void, E>,
) {
  const stamped = new Set<string>()
  return (providerID: string) =>
    stamped.has(providerID)
      ? Effect.void
      : Effect.sync(() => stamped.add(providerID)).pipe(
          Effect.andThen(register(providerID, (event) => Effect.sync(() => stamp(event, routes)))),
        )
}

// A client pick runs on the owner's own provider, so the served model cannot come from a Gateway response. As on v1,
// record the model the provider reports, else the routed model: stamp it on the usage, as the Gateway stream does, so
// the step stores it as the routed model.
export function stamp(event: SessionHooks["http.response"], routes: RouteInput["routes"]) {
  const route = routes.get(`${event.sessionID}:${event.kind}`)
  if (!route || route.provider !== event.model.providerID || event.response.status >= 400) return
  const body = event.response.body
  if (!body || !(event.response.headers.get("content-type") ?? "").includes("text/event-stream")) return
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const state = { buffer: "", reported: undefined as string | undefined }
  const line = (raw: string) => {
    const end = raw.endsWith("\r") ? "\r" : ""
    const text = end ? raw.slice(0, -1) : raw
    if (!text.startsWith("data:")) return raw
    const payload = parse(text.slice("data:".length).trim())
    if (!payload) return raw
    const reported = [payload.model, record(payload.response)?.model, record(payload.message)?.model].find(
      (value): value is string => typeof value === "string" && value.length > 0,
    )
    state.reported = reported ?? state.reported
    const routedModelID = state.reported ?? route.model
    const withUsage = (value: Record<string, unknown>) => {
      const usage = record(value.usage)
      return usage ? { ...value, usage: { ...usage, routedModelID } } : value
    }
    const next = {
      ...withUsage(payload),
      ...(record(payload.response) ? { response: withUsage(record(payload.response)!) } : {}),
      ...(record(payload.message) ? { message: withUsage(record(payload.message)!) } : {}),
    }
    return JSON.stringify(next) === JSON.stringify(payload) ? raw : `data: ${JSON.stringify(next)}${end}`
  }
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const lines = (state.buffer + decoder.decode(chunk, { stream: true })).split("\n")
        state.buffer = lines.pop() ?? ""
        // A chunk without a line end only fills the buffer: an empty write here would end the pending SSE event.
        if (lines.length > 0) controller.enqueue(encoder.encode(lines.map((item) => line(item)).join("\n") + "\n"))
      },
      flush(controller) {
        const rest = state.buffer + decoder.decode()
        if (rest) controller.enqueue(encoder.encode(line(rest)))
      },
    }),
  )
  // The body is decoded and its length changes, so the upstream length and encoding no longer apply.
  const headers = new Headers(event.response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  event.response = new Response(stream, {
    status: event.response.status,
    statusText: event.response.statusText,
    headers,
  })
}

function parse(text: string) {
  try {
    return record(JSON.parse(text))
  } catch {
    return undefined
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

type Methods = RpcHandlers<typeof KiloGatewayRpc.Definition>
type RouterMethod = Extract<keyof Methods, `routers.${string}`>
// Every `routers.*` method has the same errors.
type RouterContext = RpcCallContext<(typeof KiloGatewayRpc.Definition.methods)["routers.list"]>

export interface HandlerInput {
  readonly account: () => KiloCustomRouter.Account | undefined
  readonly models: Effect.Effect<readonly Model.Info[]>
  readonly provider: EvalConfigInput["provider"]
  readonly credential: EvalConfigInput["credential"]
}

// The `routers.*` methods of the `kilocode.gateway` RPC: the Cloud routes in the resolved Gateway account scope.
export function handlers(input: HandlerInput): Pick<Methods, RouterMethod | keyof typeof GatewayRefusal.legacyAccountHandlers> {
  const call = <A>(context: RouterContext, run: (account: KiloCustomRouter.Account) => Effect.Effect<A, Error>) =>
    Effect.gen(function* () {
      const account = input.account()
      if (!account)
        return yield* Effect.fail(context.error("unauthorized", KiloCustomRouter.errorMessage("unauthorized")))
      return yield* run(account).pipe(
        Effect.mapError((error) =>
          // A Cloud error carries its specific message; a local error (a missing model) is already one.
          context.error(
            "router",
            error instanceof KiloCustomRouter.RequestError ? KiloCustomRouter.describe(error) : error.message,
            {
              code: error instanceof KiloCustomRouter.RequestError ? error.code : "internal_error",
              ...(error instanceof KiloCustomRouter.RequestError && error.retryAt ? { retryAt: error.retryAt } : {}),
            },
          ),
        ),
      )
    })
  const reference = (router: string) => {
    const resolved = KiloCustomRouter.resolveReference(router)
    return resolved
      ? Effect.succeed(resolved.reference)
      : Effect.fail(new Error(`Not a custom router: "${router}". Use \`kilo-auto/custom/<slug>\` or a slug.`))
  }
  const target = (model: string) => {
    const separator = model.indexOf("/")
    return separator > 0 && separator < model.length - 1
      ? Effect.succeed({ provider: model.slice(0, separator), model: model.slice(separator + 1) })
      : Effect.fail(new Error(`Expected <provider>/<model>, got "${model}"`))
  }
  return {
    ...GatewayRefusal.legacyAccountHandlers,
    "routers.list": (_, context) => call(context, (account) => KiloCustomRouter.list(account)),
    "routers.add": (args, context) =>
      call(context, (account) =>
        Effect.gen(function* () {
          const ref = yield* reference(args.router)
          const wanted = yield* target(args.model)
          const model = (yield* input.models).find(
            (item) => item.providerID === wanted.provider && item.id === wanted.model,
          )
          if (!model)
            return yield* Effect.fail(
              new Error(`Model ${args.model} is not configured in this CLI. Check \`kilo models\`.`),
            )
          return yield* KiloCustomRouter.register(account, ref, KiloCustomRouter.clientEntry(clientModel(model)))
        }),
      ),
    "routers.remove": (args, context) =>
      call(context, (account) =>
        Effect.gen(function* () {
          return yield* KiloCustomRouter.remove(account, yield* reference(args.router), yield* target(args.model))
        }),
      ),
    "routers.evalPlan": (args, context) =>
      call(context, (account) => KiloCustomRouter.evalPlan(account, args.routerID)),
    "routers.evalCase": (args, context) =>
      call(context, (account) => KiloCustomRouter.evalCase(account, args.routerID, args.caseID)),
    "routers.evalConfig": (args, context) =>
      call(context, (account) =>
        Effect.gen(function* () {
          const entry = yield* Schema.decodeUnknownEffect(KiloCustomRouter.EntryRef)(args.entry).pipe(
            Effect.mapError(() => new Error("Invalid custom router entry")),
          )
          return yield* evalConfig({ ...input, entry, account, models: yield* input.models })
        }),
      ),
    "routers.evalResult": (args, context) =>
      call(context, (account) => KiloCustomRouter.evalResult(account, args.result)),
  }
}

/** The model a decision names, with the decision header on Gateway picks. */
// A decision without a variant keeps the variant selected for the router, as on v1. A variant the model does not
// have is dropped, because v2 fails a request with an unknown variant.
export function target(pick: KiloCustomRouter.Resolution, base: Model.Info | undefined, models: readonly Model.Info[]) {
  if (pick.kind === "client") {
    const model = models.find((item) => item.providerID === pick.provider && item.id === pick.model)
    return model ? { model, ...variant(model, pick.variant) } : undefined
  }
  // The Gateway catalog can omit a model the decision still names, for example a direct-BYOK entry the owner key
  // serves. Keep the router's request shape and let the Gateway resolve the concrete ID.
  const known = models.find((item) => item.providerID === "kilo" && item.id === pick.model)
  const model =
    known ?? (base ? { ...base, id: Model.ID.make(pick.model), modelID: Model.ID.make(pick.model) } : undefined)
  if (!model) return undefined
  // The Gateway verifies the signed decision and records the custom router as the auto model.
  return {
    model: { ...model, headers: { ...model.headers, [KiloCustomRouter.DECISION_HEADER]: pick.decisionId } },
    ...variant(model, pick.variant),
  }
}

function variant(model: Model.Info, id: string | null) {
  return id && model.variants.some((item) => item.id === id) ? { variant: Model.VariantID.make(id) } : {}
}

/** The router metadata of a catalog model, as `kilo auto router add` registers it. */
export function clientModel(model: Model.Info): KiloCustomRouter.ClientModel {
  const cost = model.cost.find((item) => item.tier === undefined) ?? model.cost[0]
  return {
    provider: model.providerID,
    model: model.id,
    variants: model.variants.map((item) => item.id),
    context: model.limit.context,
    input: modalities(model.capabilities.input),
    toolCall: model.capabilities.tools,
    reasoning: model.variants.length > 0 || model.compatibility?.reasoningField !== undefined,
    ...(cost
      ? { cost: { input: cost.input, output: cost.output, cacheRead: cost.cache.read, cacheWrite: cost.cache.write } }
      : {}),
  }
}

function modalities(values: readonly string[]) {
  return [...new Set(values.map((value) => (value === "application/pdf" ? "pdf" : value.split("/")[0]!)))]
}

// The routing worker classifies the request exactly as the Gateway does, so
// client and Gateway decisions share one normalization. It receives OpenAI-format messages and tools.
// Like v1, it gets the conversation without the agent system prompt.
export function openaiMessages(messages: Route["messages"]): unknown[] {
  return messages.flatMap((message): unknown[] => {
    if (message.role === "system")
      return [
        {
          role: "system",
          content: message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
        },
      ]
    if (message.role === "user") return [{ role: "user", content: userContent(message.content) }]
    if (message.role === "assistant") return [assistantContent(message.content)]
    return message.content.flatMap((part) =>
      part.type === "tool-result" ? [{ role: "tool", tool_call_id: part.id, content: toolResult(part.result) }] : [],
    )
  })
}

export function openaiTools(tools: Route["tools"]): unknown[] {
  return Object.entries(tools).map(([name, tool]) => ({
    type: "function",
    function: { name, description: tool.description, parameters: tool.input },
  }))
}

type Part = Route["messages"][number]["content"][number]

function userContent(content: readonly Part[]): string | unknown[] {
  const parts = content.flatMap((part): unknown[] => {
    if (part.type === "text") return [{ type: "text", text: part.text }]
    if (part.type !== "media") return []
    const file = filePart(part.media, part.filename ?? "")
    return file ? [file] : []
  })
  return parts.length > 0 ? parts : ""
}

// Mirrors the Gateway provider's file conversion (@openrouter/ai-sdk-provider), so the classifier sees the attachment
// the selected model receives.
function filePart(media: Extract<Part, { type: "media" }>["media"], filename: string): unknown {
  const inline = media.inline()
  const url = inline?.dataUrl ?? (media.source.type === "url" ? media.source.url : undefined)
  if (!url) return undefined
  const mime = media.mediaType
  if (mime.startsWith("image/")) return { type: "image_url", image_url: { url } }
  if (mime.startsWith("video/")) return { type: "video_url", video_url: { url } }
  if (mime.startsWith("audio/")) {
    // #15245: the Gateway provider rejects an unmapped format, so the
    // classifier skips that part. Own keys only: `constructor` or `__proto__` are not formats.
    const sub = mime.slice("audio/".length)
    if (!Object.hasOwn(AUDIO_FORMATS, sub)) return undefined
    return { type: "input_audio", input_audio: { data: inline?.base64 ?? url, format: AUDIO_FORMATS[sub] } }
  }
  return { type: "file", file: { filename, file_data: url } }
}

// Copy of MIME_TO_FORMAT in @openrouter/ai-sdk-provider.
const AUDIO_FORMATS: Record<string, string> = {
  mpeg: "mp3",
  mp3: "mp3",
  "x-wav": "wav",
  wave: "wav",
  wav: "wav",
  ogg: "ogg",
  vorbis: "ogg",
  aac: "aac",
  "x-aac": "aac",
  m4a: "m4a",
  "x-m4a": "m4a",
  mp4: "m4a",
  aiff: "aiff",
  "x-aiff": "aiff",
  flac: "flac",
  "x-flac": "flac",
  pcm16: "pcm16",
  pcm24: "pcm24",
}

function assistantContent(content: readonly Part[]) {
  const text = content.flatMap((part) => (part.type === "text" ? [part.text] : []))
  const calls = content.flatMap((part) =>
    part.type === "tool-call"
      ? [{ id: part.id, type: "function", function: { name: part.name, arguments: JSON.stringify(part.input ?? {}) } }]
      : [],
  )
  return { role: "assistant", content: text.join("\n"), ...(calls.length > 0 ? { tool_calls: calls } : {}) }
}

function toolResult(result: Extract<Part, { type: "tool-result" }>["result"]): string {
  if (result.type === "json") return JSON.stringify(result.value)
  return typeof result.value === "string" ? result.value : JSON.stringify(result.value)
}

// Client eval container (ADR 0005). The container runs a published @kilocode/cli, so it receives the config and auth
// formats of that CLI (KILO_CONFIG_CONTENT, KILO_AUTH_CONTENT). Credentials travel only in `auth`, never in `config`.
export interface EvalConfigInput {
  readonly entry: KiloCustomRouter.EntryRef
  readonly account: KiloCustomRouter.Account
  readonly models: readonly Model.Info[]
  readonly provider: (providerID: string) => Effect.Effect<Provider.Info | undefined>
  /** The active credential of the provider's integration (`integrationID`, else the provider ID). */
  readonly credential: (provider: Provider.Info) => Effect.Effect<Credential.Value | undefined>
}

/** The integration that holds a provider's credential, as model resolution reads it. */
export function integrationOf(provider: Provider.Info) {
  return provider.integrationID ?? provider.id
}

export function evalConfig(input: EvalConfigInput) {
  return Effect.gen(function* () {
    const kilo = {
      type: "api",
      key: input.account.token,
      ...(input.account.organizationID ? { organizationId: input.account.organizationID } : {}),
    }
    const base = { server: input.account.server, organizationID: input.account.organizationID ?? null }
    const entry = input.entry
    if (entry.kind === "gateway")
      return {
        ...base,
        provider: "kilo",
        model: entry.model,
        config: { provider: { kilo: { options: {} } }, enabled_providers: ["kilo"] },
        auth: { kilo },
      }
    const model = input.models.find((item) => item.providerID === entry.provider && item.id === entry.model)
    const provider = yield* input.provider(entry.provider)
    if (!model || !provider)
      return yield* Effect.fail(new Error(`Client model ${entry.provider}/${entry.model} is not configured locally`))
    if (!npm(model.package ?? provider.package))
      return yield* Effect.fail(
        new Error(`Client evals do not support provider ${provider.id}: the published CLI cannot load its package`),
      )
    const credential = yield* input.credential(provider)
    const settings = { ...provider.settings, ...model.settings }
    const key =
      credential?.type === "key"
        ? { type: "api", key: credential.key }
        : credential?.type === "oauth"
          ? { type: "oauth", access: credential.access, refresh: credential.refresh, expires: credential.expires }
          : typeof settings.apiKey === "string"
            ? { type: "api", key: settings.apiKey }
            : undefined
    return {
      ...base,
      provider: entry.provider,
      model: entry.model,
      config: providerConfig(provider, model),
      auth: { ...(key ? { [entry.provider]: key } : {}), kilo },
    }
  })
}

// The container only needs the provider that serves the entry model.
export function providerConfig(provider: Provider.Info, model: Model.Info) {
  const options: Record<string, unknown> = Object.fromEntries(
    Object.entries({
      ...provider.settings,
      ...(model.settings?.baseURL ? { baseURL: model.settings.baseURL } : {}),
    }).filter(
      ([key]) =>
        !["apiKey", "kilocodeToken", "kilocodeOrganizationId", "headers"].includes(key) &&
        !KiloCustomRouter.isSecretKey(key),
    ),
  )
  for (const key of ["baseURL", "endpoint"])
    if (typeof options[key] === "string") options[key] = KiloCustomRouter.hostUrl(options[key])
  const cost = model.cost.find((item) => item.tier === undefined) ?? model.cost[0]
  const headers = Object.fromEntries(
    Object.entries(model.headers ?? {}).filter(([key]) => !KiloCustomRouter.isSecretKey(key)),
  )
  return {
    provider: {
      [provider.id]: {
        name: provider.name,
        npm: npm(model.package ?? provider.package),
        options,
        models: {
          [model.id]: {
            id: model.modelID,
            name: model.name,
            reasoning: clientModel(model).reasoning,
            tool_call: model.capabilities.tools,
            attachment: model.capabilities.input.some((item) => item !== "text"),
            temperature: model.capabilities.temperature ?? false,
            modalities: { input: modalities(model.capabilities.input), output: modalities(model.capabilities.output) },
            cost: {
              input: cost?.input ?? 0,
              output: cost?.output ?? 0,
              cache_read: cost?.cache.read ?? 0,
              cache_write: cost?.cache.write ?? 0,
            },
            limit: { context: model.limit.context, output: model.limit.output },
            ...(model.variants.length > 0
              ? { variants: Object.fromEntries(model.variants.map((item) => [item.id, item.settings ?? {}])) }
              : {}),
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
          },
        },
      },
    },
    enabled_providers: [provider.id],
  }
}

// The published CLI loads AI SDK packages; a v2 native package names the same protocol.
function npm(value: string | undefined) {
  const pkg = value?.startsWith("aisdk:") ? value.slice("aisdk:".length) : value
  if (!pkg?.startsWith("@opencode/ai/providers/")) return pkg ?? "@ai-sdk/openai-compatible"
  const name = pkg.slice("@opencode/ai/providers/".length).split("/")[0]!
  if (name.startsWith("google-vertex")) return "@ai-sdk/google-vertex"
  if (UNSUPPORTED.has(name)) return undefined
  return NPM[name] ?? `@ai-sdk/${name}`
}

// v2 native providers without an AI SDK package the published CLI can load.
const UNSUPPORTED = new Set(["cloudflare-ai-gateway", "opencode", "typesafe-ai", "zai-coding-plan"])

const NPM: Record<string, string> = {
  openrouter: "@openrouter/ai-sdk-provider",
  "anthropic-compatible": "@ai-sdk/anthropic",
  "openai-compatible-responses": "@ai-sdk/openai-compatible",
  "amazon-bedrock-mantle": "@ai-sdk/amazon-bedrock",
  "vercel-ai-gateway": "@ai-sdk/gateway",
  "cloudflare-workers-ai": "workers-ai-provider",
}
