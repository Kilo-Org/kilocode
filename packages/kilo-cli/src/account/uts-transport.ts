import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from "node:crypto"
import { z } from "zod"
import { AccountError } from "./uts-endpoints"

/** RFC 6749 §5.2 `error_description`: printable ASCII without `"` or `\`, capped so it stays a short line of copy. */
export const OAuthDescription = z.string().regex(/^[\x20\x21\x23-\x5b\x5d-\x7e]{1,200}$/)

export class OAuthError extends AccountError {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter: number,
    readonly description?: string,
  ) {
    super(
      status === 503 && code === "temporarily_unavailable"
        ? "Kilo sign-in is temporarily unavailable; try again later"
        : "Kilo sign-in request failed (HTTP " + status + ", " + code + ")",
    )
  }
}

export class TransportError extends AccountError {}

/** The UTS `/token` description for a refusal because the account already holds too many active grants. */
const GRANT_LIMIT = "too many grants; disconnect an existing sign-in and retry"

/** The issuer refused sign-in with an explanation other than the user declining. */
export class SignInRefusedError extends AccountError {
  constructor(
    message: string,
    /** Set only for a refusal the client has fixed, actionable copy for. */
    readonly detail?: "grant_limit",
  ) {
    super(message)
  }
}

export function signInRefusal(flow: "device" | "browser", description?: string): AccountError {
  if (!description || description === "the user denied the device" || description === "the user denied the request")
    return new AccountError(`Kilo ${flow} sign-in was denied`)
  return new SignInRefusedError(
    `Kilo ${flow} sign-in was refused: ${description}`,
    description === GRANT_LIMIT ? "grant_limit" : undefined,
  )
}

export function boundedRetry(ms: number) {
  const seconds = ms > 0 ? Math.ceil(ms / 1000) : 60
  return Math.min(Math.max(seconds, 1), 600)
}

export function devicePollInterval(error: OAuthError, interval: number) {
  const { status, code } = error
  if (status === 400 && code === "access_denied") throw signInRefusal("device", error.description)
  if (status === 400 && code === "expired_token") throw new AccountError("Kilo device code expired")
  if ((status === 400 || status === 429) && code === "slow_down") return interval + 5000
  if ((status === 400 && code === "authorization_pending") || (status === 503 && code === "temporarily_unavailable")) {
    return interval
  }
  throw error
}

export function checked<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data)
  if (!result.success) throw new AccountError("Invalid response from Kilo")
  return result.data
}

export async function json(response: Response): Promise<unknown> {
  const text = await response.text().catch((error: unknown) => {
    if (error instanceof Error && error.name === "AbortError") throw error
    throw new TransportError(error instanceof Error ? error.message : "Kilo sign-in transport failed")
  })
  try {
    return JSON.parse(text)
  } catch {
    throw new AccountError("Invalid response from Kilo")
  }
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url")
}

export function signer(key: string) {
  const privateKey = createPrivateKey({ key: Buffer.from(key, "base64url"), type: "pkcs8", format: "der" })
  const pub = createPublicKey(privateKey).export({ format: "jwk" })
  if (pub.kty !== "EC" || pub.crv !== "P-256" || !pub.x || !pub.y) throw new AccountError("Invalid Kilo device key")
  const jwk = { crv: pub.crv, kty: pub.kty, x: pub.x, y: pub.y }
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url")
  const header = encode({ typ: "dpop+jwt", alg: "ES256", jwk })
  return {
    jkt: digest(JSON.stringify(jwk)),
    proof(url: string) {
      const input =
        header + "." + encode({ htu: url, htm: "POST", iat: Math.floor(Date.now() / 1000), jti: randomUUID() })
      return (
        input +
        "." +
        sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")
      )
    },
  }
}

export function retryAfter(value: string | null) {
  if (!value) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(ms) ? 0 : Math.max(0, ms)
}

export type Wait = (ms: number, signal: AbortSignal) => Promise<void>

export async function retryUnavailable<T>(run: () => Promise<T>, deadline: number, signal: AbortSignal, wait: Wait) {
  for (let retries = 0; ; retries++) {
    signal.throwIfAborted()
    try {
      return await run()
    } catch (error) {
      if (
        !(error instanceof OAuthError) ||
        error.status !== 503 ||
        error.code !== "temporarily_unavailable" ||
        retries === 2
      )
        throw error
      const delay = Math.max(1000 * (retries + 1), error.retryAfter)
      if (delay >= deadline - Date.now()) throw error
      await wait(delay, signal)
    }
  }
}
