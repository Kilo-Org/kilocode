import { ENV_KILO_AI_GATEWAY_URL, ENV_KILO_API_URL, resolveKiloAiGatewayBase } from "@kilocode/kilo-gateway"
import { isRecord } from "@/util/record"
import { environment, managedApiBase, managedGatewayBase } from "../account/uts"

/**
 * A static Kilo key from `KILO_API_KEY`. When set, it is the only credential the `kilo` provider uses in this
 * process: the managed login is never consulted, and a rejected key never falls back to it.
 *
 * - `key`: a personal access token or bot key, sent to an official Kilo gateway.
 * - `proxy`: any value, sent unchanged to a gateway URL that is not Kilo's (a credential proxy decides).
 * - `legacy`, `invalid`: refused locally before any request.
 */
export type Resolved =
  | { kind: "none" }
  | { kind: "key"; value: string; type: "personal access token" | "bot key"; base: string }
  | { kind: "proxy"; value: string; base: string }
  | { kind: "legacy"; value: string }
  | { kind: "invalid"; value: string }

const PREFIXES = [
  ["kilo_pat_", "personal access token"],
  ["kilo_bot_", "bot key"],
] as const
const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/

export const PROFILE_URL = "https://app.kilo.ai/profile"

export const messages = {
  legacy: `KILO_API_KEY holds a legacy Kilo API key, which this version of Kilo no longer accepts. Create a personal access token at ${PROFILE_URL} and set KILO_API_KEY to it.`,
  invalid: `KILO_API_KEY is not a Kilo personal access token (kilo_pat_...) or bot key (kilo_bot_...). Create one at ${PROFILE_URL}.`,
  rejected: (value: string, reason?: string) =>
    `Kilo API key from KILO_API_KEY (${mask(value)}) was rejected${display(value, reason)}. Create a new token at ${PROFILE_URL} and set KILO_API_KEY, or unset KILO_API_KEY to use your signed-in Kilo account (kilo account login).`,
}

const MAX_REASON = 200

// A server-supplied reason, made safe to print: control and escape sequences removed, the key redacted, length capped.
function display(value: string, reason?: string) {
  // Escape sequences are removed before redaction, so one cannot split the key to slip past it.
  const text = (reason ?? "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replaceAll(value, mask(value))
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
  if (!text) return ""
  return `: ${text.length > MAX_REASON ? text.slice(0, MAX_REASON) + "…" : text}`
}

function trim(url: string) {
  return url.replace(/\/+$/, "")
}

/**
 * Whether a gateway base is on a Kilo host: the production or staging gateway or API origin. Decided by host only,
 * so a Kilo URL with an unusual path, query or userinfo still gets the key check.
 */
function kiloHost(base: string) {
  const url = URL.parse(base)
  if (!url) return true
  return (["production", "staging"] as const).some(
    (env) => url.host === new URL(managedGatewayBase(env)).host || url.host === new URL(managedApiBase(env)).host,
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
  if (overridden && !kiloHost(base)) return { kind: "proxy", value, base }
  const prefix = PREFIXES.find((item) => value.startsWith(item[0]))
  if (prefix) return { kind: "key", value, type: prefix[1], base }
  if (JWT.test(value)) return { kind: "legacy", value }
  return { kind: "invalid", value }
}

/** The reason a gateway gives for refusing a credential: its message, else its code or error string. */
export function refusal(body: string) {
  const parsed: unknown = JSON.parse(body.trim() || "null")
  if (!isRecord(parsed)) return undefined
  if (typeof parsed.error === "string") return parsed.error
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
