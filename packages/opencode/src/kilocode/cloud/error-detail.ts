import * as Log from "@opencode-ai/core/util/log"
import { readBoundedText } from "./response-json"

/** The server reason on a failed request is useful, but it is untrusted text: keep it small. */
export const MAX_ERROR_DETAIL_BYTES = 16 * 1024
export const MAX_ERROR_DETAIL_LENGTH = 500
/** A best-effort detail read must not delay the known status message. */
const MAX_ERROR_DETAIL_TIMEOUT_MS = 2_000

const REDACTED = "[redacted]"
const KEYS = ["message", "error", "detail", "reason", "json"] as const
const DEPTH = 4

const log = Log.create({ service: "cloud.error-detail" })

/** A cookie header value runs to the end of its line, across all cookie pairs. */
const COOKIE_HEADER = /(^|[\s,{])("?(?:set-)?cookie"?[ \t]*[:=][ \t]*)([^\n]*)/gim

const RULES: ReadonlyArray<(text: string) => string> = [
  (text) =>
    text.replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (_match, scheme: string) => `${scheme} ${REDACTED}`),
  (text) =>
    text.replace(
      /(\b(?:authorization|cookie|set-cookie|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|password|credential|signature)\b\s*[:=]\s*)(?!\[redacted\]|bearer\b|basic\b)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      (_match, prefix: string) => `${prefix}${REDACTED}`,
    ),
  (text) => text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, REDACTED),
  (text) => text.replace(/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED),
  (text) => text.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED),
]

/** `base (HTTP n): reason`, the one user-visible shape for a rejected request. */
export function withDetail(base: string, status: number, detail?: string) {
  const message = `${base} (HTTP ${status})`
  return detail === undefined ? message : `${message}: ${detail}`
}

/**
 * Reads a bounded non-2xx body and turns it into one line a user can act on, or
 * undefined when the body is missing, oversized, too slow or carries no usable
 * reason. Credentials the caller knows are removed exactly; everything else is
 * redacted by shape. The body is consumed either way.
 */
export async function readErrorDetail(
  response: Response,
  secrets: readonly string[] = [],
): Promise<string | undefined> {
  if (response.body === null) return undefined
  const signal = AbortSignal.timeout(MAX_ERROR_DETAIL_TIMEOUT_MS)
  const body = await readBoundedText(response, MAX_ERROR_DETAIL_BYTES, signal).catch(() => {
    log.warn("rejection detail read failed", {
      code: signal.aborted ? "timeout" : "unreadable",
      status: response.status,
    })
    return undefined
  })
  return body === undefined ? undefined : formatDetail(body, secrets)
}

function formatDetail(body: string, secrets: readonly string[]) {
  const trimmed = body.trim()
  if (trimmed === "") return undefined
  const parsed = parseJson(trimmed)
  if (parsed !== undefined) {
    const message = messageFrom(parsed)
    return message === undefined ? undefined : format(message, secrets)
  }
  return format(trimmed, secrets)
}

function format(text: string, secrets: readonly string[]) {
  return truncate(redact(collapse(redactCookieHeaders(text)), secrets))
}

function redactCookieHeaders(text: string) {
  return text.replace(COOKIE_HEADER, (_match, leading: string, prefix: string) => `${leading}${prefix}${REDACTED}`)
}

function parseJson(text: string) {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function messageFrom(value: unknown, depth = 0): string | undefined {
  if (depth > DEPTH) return undefined
  if (typeof value === "string") return value.trim() === "" ? undefined : value
  if (value === null || typeof value !== "object") return undefined
  for (const key of KEYS) {
    const message = messageFrom(Reflect.get(value, key), depth + 1)
    if (message !== undefined) return message
  }
  return undefined
}

function collapse(text: string) {
  return text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function redact(text: string, secrets: readonly string[]) {
  const exact = secrets.reduce(
    (current, secret) => (secret.trim() === "" ? current : current.split(secret).join(REDACTED)),
    text,
  )
  return RULES.reduce((current, rule) => rule(current), exact)
}

function truncate(text: string) {
  if (text.length <= MAX_ERROR_DETAIL_LENGTH) return text
  return `${text.slice(0, MAX_ERROR_DETAIL_LENGTH).trimEnd()}...`
}
