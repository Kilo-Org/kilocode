export * as KiloStaticKey from "./static-key.js"

import { Option, Schema } from "effect"
import { KiloServer } from "./server.js"

/**
 * A static Kilo key from `KILO_API_KEY`. When set, it is the only credential the Kilo Gateway uses in the process:
 * the managed login is never consulted, and a rejected key never falls back to it. Same behaviour and texts as the
 * v1 CLI (`packages/opencode/src/kilocode/provider/static-key.ts` on `main`).
 *
 * - `key`: a personal access token or bot key, sent to a Kilo gateway.
 * - `proxy`: any value, sent unchanged to a gateway on another host (a credential proxy decides).
 * - `legacy`, `invalid`: refused locally before any request.
 */
export type Resolved =
  | { kind: "none" }
  | { kind: "key"; value: string; type: "personal access token" | "bot key"; base: string }
  | { kind: "proxy"; value: string; base: string }
  | { kind: "legacy"; value: string }
  | { kind: "invalid"; value: string }

/** A key that authenticates requests: a Kilo key or a proxy pass-through. */
export type Active = Extract<Resolved, { kind: "key" | "proxy" }>

const PREFIXES = [
  ["kilo_pat_", "personal access token"],
  ["kilo_bot_", "bot key"],
] as const
const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/
// Production and staging gateway and API hosts. A URL on one of them always gets the key check.
const KILO_HOSTS = new Set(["ai-gateway.kilo.ai", "api.kilo.ai", "staging-ai-gateway.kilo.ai", "staging-app.kilo.ai"])
const MAX_REASON = 200

export const PROFILE_URL = "https://app.kilo.ai/profile"

const UNSET = "or unset KILO_API_KEY to use your signed-in Kilo account (kilo account login)"

export const messages = {
  legacy: `KILO_API_KEY holds a legacy Kilo API key, which this version of Kilo no longer accepts. Create a personal access token at ${PROFILE_URL} and set KILO_API_KEY to it.`,
  invalid: `KILO_API_KEY is not a Kilo personal access token (kilo_pat_...) or bot key (kilo_bot_...). Create one at ${PROFILE_URL}.`,
  rejected: (value: string, reason?: string) =>
    `Kilo API key from KILO_API_KEY (${mask(value)}) was rejected${display(value, reason)}. Create a new token at ${PROFILE_URL} and set KILO_API_KEY, ${UNSET}.`,
  /** Any other Gateway action on a key run: signing in cannot help while the key is set. */
  hint: (title: string) =>
    `${title}. Check KILO_API_KEY, or unset it to use your signed-in Kilo account (kilo account login).`,
}

// A server-supplied reason made safe to print. Escape sequences go before redaction, so one cannot split the key.
function display(value: string, reason?: string) {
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

/**
 * Resolves `KILO_API_KEY` against the gateway the managed login would use (`managed`). Outside the development
 * stack, `KILO_AI_GATEWAY_URL` or `KILO_API_URL` move the gateway; on another host the key passes through unchecked.
 */
export function resolve(
  env: Readonly<Record<string, string | undefined>>,
  gateway: { readonly managed: string; readonly development: boolean },
): Resolved {
  const value = env.KILO_API_KEY?.trim()
  if (!value) return { kind: "none" }
  const overridden = !gateway.development && (!!env.KILO_AI_GATEWAY_URL?.trim() || !!env.KILO_API_URL?.trim())
  const base = (overridden ? KiloServer.aiGatewayFromEnv(env) : gateway.managed).replace(/\/+$/, "")
  const host = URL.parse(base)?.host
  if (overridden && host !== undefined && !KILO_HOSTS.has(host)) return { kind: "proxy", value, base }
  const prefix = PREFIXES.find((item) => value.startsWith(item[0]))
  if (prefix) return { kind: "key", value, type: prefix[1], base }
  if (JWT.test(value)) return { kind: "legacy", value }
  return { kind: "invalid", value }
}

const Refusal = Schema.Struct({
  error: Schema.optional(
    Schema.Union([
      Schema.String,
      Schema.Struct({ message: Schema.optional(Schema.String), code: Schema.optional(Schema.String) }),
    ]),
  ),
  message: Schema.optional(Schema.String),
})
const decodeRefusal = Schema.decodeUnknownOption(Schema.fromJsonString(Refusal))

/** The reason a gateway gives for refusing a credential: its message, else its code or error string. */
export function refusal(body: string) {
  const parsed = Option.getOrUndefined(decodeRefusal(body))
  if (!parsed) return undefined
  if (typeof parsed.error === "string") return parsed.error
  return parsed.error?.message ?? parsed.error?.code ?? parsed.message
}

/** A displayable form of a key: its known prefix (or first four characters), an ellipsis, and the last four. */
export function mask(value: string) {
  const prefix = PREFIXES.find((item) => value.startsWith(item[0]))?.[0] ?? value.slice(0, 4)
  // Keep at least half the characters after the prefix hidden, and never fewer than five.
  const hidden = value.length - prefix.length - 4
  if (hidden < 5 || hidden < (value.length - prefix.length) / 2) return "…"
  return `${prefix}…${value.slice(-4)}`
}
