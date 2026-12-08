import { KiloClientContext } from "@kilocode/gateway-core"
import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from "node:crypto"
import { createServer } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"

export type ClientContextResult = KiloClientContext.ClientContextResult
export type ClientContextState = KiloClientContext.ClientContextState
export type ClientContextReason = KiloClientContext.ClientContextReason
export type ClientContextProfile = KiloClientContext.Profile

const CLIENT = "kilo-cli"
const LOOPBACK = "127.0.0.1"
const CALLBACK = "/callback"
const SIGN_IN_TIMEOUT = 600_000
const HTTP_TIMEOUT = 10_000
export const PROFILE_SCOPE = "kilo-api:profile.read"
export const POLICY_SCOPE = "kilo-api:permission-policy.read"
const PROFILE_AUDIENCE = "kilo-api"
const GATEWAY_SCOPE = "kilo-gateway:inference"
const GATEWAY_AUDIENCE = "kilo-gateway"
export const AUTO_ROUTING_READ_SCOPE = "kilo-api:auto-routing.read"
export const AUTO_ROUTING_WRITE_SCOPE = "kilo-api:auto-routing.write"
const AUTO_ROUTING_AUDIENCE = "kilo-api"
const AUTO_ROUTING_WORKER_AUDIENCE = "auto-routing"
export const AUTO_ROUTING_WORKER_SCOPES = {
  decide: "auto-routing:custom-router.decide",
  evalPlan: "auto-routing:custom-router.eval-plan",
  evalCase: "auto-routing:custom-router.eval-case",
  evalResult: "auto-routing:custom-router.eval-result",
} as const
export type AutoRoutingPurpose = "read" | "write" | keyof typeof AUTO_ROUTING_WORKER_SCOPES
const AUTO_ROUTING_GRANT_SCOPE = [
  AUTO_ROUTING_READ_SCOPE,
  AUTO_ROUTING_WRITE_SCOPE,
  ...Object.values(AUTO_ROUTING_WORKER_SCOPES),
].join(" ")
const GRANT_SCOPE = `${PROFILE_SCOPE} ${GATEWAY_SCOPE} ${AUTO_ROUTING_GRANT_SCOPE}`
const ORGANIZATION_HEADER = "X-KILOCODE-ORGANIZATIONID"
const profileTarget = { scope: PROFILE_SCOPE, audience: PROFILE_AUDIENCE }
const gatewayTarget = { scope: GATEWAY_SCOPE, audience: GATEWAY_AUDIENCE }
const policyTarget = { scope: POLICY_SCOPE, audience: PROFILE_AUDIENCE }
const autoRoutingTargets: Record<AutoRoutingPurpose, { scope: string; audience: string }> = {
  read: { scope: AUTO_ROUTING_READ_SCOPE, audience: AUTO_ROUTING_AUDIENCE },
  write: { scope: AUTO_ROUTING_WRITE_SCOPE, audience: AUTO_ROUTING_AUDIENCE },
  decide: { scope: AUTO_ROUTING_WORKER_SCOPES.decide, audience: AUTO_ROUTING_WORKER_AUDIENCE },
  evalPlan: { scope: AUTO_ROUTING_WORKER_SCOPES.evalPlan, audience: AUTO_ROUTING_WORKER_AUDIENCE },
  evalCase: { scope: AUTO_ROUTING_WORKER_SCOPES.evalCase, audience: AUTO_ROUTING_WORKER_AUDIENCE },
  evalResult: { scope: AUTO_ROUTING_WORKER_SCOPES.evalResult, audience: AUTO_ROUTING_WORKER_AUDIENCE },
}
const JWT = z.string().regex(/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/)
const locations = {
  production: {
    issuer: "https://uts.kiloapps.io",
    profile: "https://app.kilo.ai/api/profile",
    api: "https://api.kilo.ai",
    gateway: "https://ai-gateway.kilo.ai/api/v1",
  },
  staging: {
    issuer: "https://uts-staging.kiloapps.io",
    profile: "https://staging-app.kilo.ai/api/profile",
    api: "https://staging-app.kilo.ai",
    gateway: "https://staging-ai-gateway.kilo.ai/api/v1",
  },
} as const
const Environment = z.enum(["production", "staging", "development"])
export type Environment = z.infer<typeof Environment>
export function environment(input: string | undefined): Environment {
  const parsed = Environment.safeParse(input ?? "production")
  if (!parsed.success) throw new AccountError("Invalid KILO_CLI_UTS_ENVIRONMENT")
  return parsed.data
}

/**
 * The development endpoints are loopback-only and may be moved to private ports by the owner of the process, so a
 * test fixture never has to claim a port a normal local stack uses. Production and staging stay pinned.
 */
