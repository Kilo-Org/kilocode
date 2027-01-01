import { ENV_KILO_AI_GATEWAY_URL, ENV_KILO_API_URL, resolveKiloAiGatewayBase } from "@kilocode/kilo-gateway"
import { isRecord } from "@/util/record"
import { environment, managedApiBase, managedGatewayBase, managedProfileBase } from "../account/uts"

/**
 * A static Kilo key from `KILO_API_KEY`. When set, it is the only credential the `kilo` provider uses in this
 * process: the managed login is never consulted, and a rejected key never falls back to it.
 *
 * - `key`: a personal access token, bot key or UTS access token (`at+jwt`), sent to an official Kilo gateway.
 * - `proxy`: any value, sent unchanged to a gateway URL that is not Kilo's (a credential proxy decides).
 * - `legacy`, `invalid`, `url`: refused locally before any request (`url`: the gateway override is unusable).
 */
export type Resolved =
  | { kind: "none" }
  | { kind: "key"; value: string; type: "personal access token" | "bot key" | "UTS access token"; base: string }
  | { kind: "proxy"; value: string; base: string }
  | { kind: "legacy"; value: string }
  | { kind: "invalid"; value: string }
  | { kind: "url"; value: string }

const PREFIXES = [
  ["kilo_pat_", "personal access token"],
  ["kilo_bot_", "bot key"],
] as const
const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/
// A bearer is one printable ASCII token: no whitespace, control or non-ASCII characters.
const TOKEN = /^[\x21-\x7e]+$/
// The UTS access token header check, as in cloud's `classifyBearerFamily` (packages/verify/src/bearer-family.ts).
const ACCESS_TOKEN_ALGORITHMS = ["EdDSA", "ML-DSA-87"]

function accessToken(value: string) {
  const header = value.slice(0, value.indexOf("."))
  const decoded: unknown = (() => {
    try {
      return JSON.parse(Buffer.from(header, "base64url").toString("utf8"))
    } catch {
      return undefined
    }
  })()
  if (!isRecord(decoded) || typeof decoded.alg !== "string" || typeof decoded.typ !== "string") return false
  return (
    ACCESS_TOKEN_ALGORITHMS.includes(decoded.alg) &&
    decoded.typ.toLowerCase().replace(/^application\//, "") === "at+jwt"
  )
}

export const PROFILE_URL = "https://app.kilo.ai/profile"

export const messages = {
  legacy: `KILO_API_KEY holds a legacy Kilo API key, which this version of Kilo no longer accepts. Create a personal access token at ${PROFILE_URL} and set KILO_API_KEY to it.`,
  url: "KILO_AI_GATEWAY_URL or KILO_API_URL is not a usable gateway URL for KILO_API_KEY. Use an https URL without a username or password; plain http is allowed only for localhost.",
  invalid: `KILO_API_KEY is not a Kilo personal access token (kilo_pat_...) or bot key (kilo_bot_...). Create one at ${PROFILE_URL}.`,
  rejected: (value: string, reason?: string, status?: number) =>
    `Kilo API key from KILO_API_KEY (${mask(value)}) was rejected${display(value, reason)}. ${
      status === 403 && process.env.KILO_ORG_ID?.trim()
        ? "Check that KILO_ORG_ID names an organization this key may use, or unset KILO_ORG_ID."
        : `Create a new token at ${PROFILE_URL} and set KILO_API_KEY, or unset KILO_API_KEY to use your signed-in Kilo account (kilo account login).`
    }`,
}

const MAX_REASON = 200

// A server-supplied reason, made safe to print: control and escape sequences removed, the key redacted, length capped.
function display(value: string, reason?: string) {
  // Escape sequences are removed before redaction, so one cannot split the key to slip past it.
  const text = (reason ?? "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replaceAll(value, () => mask(value))
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
  if (!text) return ""
  return `: ${text.length > MAX_REASON ? text.slice(0, MAX_REASON) + "…" : text}`
}

function loopback(url: URL) {
  return url.hostname === "localhost" || url.hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(url.hostname)
}

function trim(url: string) {
  return url.replace(/\/+$/, "")
}

/**
 * Whether a gateway base is on a Kilo host: the production or staging gateway or API origin. Decided by host only,
 * so a Kilo URL with an unusual path, query or userinfo still gets the key check.
 */
function kiloHost(url: URL) {
  return (["production", "staging"] as const).some((env) =>
    [managedGatewayBase(env), managedApiBase(env), managedProfileBase(env)].some(
      (origin) => url.host === new URL(origin).host,
    ),
  )
}

export function resolveKey(): Resolved {
  const env = process.env
  const value = env.KILO_API_KEY?.trim()
  if (!value) return { kind: "none" }
  const stage = environment(env.KILO_CLI_UTS_ENVIRONMENT)
  const overridden =
    stage !== "development" && (!!env[ENV_KILO_AI_GATEWAY_URL]?.trim() || !!env[ENV_KILO_API_URL]?.trim())
  const base = trim(overridden ? resolveKiloAiGatewayBase(env) : managedGatewayBase(stage))
  const url = URL.parse(base)
  // The key is a bearer: never send it in cleartext beyond this machine, or to a URL fetch would reject.
  if (!url || url.username || url.password) return { kind: "url", value }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (stage === "development" || loopback(url))))
    return { kind: "url", value }
  if (overridden && !kiloHost(url)) return { kind: "proxy", value, base }
  if (!TOKEN.test(value)) return { kind: "invalid", value }
  const prefix = PREFIXES.find((item) => value.startsWith(item[0]))
  if (prefix)
    return value.length > prefix[0].length ? { kind: "key", value, type: prefix[1], base } : { kind: "invalid", value }
  if (JWT.test(value))
    return accessToken(value) ? { kind: "key", value, type: "UTS access token", base } : { kind: "legacy", value }
  return { kind: "invalid", value }
}

/** The reason a gateway gives for refusing a credential: its message, else its code or error string. */
export function refusal(body: string) {
  const parsed: unknown = JSON.parse(body.trim() || "null")
  if (!isRecord(parsed)) return undefined
  if (typeof parsed.error === "string") return typeof parsed.message === "string" ? parsed.message : parsed.error
  if (isRecord(parsed.error)) {
    if (typeof parsed.error.message === "string") return parsed.error.message
    if (typeof parsed.error.code === "string") return parsed.error.code
  }
  return typeof parsed.message === "string" ? parsed.message : undefined
}

/** A displayable form of a key: its known prefix (or first four characters), an ellipsis, and the last four. */
export function mask(value: string) {
  const prefix = PREFIXES.find((item) => value.startsWith(item[0]))?.[0] ?? value.slice(0, 4)
  // Keep at least half the characters after the prefix hidden, and never fewer than five.
  const hidden = value.length - prefix.length - 4
  if (hidden < 5 || hidden < (value.length - prefix.length) / 2) return "…"
  return `${prefix}…${value.slice(-4)}`
}
