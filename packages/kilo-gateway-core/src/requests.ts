export * as KiloRequests from "./requests.js"

import { Option, Schema } from "effect"

const JsonRecord = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecord = Schema.decodeUnknownOption(JsonRecord)

// Reserved account and credential metadata keys that Core merges into model settings before building a request.
// These must never serialize into the outgoing JSON request body sent to the Kilo Gateway. The two legacy config
// keys are included so a body that still carries them after a config overlay can never deliver them.
export const ACCOUNT_BODY_KEYS = new Set([
  "access",
  "apiKey",
  "kiloEmptyToken",
  "kilocodeToken",
  "kilocodeOrganizationId",
  "authToken",
  "email",
  "hasPersonalAccount",
  "key",
  "kiloCredentials",
  "kiloManagedAccountVersion",
  "name",
  "organizationID",
  "organizationName",
  "organizations",
  "refresh",
  "selectedOrganizationId",
  "server",
  "token",
  "user",
])

export interface TransformOptions {
  readonly dataCollection?: "allow" | "deny"
  /** Refuse a body this rewrite cannot decode or verify instead of forwarding it unchanged. */
  readonly strict?: boolean
  readonly expectedModel?: string
  readonly allowBodyless?: boolean
}

function own(record: Record<string, unknown>, key: string) {
  return Object.prototype.hasOwnProperty.call(record, key)
}

// The actual serialized inference object must carry its own deny instruction. An inherited `provider` (an own
// `__proto__` field, were one ever copied) never satisfies it.
function carriesDataCollection(body: string, expected: "allow" | "deny") {
  const parsed = decodeJsonRecord(body)
  if (Option.isNone(parsed)) return false
  const provider = Object.getOwnPropertyDescriptor(parsed.value, "provider")?.value
  return (
    typeof provider === "object" &&
    provider !== null &&
    !Array.isArray(provider) &&
    own(provider as Record<string, unknown>, "data_collection") &&
    (provider as Record<string, unknown>).data_collection === expected
  )
}

// Transforms a JSON request body for the Kilo Gateway (ported from v1 `packages/kilo-gateway/src/responses.ts`
// and the v2 request body sanitizer):
// 1. Strips leaked credential/account metadata keys from the top-level JSON object.
// 2. On `/responses` when `store !== true`, strips `item_reference` entries and item `id` fields from `input[]`.
// 3. Injects `provider.data_collection` when specified (`"allow"` or `"deny"`).
// A strict rewrite refuses an empty, undecodable or unverifiable body: forwarding it unchanged could send a prompt
// without the deny instruction.
function decodeBody(urlOrPath: string | URL, body: string | undefined, options?: TransformOptions) {
  const decoded = body ? Option.getOrUndefined(decodeJsonRecord(body)) : undefined
  if (!body || !decoded) {
    if (options?.strict || options?.expectedModel !== undefined)
      throw new Error("Kilo Gateway request body cannot be verified for the data policy")
    return undefined
  }
  // Gemini's generateContent names the model in the path and the Gateway routes by it and ignores a body model, so
  // only the path can vouch for it.
  const path = pathname(urlOrPath)
  const routed = GENERATE_CONTENT.test(Option.getOrElse(Option.liftThrowable(decodeURIComponent)(path), () => path))
  const model = routed ? generateContentModel(path) : own(decoded, "model") ? decoded.model : undefined
  if (options?.expectedModel !== undefined && (model === undefined || model !== options.expectedModel))
    throw new Error("The requested Gateway model does not match the resolved model")
  return { raw: body, data: decoded }
}

// Any spelling that names the action is treated as path-routed, so an unparsable one fails closed.
const GENERATE_CONTENT = /generatecontent/i

