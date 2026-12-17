import { createHash, randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { AccountError } from "./uts-endpoints"
import { OAuthDescription, signInRefusal } from "./uts-transport"

const LOOPBACK = "127.0.0.1"
const CALLBACK = "/callback"
const SIGN_IN_TIMEOUT = 600_000
const CLIENT = "kilo-cli"

/**
 * The issuer refused this account for the selected organization during browser authorization. The message is the
 * action the user can take; `reason` names it so a client can map its own fixed copy.
 */
export class OrganizationAccessBlockedError extends AccountError {
  readonly reason = "organization_access_blocked"
  constructor() {
    super(
      "Kilo could not authorize this account for the selected organization. Use the same Kilo account in your browser and complete organization SSO if required. If it still fails, ask an organization admin to verify your access.",
    )
  }
}

/** The browser-only organization flow could not run: no loopback listener, or the browser did not open. */
export class BrowserUnavailableError extends AccountError {
  readonly reason = "browser_unavailable"
  constructor() {
    super("Kilo could not open your browser to confirm the organization change")
  }
}

/** A device challenge carries the prefilled verification URL and its absolute expiry (epoch ms) when known. */
export type Challenge =
  | { kind: "browser"; url: string }
  | { kind: "device"; url: string; code: string; completeUrl?: string; expiresAt?: number }

export type Display = (challenge: Challenge) => void

/**
 * How an organization authorization reaches the user: `browser` is loopback only, `device` is the device flow only,
 * and `auto` tries the loopback first and falls back to the device flow when it cannot run.
 */
export type OrganizationFlow = "auto" | "browser" | "device"

/** Why the loopback flow produced no code: the listener could not bind, or the browser could not open. */
export type LoopbackFailure = "listener_unavailable" | "browser_unavailable"

type Callback =
  | { kind: "code"; code: string; receivedAt: number }
  | { kind: "error"; error: string; blocked: boolean; description?: string }
export type AuthorizationCode = { code: string; receivedAt: number; redirect: string; verifier: string }

function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url")
}

function callbackParams(request: IncomingMessage) {
  return request.url?.startsWith(CALLBACK + "?")
    ? new URLSearchParams(request.url.slice(CALLBACK.length + 1))
    : undefined
}

function one(params: URLSearchParams | undefined, name: string) {
  return params?.getAll(name).length === 1 ? params.get(name) : undefined
}

function validShape(params: URLSearchParams | undefined, code: string | undefined, error: string | undefined) {
  if (code && /^[A-Za-z0-9_-]+$/.test(code) && !params?.has("error")) return true
  return Boolean(error && /^[a-z_]+$/.test(error) && !params?.has("code"))
}

function errorText(org: string | undefined, blocked: boolean) {
  if (blocked) return "This account could not authorize the organization change. Return to Kilo for details."
  if (org !== undefined) return "Kilo authorization did not complete. Return to Kilo for details."
  return "Kilo authorization did not complete. Return to Kilo for details."
}

function callbackFrom(input: {
  request: IncomingMessage
  host: string
  state: string
  issuer: string
  org?: string
  consumed: boolean
}): Callback | undefined {
  const params = callbackParams(input.request)
  const code = one(params, "code") ?? undefined
  const error = one(params, "error") ?? undefined
  const matches =
    !input.consumed &&
    input.request.method === "GET" &&
    input.request.headers.host === input.host &&
    one(params, "state") === input.state &&
    one(params, "iss") === input.issuer
  if (!matches || !validShape(params, code, error)) return undefined
  if (error) {
    const blocked =
      input.org !== undefined && error === "access_denied" && one(params, "error_description") === "the account cannot authorize"
    const description = OAuthDescription.safeParse(one(params, "error_description")).data
    return { kind: "error", error, blocked, description }
  }
  return code ? { kind: "code", code, receivedAt: Date.now() } : undefined
}

function respond(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "close",
  })
  response.end(body)
}

function resultError(result: Extract<Callback, { kind: "error" }>) {
  if (result.blocked) return new OrganizationAccessBlockedError()
  if (result.error === "temporarily_unavailable")
    return new AccountError("Kilo browser sign-in is temporarily unavailable; start again later")
  if (result.error === "access_denied") return signInRefusal("browser", result.description)
  return new AccountError("Kilo browser sign-in was refused")
}

function authorizeUrl(issuer: string, redirect: string, input: { scope: string; state: string; verifier: string; jkt: string; org?: string }) {
  const params = new URLSearchParams({
    scope: input.scope,
    client_id: CLIENT,
    response_type: "code",
    redirect_uri: redirect,
    state: input.state,
    code_challenge: digest(input.verifier),
    code_challenge_method: "S256",
    dpop_jkt: input.jkt,
  })
  if (input.org) params.set("org", input.org)
  return issuer + "/authorize?" + params.toString()
}

export async function loopback(
  issuer: string,
  scope: string,
  jkt: string,
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  org?: string,
): Promise<AuthorizationCode | LoopbackFailure> {
  const state = randomBytes(32).toString("base64url")
  const verifier = randomBytes(32).toString("base64url")
  const callback = Promise.withResolvers<Callback>()
  let consumed = false
  let host = ""
  const server = createServer((request, response) => {
    const result = callbackFrom({ request, host, state, issuer, org, consumed })
    if (!result) {
      respond(response, 400, "Invalid Kilo sign-in callback.")
      return
    }
    consumed = true
    if (result.kind === "error") respond(response, 200, errorText(org, result.blocked))
    else
      respond(
        response,
        200,
        org === undefined ? "Return to Kilo to finish signing in." : "Return to Kilo to finish changing organizations.",
      )
    callback.resolve(result)
  })
  const listening = Promise.withResolvers<boolean>()
  server.once("error", () => listening.resolve(false))
  server.listen(0, LOOPBACK, () => listening.resolve(true))
  if (!(await listening.promise)) return "listener_unavailable"
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SIGN_IN_TIMEOUT)])
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new AccountError("Kilo callback listener has no port")
    host = LOOPBACK + ":" + address.port
    const redirect = "http://" + host + CALLBACK
    const url = authorizeUrl(issuer, redirect, { scope, state, verifier, jkt, org })
    display({ kind: "browser", url })
    const ready = Promise.withResolvers<Callback | "browser_unavailable">()
    const abort = () =>
      ready.reject(new AccountError(signal.aborted ? "Kilo sign-in cancelled" : "Kilo browser sign-in expired"))
    if (deadline.aborted) abort()
    else {
      deadline.addEventListener("abort", abort, { once: true })
      void callback.promise.then(ready.resolve)
      void open(url).catch(() => ready.resolve("browser_unavailable"))
    }
    const result = await ready.promise.finally(() => deadline.removeEventListener("abort", abort))
    if (result === "browser_unavailable") return result
    if (result.kind === "error") throw resultError(result)
    return { code: result.code, receivedAt: result.receivedAt, redirect, verifier }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