function development(source: Readonly<Record<string, string | undefined>> = process.env) {
  const loopback = (value: string | undefined, fallback: string, kind: "issuer" | "profile" | "gateway") => {
    if (value === undefined) return fallback
    const invalid = (): never => {
      throw new AccountError("Invalid development endpoint override")
    }
    if (value !== value.trim() || /[\x00-\x1f\x7f]/.test(value)) invalid()
    const url = URL.parse(value)
    if (url === null) return invalid()
    if (
      url.protocol !== "http:" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      invalid()
    }
    const pathname = url.pathname.replace(/\/+$/, "")
    if (kind === "issuer" && pathname !== "") invalid()
    if (kind === "gateway" && pathname !== "/api/v1" && !pathname.startsWith("/api/v1/")) invalid()
    return url.origin + pathname
  }
  return {
    issuer: loopback(source.KILO_CLI_UTS_DEV_ISSUER, "http://localhost:8800", "issuer"),
    profile: loopback(source.KILO_CLI_UTS_DEV_PROFILE, "http://localhost:3000/api/profile", "profile"),
    api: loopback(source.KILO_API_URL, "http://localhost:3000", "issuer"),
    gateway: loopback(source.KILO_CLI_UTS_DEV_GATEWAY, "http://localhost:3010/api/v1", "gateway"),
  }
}

function location(env: Environment, source?: Readonly<Record<string, string | undefined>>) {
  return env === "development" ? development(source) : locations[env]
}

export function gatewayBaseURL(env: Environment, source?: Readonly<Record<string, string | undefined>>): string {
  return location(env, source).gateway
}

export function managedGatewayBase(env: Environment, source?: Readonly<Record<string, string | undefined>>): string {
  return gatewayBaseURL(env, source)
}

/** The Kilo API REST origin the managed bearer may target for account operations. */
export function managedApiBase(env: Environment, source?: Readonly<Record<string, string | undefined>>): string {
  return new URL(location(env, source).api).origin
}

/** The public auto-routing Worker origin a managed bearer may target. Staging has no receiver. */
export function managedAutoRoutingBase(
  env: Environment,
  source: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (env === "staging") return undefined
  // Production stays pinned: an inherited override must never redirect a production bearer.
  if (env === "production") return "https://auto-routing.kiloapps.io"
  const configured = source.KILO_AUTO_ROUTING_URL?.trim()
  const url = URL.parse(configured || "http://localhost:8810")
  if (
    url === null ||
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new AccountError("Invalid development auto-routing endpoint")
  return url.origin
}

export class AccountError extends Error {}

/** One Gateway access token, opaque to its holder; identity lets an eviction target exactly this mint. */
export type GatewayMint = {
  readonly refresh: string
  readonly sub: string
  readonly sid: string
  readonly access: string
  readonly expiresAt: number
}

export class GatewayReauthorizationRequired extends AccountError {
  readonly reason = "reauthorize_required"
  constructor() {
    super("Sign out of Kilo and sign in again to authorize Kilo Gateway.")
  }
}

export class AutoRoutingReauthorizationRequired extends AccountError {
  readonly reason = "reauthorize_required"
  constructor() {
    super(
      "To use custom auto routers, run `kilo account logout` and `kilo account login` so this device can authorize auto routing.",
    )
  }
}

export class RateLimitError extends AccountError {
  constructor(readonly retryAfterSeconds: number) {
    super("Kilo sign-in is rate limited; retry later")
    this.name = "RateLimitError"
  }
}

const prefix = "kilo_rt_"
export const RefreshToken = z
  .string()
  .regex(/^kilo_rt_[A-Za-z0-9_-]{65}$/)
  .refine((token) => {
    const id = token.slice(prefix.length, prefix.length + 22)
    const secret = token.slice(prefix.length + 22)
    return (
      Buffer.from(id, "base64url").toString("base64url") === id &&
      Buffer.from(secret, "base64url").toString("base64url") === secret
    )
  })
const Identity = z.object({ sub: z.string().min(1), sid: z.string().uuid() })
export const DeviceKey = z.string().regex(/^[A-Za-z0-9_-]+$/)
export const Grant = Identity.extend({ refresh: RefreshToken, key: DeviceKey }).refine(
  ({ sid, refresh }) =>
    Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") ===
    refresh.slice(prefix.length, prefix.length + 22),
)
export type Grant = z.infer<typeof Grant>
export const PolicyGrant = Grant.safeExtend({ org: z.uuid() })
export type PolicyGrant = z.infer<typeof PolicyGrant>
const Access = z.object({
  access_token: JWT,
  expires_in: z.number().int().min(1).max(600),
  token_type: z.literal("Bearer"),
  scope: z.enum([
    PROFILE_SCOPE,
    GATEWAY_SCOPE,
    POLICY_SCOPE,
    AUTO_ROUTING_READ_SCOPE,
    AUTO_ROUTING_WRITE_SCOPE,
    AUTO_ROUTING_WORKER_SCOPES.decide,
    AUTO_ROUTING_WORKER_SCOPES.evalPlan,
    AUTO_ROUTING_WORKER_SCOPES.evalCase,
    AUTO_ROUTING_WORKER_SCOPES.evalResult,
  ]),
})
const TokenResponse = Access.extend({
  issued_tokens: z.tuple([
    Access.extend({ audience: z.enum([PROFILE_AUDIENCE, GATEWAY_AUDIENCE, AUTO_ROUTING_WORKER_AUDIENCE]) }),
  ]),
  refresh_token: RefreshToken.optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
})
type Issued = { answer: z.infer<typeof TokenResponse>; sub: string; sid: string; org?: string; expiresAt: number }
const Claims = Identity.extend({
  iss: z.string(),
  env: Environment,
  aud: z.enum([PROFILE_AUDIENCE, GATEWAY_AUDIENCE, AUTO_ROUTING_WORKER_AUDIENCE]),
  client_id: z.literal(CLIENT),
  scope: Access.shape.scope,
  exp: z.number().int().positive(),
  org: z.uuid().optional(),
  act: z.never().optional(),
  req: z.never().optional(),
  bot_user: z.never().optional(),
})
const Device = z.object({
  device_code: z.string().regex(/^[A-Za-z0-9_-]+$/),
  user_code: z.string().regex(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/),
  verification_uri: z.string(),
  verification_uri_complete: z.string().optional(),
  expires_in: z.number().int().min(1).max(600),
  interval: z.number().int().min(1).max(600).default(5),
})
const Profile = z.object({
  user: z.object({ id: z.string(), email: z.string(), name: z.string().nullable() }),
})
const Balance = z.object({ balance: z.number(), isDepleted: z.boolean() })
const Catalog = z.object({ data: z.array(z.object({ id: z.string() })) })
const Status = z.discriminatedUnion("active", [
  z.object({ active: z.literal(false) }),
  Identity.extend({
    active: z.literal(true),
    iss: z.string(),
    client_id: z.literal(CLIENT),
    token_type: z.literal("refresh_token"),
    scope: z.string().refine((scope) => scope.split(" ").includes(PROFILE_SCOPE)),
    exp: z.number().int().positive(),
  }),
])
const ErrorResponse = z.object({
  error: z.enum([
    "authorization_pending",
    "slow_down",
    "expired_token",
    "access_denied",
    "invalid_grant",
    "invalid_scope",
    "invalid_target",
    "invalid_dpop_proof",
    "temporarily_unavailable",
  ]),
})

class OAuthError extends AccountError {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter: number,
  ) {
    super(
      status === 503 && code === "temporarily_unavailable"
        ? "Kilo sign-in is temporarily unavailable; try again later"
        : "Kilo sign-in request failed (HTTP " + status + ", " + code + ")",
    )
  }
}