function pathname(urlOrPath: string | URL) {
  const raw = urlOrPath instanceof URL ? urlOrPath.pathname : urlOrPath
  return URL.canParse(raw) ? new URL(raw).pathname : (raw.split(/[?#]/, 1)[0] ?? "")
}

// Parsed the way the Gateway routes it: everything after `/api/v1/` and an optional `models/` is the model id, which
// may contain `/` and `:` and is decoded, so a percent-encoded id names the same model. Managed requests only go to
// `/api/v1/` on the Gateway origin, so any other path fails closed.
function generateContentModel(path: string) {
  const encoded = /^\/api\/v1\/(?:models\/)?(.+):(?:generateContent|streamGenerateContent)$/.exec(path)?.[1]
  if (encoded === undefined) return undefined
  return Option.getOrUndefined(Option.liftThrowable(decodeURIComponent)(encoded))?.trim()
}

export function transformBody(
  urlOrPath: string | URL,
  body: string | undefined,
  options?: TransformOptions,
): string | undefined {
  const decoded = decodeBody(urlOrPath, body, options)
  if (!decoded) return body
  const { data, raw } = decoded

  let changed = false
  // A null-prototype object never inherits a `provider` from an own `__proto__` key.
  const next: Record<string, unknown> = Object.create(null)
  for (const [key, value] of Object.entries(data)) {
    if (key === "__proto__" || ACCOUNT_BODY_KEYS.has(key)) {
      changed = true
      continue
    }
    next[key] = value
  }

  if (isResponsesEndpoint(urlOrPath) && next.store !== true && Array.isArray(next.input)) {
    const stripped = stripResponsesInput(next.input)
    if (stripped.changed) {
      next.input = stripped.kept
      changed = true
    }
  }

  if (options?.dataCollection) {
    const existingProvider = isRecord(next.provider) ? next.provider : {}
    if (!own(existingProvider, "data_collection") || existingProvider.data_collection !== options.dataCollection) {
      next.provider = { ...existingProvider, data_collection: options.dataCollection }
      changed = true
    }
  }

  const transformed = changed ? JSON.stringify(next) : raw
  if (options?.strict && options.dataCollection && !carriesDataCollection(transformed, options.dataCollection))
    throw new Error("Kilo Gateway request body cannot be verified for the data policy")
  return transformed
}

export interface Rewritten {
  readonly headers: Headers
  readonly body?: Uint8Array<ArrayBuffer>
}

// Rewrites an outgoing Web `Request` for the Kilo Gateway:
// - Promotes `x-api-key` to `Authorization: Bearer <key>` (needed when an Anthropic dialect client sends
//   a key credential to `/api/gateway/messages`) and drops the Gemini dialect's `x-goog-api-key`.
// - Applies `transformBody` to JSON bodies, returning the materialized bytes with the request.
export async function rewriteRequestBytes(request: Request, options?: TransformOptions): Promise<Rewritten> {
  const headers = new Headers(request.headers)
  const apiKey = headers.get("x-api-key")?.trim()
  if (apiKey) {
    if (!headers.has("authorization")) {
      headers.set("authorization", `Bearer ${apiKey}`)
    }
    headers.delete("x-api-key")
  }
  headers.delete("x-goog-api-key")

  if (options?.expectedModel !== undefined) {
    const encoding = headers.get("content-encoding")
    if (encoding && encoding.toLowerCase() !== "identity")
      throw new Error("The managed Gateway requires an unencoded JSON request body")
  }
  if ((request.method === "GET" || request.method === "HEAD") &&
    (options?.expectedModel === undefined || options.allowBodyless)) return { headers }
  if (!request.body) {
    transformBody(request.url, undefined, options)
    return { headers }
  }

  const bytes = new Uint8Array(await request.clone().arrayBuffer())
  const raw = new TextDecoder("utf-8", { fatal: options?.expectedModel !== undefined }).decode(bytes)
  const transformed = transformBody(request.url, raw, options)
  if (transformed === raw) return { headers, body: bytes }
  headers.delete("content-length")
  return { headers, body: new TextEncoder().encode(transformed) }
}

export async function rewriteRequest(request: Request, options?: TransformOptions): Promise<Request> {
  const { headers, body } = await rewriteRequestBytes(request, options)
  return new Request(request, { headers, body })
}

function isResponsesEndpoint(urlOrPath: string | URL): boolean {
  return pathname(urlOrPath).endsWith("/responses")
}

function stripResponsesInput(input: readonly unknown[]) {
  const kept = input.flatMap((item) => {
    if (!isRecord(item)) return [item]
    if (item.type === "item_reference") return []
    if (!("id" in item)) return [item]
    const copy = { ...item }
    delete copy.id
    return [copy]
  })
  const changed = kept.length !== input.length || kept.some((item, index) => item !== input[index])
  return { kept, changed }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
