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
    `Kilo API key from KILO_API_KEY (${mask(value)}) was rejected${reason?.trim() ? `: ${reason.trim().replace(/\.+$/, "")}` : ""}. Create a new token at ${PROFILE_URL} and set KILO_API_KEY, or unset KILO_API_KEY to use your signed-in Kilo account (kilo account login).`,
}

function trim(url: string) {
  return url.replace(/\/+$/, "")
}

/** Whether a gateway base belongs to Kilo's production or staging service. */
function official(base: string) {
  const url = URL.parse(base)
  if (!url || url.username || url.password || url.search || url.hash) return false
  return (["production", "staging"] as const).some((env) => {
    const gateway = new URL(managedGatewayBase(env))
    if (url.origin === gateway.origin) return url.pathname.startsWith(gateway.pathname)
    return url.origin === managedApiBase(env) && /^\/api\/(?:gateway\/v1|openrouter)(?:\/|$)/.test(url.pathname)
  })
}

export function resolveKey(): Resolved {
  const env = process.env
  const value = env.KILO_API_KEY?.trim()
  if (!value) return { kind: "none" }
  const stage = environment(env.KILO_CLI_UTS_ENVIRONMENT)
  const overridden =
    stage !== "development" && (!!env[ENV_KILO_AI_GATEWAY_URL]?.trim() || !!env[ENV_KILO_API_URL]?.trim())
  const base = trim(overridden ? resolveKiloAiGatewayBase(env) : managedGatewayBase(stage))
  if (overridden && !official(base)) return { kind: "proxy", value, base }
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
  if (value.length <= 8) return "…"
  const prefix = PREFIXES.find((item) => value.startsWith(item[0]))?.[0] ?? value.slice(0, 4)
  return `${prefix}…${value.slice(-4)}`
}