function boundedRetry(ms: number) {
  const seconds = ms > 0 ? Math.ceil(ms / 1000) : 60
  return Math.min(Math.max(seconds, 1), 600)
}

function devicePollInterval(error: OAuthError, interval: number) {
  const { status, code } = error
  if (status === 400 && code === "access_denied") throw new AccountError("Kilo device sign-in was denied")
  if (status === 400 && code === "expired_token") throw new AccountError("Kilo device code expired")
  if ((status === 400 || status === 429) && code === "slow_down") return interval + 5000
  if ((status === 400 && code === "authorization_pending") || (status === 503 && code === "temporarily_unavailable")) {
    return interval
  }
  throw error
}

function checked<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data)
  if (!result.success) throw new AccountError("Invalid response from Kilo")
  return result.data
}

async function json(response: Response): Promise<unknown> {
  return response.json().catch(() => {
    throw new AccountError("Invalid response from Kilo")
  })
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url")
}

function signer(key: string) {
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

function tokenParams(fields: Record<string, string>, target = profileTarget) {
  return new URLSearchParams({ ...fields, scope: target.scope, resource: `urn:kilo:service:${target.audience}` })
}

function retryAfter(value: string | null) {
  if (!value) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(ms) ? 0 : Math.max(0, ms)
}

async function retryUnavailable<T>(run: () => Promise<T>, deadline: number, signal: AbortSignal, wait: Wait) {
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

type Wait = (ms: number, signal: AbortSignal) => Promise<void>
export function client(
  env: Environment,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
  wait: Wait = (ms, signal) => sleep(ms, undefined, { signal }),
  source?: Readonly<Record<string, string | undefined>>,
) {
  const where = location(env, source)
  const secureFetch = { verbose: false, tls: { rejectUnauthorized: true } } as const
  async function post(path: string, body: URLSearchParams, signal: AbortSignal, device?: ReturnType<typeof signer>) {
    const url = where.issuer + path
    body.set("client_id", CLIENT)
    const response = await request(url, {
      method: "POST",
      body,
      redirect: "error",
      ...secureFetch,
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
      headers: device ? { DPoP: device.proof(url) } : undefined,
    } satisfies BunFetchRequestInit)
    if (!response.ok) {
      const parsed = ErrorResponse.safeParse(await json(response).catch(() => undefined))
      throw new OAuthError(
        response.status,
        parsed.success ? parsed.data.error : "request_failed",
        retryAfter(response.headers.get("Retry-After")),
      )
    }
    return response
  }

  async function tokens(
    params: URLSearchParams,
    device: ReturnType<typeof signer>,
    signal: AbortSignal,
    target: { scope: string; audience: string } = profileTarget,
  ): Promise<Issued> {
    const requestedAt = Date.now()
    const answer = checked(TokenResponse, await json(await post("/token", params, signal, device)))
    const [issued] = answer.issued_tokens
    if (
      issued.access_token !== answer.access_token ||
      issued.expires_in !== answer.expires_in ||
      issued.audience !== target.audience ||
      issued.scope !== target.scope ||
      answer.scope !== target.scope
    ) {
      throw new AccountError("Unexpected Kilo token selection")
    }
    // The pinned issuer delivers these routing claims over TLS; the receiver verifies the signature.
    const claims = checked(
      Claims,
      JSON.parse(Buffer.from(answer.access_token.split(".")[1] ?? "", "base64url").toString()),
    )
    if (
      claims.iss !== where.issuer ||
      claims.env !== env ||
      claims.exp <= Date.now() / 1000 ||
      claims.aud !== target.audience ||
      claims.scope !== target.scope
    ) {
      throw new AccountError("Unexpected Kilo token binding")
    }
    return {
      answer,
      sub: claims.sub,
      sid: claims.sid,
      org: claims.org,
      expiresAt: Math.min(claims.exp * 1000, requestedAt + answer.expires_in * 1000),
    }
  }

  async function redeem(
    code: AuthorizationCode,
    device: ReturnType<typeof signer>,
    signal: AbortSignal,
    target: { scope: string; audience: string } = profileTarget,
  ) {
    const params = tokenParams(
      {
        grant_type: "authorization_code",
        code: code.code,
        code_verifier: code.verifier,
        redirect_uri: code.redirect,
      },
      target,
    )
    const deadline = code.receivedAt + 45_000
    const exchangeSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))])
    // Only the explicit issuer 503 is replayed with a fresh proof; a transport failure is ambiguous.
    return retryUnavailable(() => tokens(params, device, exchangeSignal, target), deadline, exchangeSignal, wait)
  }

  async function acquirePolicy(
    org: string,
    grant: Grant,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
    receive: (policy: PolicyGrant, authorized: boolean) => Promise<void>,
  ) {
    const device = signer(grant.key)
    const code = await loopback(where.issuer, POLICY_SCOPE, device.jkt, display, open, signal, org)
    if (!code) throw new AccountError("Kilo callback listener unavailable")
    const { answer, sub, sid, org: issuedOrg } = await redeem(code, device, signal, policyTarget)
    const policy = PolicyGrant.safeParse({ org, sub, sid, refresh: answer.refresh_token, key: grant.key })
    if (!policy.success) throw new AccountError("Unexpected Kilo organization grant")
    const authorized = sub === grant.sub && issuedOrg === org && answer.refresh_token_expires_in !== undefined
    await receive(policy.data, authorized)
    if (!authorized)
      throw new AccountError("Kilo did not authorize the selected organization for the signed-in account")
    return policy.data
  }

  async function acquire(
    kind: "browser" | "device",
    key: string,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
  ) {
    const device = signer(key)
    async function complete(params: URLSearchParams, signal: AbortSignal) {
      const { answer, sub, sid, org } = await tokens(params, device, signal)
      if (org !== undefined) throw new AccountError("Unexpected Kilo token binding")
      if (!answer.refresh_token_expires_in) throw new AccountError("Kilo did not issue a refresh grant")
      const grant = Grant.safeParse({ sub, sid, refresh: answer.refresh_token, key })
      if (!grant.success) throw new AccountError("Unexpected Kilo refresh grant binding")
      return grant.data
    }
    const code =
      kind === "browser" ? await loopback(where.issuer, GRANT_SCOPE, device.jkt, display, open, signal) : undefined
    if (code) {
      const issued = await redeem(code, device, signal)
      if (issued.org !== undefined) throw new AccountError("Unexpected Kilo token binding")
      if (!issued.answer.refresh_token_expires_in) throw new AccountError("Kilo did not issue a refresh grant")
      const grant = Grant.safeParse({ sub: issued.sub, sid: issued.sid, refresh: issued.answer.refresh_token, key })
      if (!grant.success) throw new AccountError("Unexpected Kilo refresh grant binding")
      return grant.data
    }
    return acquireDevice(complete, display, signal)
  }

  async function acquireDevice(
    complete: (params: URLSearchParams, signal: AbortSignal) => Promise<Grant>,
    display: Display,
    signal: AbortSignal,
  ) {
    const started = Date.now()
    let challenge
    try {
      challenge = checked(
        Device,
        await json(await post("/device_authorization", new URLSearchParams({ scope: GRANT_SCOPE }), signal)),
      )
    } catch (error) {
      if (error instanceof OAuthError && error.status === 429 && error.code === "slow_down")
        throw new RateLimitError(boundedRetry(error.retryAfter))
      throw error
    }
    const verify = where.issuer + "/device"
    if (
      challenge.verification_uri !== verify ||
      (challenge.verification_uri_complete !== undefined &&
        challenge.verification_uri_complete !== verify + "#user_code=" + challenge.user_code)
    ) {
      throw new AccountError("Unexpected Kilo device verification URL")
    }
    display({ kind: "device", url: verify, code: challenge.user_code })
    const params = tokenParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: challenge.device_code,
    })
    const deadline = started + challenge.expires_in * 1000
    const pollSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))])
    let interval = challenge.interval * 1000
    let delay = interval
    for (;;) {
      try {
        if (delay >= deadline - Date.now()) throw new AccountError("Kilo device code expired")
        await wait(delay, pollSignal)
        return await complete(params, pollSignal)
      } catch (error) {
        if (signal.aborted) throw error
        if (pollSignal.aborted) throw new AccountError("Kilo device code expired")
        if (error instanceof OAuthError) {
          interval = devicePollInterval(error, interval)
          delay = Math.max(interval, error.retryAfter)
          if (error.code === "temporarily_unavailable" && delay >= deadline - Date.now()) throw error
        } else if (error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")) {
          delay *= 2
        } else throw error
      }
    }
  }

  async function status(grant: Grant, signal: AbortSignal) {
    const result = checked(
      Status,
      await json(await post("/introspect", new URLSearchParams({ token: grant.refresh }), signal, signer(grant.key))),
    )
    if (!result.active || result.exp <= Date.now() / 1000) return false
    if (result.iss !== where.issuer || result.sid !== grant.sid || result.sub !== grant.sub)
      throw new AccountError("Unexpected Kilo grant binding")
    return true
  }

  async function revoke(refresh: string, signal: AbortSignal) {
    const params = new URLSearchParams({ token: refresh, token_type_hint: "refresh_token" })
    const deadline = Date.now() + HTTP_TIMEOUT
    const revokeSignal = AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)])
    const response = await retryUnavailable(() => post("/revoke", params, revokeSignal), deadline, revokeSignal, wait)
    if (response.status !== 200) throw new AccountError("Kilo did not acknowledge revocation")
  }

  type Destination = "" | "/balance" | "gateway" | "policy" | AutoRoutingPurpose
  const destinationTargets: Record<Destination, { scope: string; audience: string }> = {
    "": profileTarget,
    "/balance": profileTarget,
    gateway: gatewayTarget,
    policy: policyTarget,
    ...autoRoutingTargets,
  }
  const autoRoutingDestinations: Record<AutoRoutingPurpose, true> = {
    read: true,
    write: true,
    decide: true,
    evalPlan: true,
    evalCase: true,
    evalResult: true,
  }
  type Mint = GatewayMint
  type Flight = { promise: Promise<Mint>; controller: AbortController; waiters: Set<object>; invalidated: boolean }
  const minted = new Map<string, Mint>()
  const minting = new Map<string, Flight>()
  let epoch = 0

  function key(grant: Grant, path: Destination) {
    return path + "|" + grant.sub + "|" + grant.sid + "|" + grant.refresh
  }

  function awaitAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(new DOMException("aborted", "AbortError"))
    const pending = Promise.withResolvers<T>()
    const abort = () => pending.reject(new DOMException("aborted", "AbortError"))
    signal.addEventListener("abort", abort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort)
        pending.resolve(value)
      },
      (error) => {
        signal.removeEventListener("abort", abort)
        pending.reject(error)
      },
    )
    return pending.promise
  }

  async function mint(grant: Grant, path: Destination, signal: AbortSignal): Promise<Mint> {
    const target = destinationTargets[path]
    const org = path === "policy" ? PolicyGrant.safeParse(grant).data?.org : undefined
    if (path === "policy" && org === undefined) throw new AccountError("Unexpected Kilo organization grant")
    const params = tokenParams({ grant_type: "refresh_token", refresh_token: grant.refresh }, target)
    const token = await tokens(params, signer(grant.key), signal, target).catch((error: unknown) => {
      if (path === "gateway" && error instanceof OAuthError && error.code === "invalid_scope") {
        throw new GatewayReauthorizationRequired()
      }
      if (path in autoRoutingDestinations && error instanceof OAuthError) {
        if (error.code === "invalid_scope") throw new AutoRoutingReauthorizationRequired()
        if (error.status === 403 || error.code === "invalid_target")
          throw new AccountError("Kilo refused auto-routing access for this account")
      }
      if (error instanceof OAuthError && error.code === "invalid_grant") {
        evictGrant(grant.refresh)
        throw new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
      }
      throw error
    })
    if (
      token.answer.refresh_token !== undefined ||
      token.answer.refresh_token_expires_in !== undefined ||
      token.sub !== grant.sub ||
      token.org !== org ||
      token.sid !== grant.sid
    ) {
      throw new AccountError("Unexpected Kilo grant binding")
    }
    return {
      refresh: grant.refresh,
      sub: token.sub,
      sid: token.sid,
      access: token.answer.access_token,
      expiresAt: token.expiresAt,
    }
  }

  async function accessToken(grant: Grant, path: Destination, signal: AbortSignal): Promise<Mint> {
    const id = key(grant, path)
    const cached = minted.get(id)
    if (cached && Date.now() < cached.expiresAt - 1_000) return cached
    let flight = minting.get(id)
    if (!flight) {
      const start = epoch
      const pending = Promise.withResolvers<Mint>()
      const entry: Flight = {
        promise: pending.promise,
        controller: new AbortController(),
        waiters: new Set(),
        invalidated: false,
      }
      minting.set(id, entry)
      void mint(grant, path, entry.controller.signal).then(
        (value) => {
          // Invalidated while in flight (this grant rejected elsewhere, or forget()): the decoded bearer
          // belongs to a grant this process no longer trusts, so the waiter must not receive it at all.
          if (entry.invalidated || start !== epoch) {
            pending.reject(new AccountError("Kilo sign-in is inactive; run account logout before signing in again"))
            return
          }
          minted.set(id, value)
          pending.resolve(value)
        },
        (error: unknown) => pending.reject(error),
      )
      void pending.promise.then(
        () => {
          if (minting.get(id) === entry) minting.delete(id)
        },
        () => {
          if (minting.get(id) === entry) minting.delete(id)
        },
      )
      flight = entry
    }
    const token = {}
    flight.waiters.add(token)
    try {
      return await awaitAbort(flight.promise, signal)
    } finally {
      flight.waiters.delete(token)
      if (flight.waiters.size === 0) {
        if (minting.get(id) === flight) minting.delete(id)
        flight.controller.abort()
      }
    }
  }

  async function receive(
    grant: Grant,
    path: "" | "/balance",
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
  ) {
    const token = await accessToken(grant, path, signal)
    if (token.refresh !== grant.refresh || token.sub !== grant.sub || token.sid !== grant.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    await beforeSend?.()
    const response = await request(where.profile + path, {
      headers: { Authorization: "Bearer " + token.access },
      redirect: "error",
      ...secureFetch,
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
    } satisfies BunFetchRequestInit)
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 404)
        throw new AccountError("Kilo personal receiver does not accept UTS")
      throw new AccountError("Kilo profile request failed (HTTP " + response.status + ")")
    }
    return { body: await json(response), expiresAt: token.expiresAt }
  }

  async function profileSession(grant: Grant, signal: AbortSignal, beforeSend?: () => void | Promise<void>) {
    const { body, expiresAt } = await receive(grant, "", signal, beforeSend)
    const { id, email, name } = checked(Profile, body).user
    if (id !== grant.sub) throw new AccountError("Unexpected Kilo profile identity")
    return { profile: { email, name }, expiresAt }
  }

  async function profile(grant: Grant, signal: AbortSignal) {
    return (await profileSession(grant, signal)).profile
  }

  async function balance(grant: Grant, signal: AbortSignal, beforeSend?: () => void | Promise<void>) {
    const { body } = await receive(grant, "/balance", signal, beforeSend)
    return checked(Balance, body)
  }

  async function clientContext(grant: Grant, signal: AbortSignal, refresh?: boolean): Promise<ClientContextResult> {
    const token = await accessToken(grant, "", signal)
    if (token.refresh !== grant.refresh || token.sub !== grant.sub || token.sid !== grant.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    const result = await awaitAbort(
      KiloClientContext.resolveClientContext({
        origin: new URL(where.profile).origin,
        token: token.access,
        refresh,
        fetch: (url, init) => request(url.href, { ...init, ...secureFetch } satisfies BunFetchRequestInit),
      }),
      signal,
    )
    if (result.state.status === "available" && result.account !== grant.sub)
      throw new AccountError("Unexpected Kilo profile identity")
    return { ...result, expiresAt: Math.min(result.expiresAt, token.expiresAt) }
  }

  async function policy(grant: PolicyGrant, signal: AbortSignal) {
    const token = await accessToken(grant, "policy", signal)
    if (token.refresh !== grant.refresh || token.sub !== grant.sub || token.sid !== grant.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    return { access: token.access, expiresAt: token.expiresAt, origin: new URL(where.profile).origin }
  }

  async function autoRoutingToken(grant: Grant, purpose: AutoRoutingPurpose, signal: AbortSignal) {
    const token = await accessToken(grant, purpose, signal)
    if (token.refresh !== grant.refresh || token.sub !== grant.sub || token.sid !== grant.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    return { access: token.access, expiresAt: token.expiresAt }
  }

  async function models(grant: Grant, signal: AbortSignal, organization?: string) {
    const token = await accessToken(grant, "gateway", signal)
    if (token.refresh !== grant.refresh || token.sub !== grant.sub || token.sid !== grant.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    const headers = new Headers({ Authorization: "Bearer " + token.access })
    if (organization) headers.set(ORGANIZATION_HEADER, organization)
    const response = await request(where.gateway + "/models", {
      headers,
      redirect: "error",
      ...secureFetch,
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
    } satisfies BunFetchRequestInit)
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) invalidate(grant, token)
      throw new AccountError("Kilo Gateway model request failed (HTTP " + response.status + ")")
    }
    return checked(Catalog, await json(response)).data.map((model) => model.id)
  }

  async function gateway(
    grant: Grant,
    input: string,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void | Promise<void>,
  ) {
    const url = new URL(input)
    if (
      url.origin !== new URL(where.gateway).origin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith("/api/v1/")
    ) {
      throw new AccountError("Kilo Gateway request has an unexpected destination")
    }
    const token = await accessToken(grant, "gateway", signal)
    signal.throwIfAborted()
    await check()
    const headers = new Headers(init.headers)
    headers.delete("x-api-key")
    headers.delete("proxy-authorization")
    headers.delete("cookie")
    headers.set("Authorization", `Bearer ${token.access}`)
    const response = await request(url.href, {
      ...init,
      headers,
      redirect: "error",
      signal,
      ...secureFetch,
    } satisfies BunFetchRequestInit)
    try {
      await check()
    } catch (error) {
      void response.body?.cancel().catch(() => undefined)
      throw error
    }
    if (response.status === 401 || response.status === 403) invalidate(grant, token)
    return response
  }

  function onlyQuery(url: URL, keys: readonly string[]) {
    return (
      [...url.searchParams.keys()].every((item) => keys.includes(item)) &&
      keys.every((item) => url.searchParams.getAll(item).length <= 1)
    )
  }

  function autoRoutingDestination(url: URL, method: string): AutoRoutingPurpose | undefined {
    if (url.username || url.password || url.hash) return undefined
    if (url.origin === new URL(where.api).origin) {
      if (url.pathname === "/api/auto-routing/custom-routers" && !url.search)
        return method === "GET" ? "read" : method === "POST" || method === "DELETE" ? "write" : undefined
      if (url.pathname === "/api/auto-routing/platform-measurements" && method === "GET" && onlyQuery(url, ["router"]))
        return "read"
      if (
        /^\/api\/auto-routing\/custom-routers\/[^/]+\/[^/]+\/client-entries$/.test(url.pathname) &&
        (method === "POST" || (method === "DELETE" && onlyQuery(url, ["provider", "model"])))
      )
        return method === "POST" && url.search ? undefined : "write"
      return undefined
    }
    const base = managedAutoRoutingBase(env, source)
    if (!base || url.origin !== base || method !== "POST" || url.search) return undefined
    switch (url.pathname) {
      case "/v1/decide":
        return "decide"
      case "/v1/eval/plan":
        return "evalPlan"
      case "/v1/eval/case":
        return "evalCase"
      case "/v1/eval/result":
        return "evalResult"
      default:
        return undefined
    }
  }

  async function autoRouting(
    grant: Grant,
    input: string,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void | Promise<void>,
  ) {
    const url = new URL(input)
    const destination = autoRoutingDestination(url, (init.method ?? "GET").toUpperCase())
    if (!destination) {
      if (!managedAutoRoutingBase(env, source)) throw new AccountError("Auto routing is unavailable in staging")
      throw new AccountError("Kilo auto routing request has an unexpected destination")
    }
    const token = await accessToken(grant, destination, signal)
    signal.throwIfAborted()
    await check()
    const headers = new Headers(init.headers)
    headers.delete("x-api-key")
    headers.delete("proxy-authorization")
    headers.delete("cookie")
    headers.set("Authorization", `Bearer ${token.access}`)
    const response = await request(url.href, {
      ...init,
      headers,
      redirect: "error",
      signal,
      ...secureFetch,
    } satisfies BunFetchRequestInit)
    try {
      await check()
    } catch (error) {
      void response.body?.cancel().catch(() => undefined)
      throw error
    }
    return response
  }

  async function authorizeGateway(
    grant: Grant,
    request: Request,
    signal: AbortSignal,
    beforeSend: () => Promise<void>,
    organization?: string,
  ) {
    const url = new URL(request.url)
    if (
      url.origin !== new URL(where.gateway).origin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith("/api/v1/")
    ) {
      throw new AccountError("Kilo Gateway request has an unexpected destination")
    }
    const token = await accessToken(grant, "gateway", signal)
    signal.throwIfAborted()
    await beforeSend()
    signal.throwIfAborted()
    request.headers.delete("x-api-key")
    request.headers.delete("proxy-authorization")
    request.headers.delete("cookie")
    if (organization) request.headers.set(ORGANIZATION_HEADER, organization)
    request.headers.set("Authorization", `Bearer ${token.access}`)
    return token
  }

  // A Gateway refusal means the bearer this client minted is no longer accepted. Evict exactly that mint so the next
  // request mints again; a late refusal for an older mint never discards a newer one, and the refused request is
  // never replayed.
  function invalidate(grant: Grant, mint: GatewayMint) {
    const id = key(grant, "gateway")
    if (minted.get(id) !== mint) return
    minted.delete(id)
  }

  // Drops one grant's cached and in-flight mints. Scoped to the refresh identity: this client outlives account
  // replacements, and a dead grant's eviction must never touch its replacement's mints.
  function evictGrant(refresh: string) {
    for (const id of minted.keys()) if (id.endsWith("|" + refresh)) minted.delete(id)
    for (const [id, entry] of minting) {
      if (!id.endsWith("|" + refresh)) continue
      entry.invalidated = true
      entry.controller.abort()
      minting.delete(id)
    }
  }

  function forget(refresh?: string) {
    if (refresh !== undefined) return evictGrant(refresh)
    epoch++
    minted.clear()
    for (const flight of minting.values()) flight.controller.abort()
    minting.clear()
  }

  return {
    acquire,
    acquirePolicy,
    status,
    revoke,
    profile,
    profileSession,
    balance,
    models,
    authorizeGateway,
    gateway,
    autoRouting,
    autoRoutingToken,
    policy,
    policyToken: policy,
    clientContext,
    organizations: clientContext,
    invalidate,
    forget,
  }
}

export type Display = (
  challenge: { kind: "browser"; url: string } | { kind: "device"; url: string; code: string },
) => void

type Callback = { kind: "code"; code: string; receivedAt: number } | { kind: "error"; error: string; blocked: boolean }
type AuthorizationCode = { code: string; receivedAt: number; redirect: string; verifier: string }

async function loopback(
  issuer: string,
  scope: string,
  jkt: string,
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  org?: string,
): Promise<AuthorizationCode | undefined> {
  const state = randomBytes(32).toString("base64url")
  const verifier = randomBytes(32).toString("base64url")
  const callback = Promise.withResolvers<Callback>()
  let consumed = false
  let host = ""
  const server = createServer((request, response) => {
    const params = request.url?.startsWith(CALLBACK + "?")
      ? new URLSearchParams(request.url.slice(CALLBACK.length + 1))
      : undefined
    const one = (name: string) => (params?.getAll(name).length === 1 ? params.get(name) : undefined)
    const code = one("code")
    const error = one("error")
    const matches =
      !consumed &&
      request.method === "GET" &&
      request.headers.host === host &&
      one("state") === state &&
      one("iss") === issuer
    const valid =
      matches &&
      ((code && /^[A-Za-z0-9_-]+$/.test(code) && !params?.has("error")) ||
        (error && /^[a-z_]+$/.test(error) && !params?.has("code")))
    response.writeHead(valid ? 200 : 400, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "close",
    })
    if (!valid) {
      response.end("Invalid Kilo sign-in callback.")
      return
    }
    consumed = true
    if (error) {
      const blocked =
        org !== undefined && error === "access_denied" && one("error_description") === "the account cannot authorize"
      response.end(
        blocked
          ? "This account could not authorize the organization change. Return to Kilo for details."
          : "Kilo authorization did not complete. Return to Kilo for details.",
      )
      callback.resolve({ kind: "error", error, blocked })
      return
    }
    response.end(
      org === undefined ? "Return to Kilo to finish signing in." : "Return to Kilo to finish changing organizations.",
    )
    if (code) callback.resolve({ kind: "code", code, receivedAt: Date.now() })
  })
  const listening = Promise.withResolvers<boolean>()
  server.once("error", () => listening.resolve(false))
  server.listen(0, LOOPBACK, () => listening.resolve(true))
  if (!(await listening.promise)) return undefined
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SIGN_IN_TIMEOUT)])
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new AccountError("Kilo callback listener has no port")
    host = LOOPBACK + ":" + address.port
    const redirect = "http://" + host + CALLBACK
    const params = new URLSearchParams({
      scope,
      client_id: CLIENT,
      response_type: "code",
      redirect_uri: redirect,
      state,
      code_challenge: digest(verifier),
      code_challenge_method: "S256",
      dpop_jkt: jkt,
    })
    if (org) params.set("org", org)
    const url = issuer + "/authorize?" + params.toString()
    display({ kind: "browser", url })
    const ready = Promise.withResolvers<Callback | undefined>()
    const abort = () =>
      ready.reject(new AccountError(signal.aborted ? "Kilo sign-in cancelled" : "Kilo browser sign-in expired"))
    if (deadline.aborted) abort()
    else {
      deadline.addEventListener("abort", abort, { once: true })
      void callback.promise.then(ready.resolve)
      void open(url).catch(() => ready.resolve(undefined))
    }
    const result = await ready.promise.finally(() => deadline.removeEventListener("abort", abort))
    if (!result) return undefined
    if (result.kind === "error") {
      if (result.blocked)
        throw new AccountError(
          "Kilo could not authorize this account for the selected organization. Use the same Kilo account in your browser and complete organization SSO if required. If it still fails, ask an organization admin to verify your access.",
        )
      if (result.error === "temporarily_unavailable")
        throw new AccountError("Kilo browser sign-in is temporarily unavailable; start again later")
      if (result.error === "access_denied") throw new AccountError("Kilo browser sign-in was denied")
      throw new AccountError("Kilo browser sign-in was refused")
    }
    return { code: result.code, receivedAt: result.receivedAt, redirect, verifier }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
