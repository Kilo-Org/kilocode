import { KiloClientContext } from "@kilocode/gateway-core"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import {
  AccountError,
  EnvironmentSchema,
  environment,
  gatewayBaseURL,
  location,
  managedApiBase,
  managedAutoRoutingBase,
  managedGatewayBase,
  type Environment,
} from "./uts-endpoints"
import {
  AUTO_ROUTING_READ_SCOPE,
  AUTO_ROUTING_WORKER_SCOPES,
  AUTO_ROUTING_WRITE_SCOPE,
  autoRoutingDestination as resolveAutoRoutingDestination,
  isWorkerPurpose,
  type AutoRoutingPurpose,
} from "./uts-auto-routing"
import { OrganizationAccessBlockedError, loopback, type AuthorizationCode, type Display } from "./uts-loopback"
import {
  OAuthDescription,
  OAuthError,
  SignInRefusedError,
  TransportError,
  boundedRetry,
  checked,
  devicePollInterval,
  json,
  retryAfter,
  retryUnavailable,
  signer,
  signInRefusal,
  type Wait,
} from "./uts-transport"

export {
  AccountError,
  SignInRefusedError,
  environment,
  gatewayBaseURL,
  managedApiBase,
  managedAutoRoutingBase,
  managedGatewayBase,
  type Environment,
}
export { AUTO_ROUTING_READ_SCOPE, AUTO_ROUTING_WORKER_SCOPES, AUTO_ROUTING_WRITE_SCOPE, type AutoRoutingPurpose }
export type { Display }

export type ClientContextResult = KiloClientContext.ClientContextResult
export type ClientContextState = KiloClientContext.ClientContextState
export type ClientContextReason = KiloClientContext.ClientContextReason
export type ClientContextProfile = KiloClientContext.Profile

const CLIENT = "kilo-cli"
const HTTP_TIMEOUT = 10_000
export const PROFILE_SCOPE = "kilo-api:profile.read"
export const POLICY_SCOPE = "kilo-api:permission-policy.read"
const PROFILE_AUDIENCE = "kilo-api"
const GATEWAY_SCOPE = "kilo-gateway:inference"
const GATEWAY_AUDIENCE = "kilo-gateway"
const AUTO_ROUTING_AUDIENCE = "kilo-api"
const AUTO_ROUTING_WORKER_AUDIENCE = "auto-routing"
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
const POLICY_GRANT_SCOPE = `${POLICY_SCOPE} ${PROFILE_SCOPE}`
const autoRoutingTargets: Record<AutoRoutingPurpose, { scope: string; audience: string }> = {
  read: { scope: AUTO_ROUTING_READ_SCOPE, audience: AUTO_ROUTING_AUDIENCE },
  write: { scope: AUTO_ROUTING_WRITE_SCOPE, audience: AUTO_ROUTING_AUDIENCE },
  decide: { scope: AUTO_ROUTING_WORKER_SCOPES.decide, audience: AUTO_ROUTING_WORKER_AUDIENCE },
  evalPlan: { scope: AUTO_ROUTING_WORKER_SCOPES.evalPlan, audience: AUTO_ROUTING_WORKER_AUDIENCE },
  evalCase: { scope: AUTO_ROUTING_WORKER_SCOPES.evalCase, audience: AUTO_ROUTING_WORKER_AUDIENCE },
  evalResult: { scope: AUTO_ROUTING_WORKER_SCOPES.evalResult, audience: AUTO_ROUTING_WORKER_AUDIENCE },
}
const JWT = z.string().regex(/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/)
const Environment = EnvironmentSchema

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
type Issued = {
  answer: z.infer<typeof TokenResponse>
  sub: string
  sid: string
  org?: string
  expiresAt: number
  requestedAt: number
}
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
    "interaction_required",
    "invalid_request",
    "invalid_grant",
    "invalid_scope",
    "invalid_target",
    "invalid_dpop_proof",
    "temporarily_unavailable",
  ]),
  error_description: OAuthDescription.optional().catch(undefined),
})

function tokenParams(fields: Record<string, string>, target = profileTarget) {
  return new URLSearchParams({ ...fields, scope: target.scope, resource: `urn:kilo:service:${target.audience}` })
}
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
    } satisfies BunFetchRequestInit).catch((error: unknown) => {
      if (signal.aborted) throw error
      throw new TransportError(error instanceof Error ? error.message : "Kilo sign-in transport failed")
    })
    if (!response.ok) {
      const parsed = ErrorResponse.safeParse(await json(response).catch(() => undefined))
      throw new OAuthError(
        response.status,
        parsed.success ? parsed.data.error : "request_failed",
        retryAfter(response.headers.get("Retry-After")),
        parsed.success ? parsed.data.error_description : undefined,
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
      requestedAt,
    }
  }

  async function redeem(
    code: AuthorizationCode,
    device: ReturnType<typeof signer>,
    signal: AbortSignal,
    target: { scope: string; audience: string } = profileTarget,
    finishDispatched = false,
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
    const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
    const retrySignal = AbortSignal.any([signal, timeout])
    const requestSignal = finishDispatched ? timeout : retrySignal
    // Only the explicit issuer 503 is replayed with a fresh proof; a transport failure is ambiguous.
    return retryUnavailable(() => tokens(params, device, requestSignal, target), deadline, retrySignal, wait).catch(
      (error: unknown) => {
        if (error instanceof OAuthError && error.status === 400 && error.code === "access_denied")
          throw signInRefusal("browser", error.description)
        throw error
      },
    )
  }

  async function acquirePolicy(
    org: string,
    grant: Grant,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
    receive: (policy: PolicyGrant, authorized: boolean) => Promise<void>,
    deviceFallback = false,
  ) {
    const device = signer(grant.key)
    const code = await loopback(where.issuer, POLICY_GRANT_SCOPE, device.jkt, display, open, signal, org)
    if (!code && !deviceFallback) throw new AccountError("Kilo callback listener unavailable")
    // No loopback listener (or the browser could not open): only fall back to the headless device flow when the
    // caller can display the device code (e.g., CLI `select-organization`). Otherwise fail fast instead of polling
    // an invisible challenge until expiry.
    const issued = code
      ? await redeem(code, device, signal, policyTarget, true)
      : await acquireDevice(
          (params, pollSignal) =>
            tokens(params, device, pollSignal, policyTarget).catch((error: unknown) => {
              if (error instanceof OAuthError && error.code === "access_denied")
                throw new OrganizationAccessBlockedError()
              throw error
            }),
          display,
          signal,
          POLICY_GRANT_SCOPE,
          org,
          policyTarget,
        )
    const { answer, sub, sid, org: issuedOrg } = issued
    const policy = PolicyGrant.safeParse({ org, sub, sid, refresh: answer.refresh_token, key: grant.key })
    if (!policy.success) throw new AccountError("Unexpected Kilo organization grant")
    const authorized = sub === grant.sub && issuedOrg === org && answer.refresh_token_expires_in !== undefined
    await receive(policy.data, authorized)
    if (!authorized)
      throw new AccountError("Kilo did not authorize the selected organization for the signed-in account")
    return policy.data
  }

  // Silent organization mint: the primary grant itself exchanges at /token for an org-scoped policy token, so a
  // non-SSO organization needs no browser. The returned grant reuses the primary refresh, sid and key; it is never
  // journaled or revoked separately, and its access tokens are cached per (sid, org) so one organization's token
  // is never served for another. `undefined` means the issuer needs interaction (SSO) or predates this mint; the
  // caller may then fall back to `acquirePolicy` for an explicit user action. A non-member is refused outright.
  type SilentMint = { access: string; expiresAt: number }
  const silent = new Map<string, SilentMint>()
  // In-flight silent mints, each tagged with its refresh: `forget()` and `evictGrant()` drop them, so a mint that
  // settles after its grant was forgotten never writes its bearer back into `silent`.
  const silentFlights = new Set<{ refresh: string; live: boolean }>()
  function silentKey(grant: Grant, org: string) {
    return grant.sid + "|" + org + "|" + grant.refresh
  }

  function silentRefusal(error: unknown, grant: Grant) {
    if (error instanceof OAuthError && error.code === "access_denied") throw new OrganizationAccessBlockedError()
    if (error instanceof OAuthError && error.code === "invalid_grant") {
      evictGrant(grant.refresh)
      throw new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
    }
    if (
      error instanceof OAuthError &&
      (error.code === "interaction_required" || error.code === "invalid_scope" || error.code === "invalid_request")
    )
      return undefined
    throw error
  }

  // `force` skips the cached bearer: a 401 retry (`fresh`) must never resend the token the receiver just rejected.
  async function silentPolicy(
    org: string,
    grant: Grant,
    signal: AbortSignal,
    force = false,
  ): Promise<PolicyGrant | undefined> {
    const policy = PolicyGrant.safeParse({ org, sub: grant.sub, sid: grant.sid, refresh: grant.refresh, key: grant.key })
    if (!policy.success) throw new AccountError("Unexpected Kilo organization grant")
    const id = silentKey(grant, org)
    const cached = force ? undefined : silent.get(id)
    if (cached && Date.now() < cached.expiresAt - 1_000) return policy.data
    const params = tokenParams({ grant_type: "refresh_token", refresh_token: grant.refresh, org }, policyTarget)
    // Sign before registering the flight: a synchronous signer failure must never leave a flight behind.
    const proof = signer(grant.key)
    const flight = { refresh: grant.refresh, live: true }
    silentFlights.add(flight)
    const issued = await tokens(params, proof, signal, policyTarget)
      .catch((error: unknown) => silentRefusal(error, grant))
      .finally(() => silentFlights.delete(flight))
    if (issued === undefined) return undefined
    if (issued.sub !== grant.sub || issued.sid !== grant.sid || issued.org !== org)
      throw new AccountError("Unexpected Kilo token binding")
    if (!flight.live) throw new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
    silent.set(id, { access: issued.answer.access_token, expiresAt: issued.expiresAt })
    return policy.data
  }

  async function silentToken(grant: PolicyGrant, signal: AbortSignal, fresh: boolean) {
    const id = silentKey(grant, grant.org)
    const cached = fresh ? undefined : silent.get(id)
    if (cached && Date.now() < cached.expiresAt - 1_000) return cached
    const minted = (await silentPolicy(grant.org, grant, signal, true)) ? silent.get(id) : undefined
    if (!minted) throw new AccountError("Kilo did not authorize the selected organization for the signed-in account")
    return minted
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

  async function acquireDevice<T>(
    complete: (params: URLSearchParams, signal: AbortSignal) => Promise<T>,
    display: Display,
    signal: AbortSignal,
    scope = GRANT_SCOPE,
    org?: string,
    target: { scope: string; audience: string } = profileTarget,
  ): Promise<T> {
    const started = Date.now()
    let challenge
    try {
      const form = new URLSearchParams({ scope })
      if (org !== undefined) form.set("org", org)
      challenge = checked(Device, await json(await post("/device_authorization", form, signal)))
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
    const params = tokenParams(
      { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: challenge.device_code },
      target,
    )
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
        const retry = devicePoll(error, { interval, delay }, deadline)
        interval = retry.interval
        delay = retry.delay
      }
    }
  }

  // The next poll delay after a failed device poll: issuer-paced for OAuth refusals, doubling for transport
  // failures, and a throw for anything else (including a denial, which `devicePollInterval` rethrows as refusal).
  function devicePoll(error: unknown, state: { interval: number; delay: number }, deadline: number) {
    if (error instanceof OAuthError) {
      const interval = devicePollInterval(error, state.interval)
      const delay = Math.max(interval, error.retryAfter)
      if (error.code === "temporarily_unavailable" && delay >= deadline - Date.now()) throw error
      return { interval, delay }
    }
    if (
      error instanceof TransportError ||
      error instanceof TypeError ||
      (error instanceof Error && error.name === "TimeoutError")
    )
      return { interval: state.interval, delay: state.delay * 2 }
    throw error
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

  type Destination = "" | "/balance" | "gateway" | "policy" | "org-balance" | AutoRoutingPurpose
  type OrgTarget = { id: string; param: boolean }
  const destinationTargets: Record<Destination, { scope: string; audience: string }> = {
    "": profileTarget,
    "/balance": profileTarget,
    gateway: gatewayTarget,
    policy: policyTarget,
    "org-balance": profileTarget,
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
  // `refreshAt` reuses a mint only until its safety margin: a quarter of its TTL, clamped to 1–30s, so a
  // 600s policy JWT re-mints 30s before expiry (well above the 10s HTTP timeout) instead of at the cliff.
  type Mint = GatewayMint & { readonly refreshAt: number }
  type Flight = { promise: Promise<Mint>; controller: AbortController; waiters: Set<object>; invalidated: boolean }
  const minted = new Map<string, Mint>()
  const minting = new Map<string, Flight>()
  let epoch = 0

  function key(grant: Grant, path: Destination, org?: string) {
    return path + "|" + (org ?? "") + "|" + grant.sub + "|" + grant.sid + "|" + grant.refresh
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

  async function mint(grant: Grant, path: Destination, signal: AbortSignal, org?: OrgTarget): Promise<Mint> {
    const target = destinationTargets[path]
    const bound =
      path === "policy" ? PolicyGrant.safeParse(grant).data?.org : path === "org-balance" ? org?.id : undefined
    if ((path === "policy" || path === "org-balance") && bound === undefined)
      throw new AccountError("Unexpected Kilo organization grant")
    const fields: Record<string, string> = {
      grant_type: "refresh_token",
      refresh_token: grant.refresh,
      ...(org?.param && bound !== undefined ? { org: bound } : {}),
    }
    const params = tokenParams(fields, target)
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
      if (
        path === "policy" &&
        error instanceof OAuthError &&
        (error.status === 401 || error.status === 403 || error.code === "invalid_scope" || error.code === "invalid_target")
      ) {
        throw new AccountError("Kilo denied organization policy access for this account")
      }
      throw error
    })
    if (
      token.answer.refresh_token !== undefined ||
      token.answer.refresh_token_expires_in !== undefined ||
      token.sub !== grant.sub ||
      token.org !== bound ||
      token.sid !== grant.sid
    ) {
      throw new AccountError("Unexpected Kilo grant binding")
    }
    const margin =
      path === "policy"
        ? Math.min(30_000, Math.max(1_000, Math.floor((token.expiresAt - token.requestedAt) / 4)))
        : 1_000
    return {
      refresh: grant.refresh,
      sub: token.sub,
      sid: token.sid,
      access: token.answer.access_token,
      expiresAt: token.expiresAt,
      refreshAt: token.expiresAt - margin,
    }
  }

  async function accessToken(
    grant: Grant,
    path: Destination,
    signal: AbortSignal,
    fresh = false,
    org?: OrgTarget,
  ): Promise<Mint> {
    const id = key(grant, path, org?.id)
    const cached = fresh ? undefined : minted.get(id)
    if (cached && Date.now() < cached.refreshAt) return cached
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
      void mint(grant, path, entry.controller.signal, org).then(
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

  async function balance(
    grant: Grant,
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
    policy?: PolicyGrant & { silent?: boolean },
  ) {
    if (policy) {
      const value = await orgBalance(grant, policy, signal, beforeSend).catch((error: unknown) => {
        if (signal.aborted) throw error
        if (error instanceof OAuthError) {
          if (
            error.status === 401 ||
            error.status === 403 ||
            error.code === "invalid_scope" ||
            error.code === "interaction_required" ||
            error.code === "invalid_request" ||
            error.code === "invalid_target" ||
            error.code === "access_denied" ||
            error.code === "invalid_grant"
          )
            return undefined
          throw error
        }
        if (error instanceof AccountError) return undefined
        throw error
      })
      if (value) return value
    }
    const { body } = await receive(grant, "/balance", signal, beforeSend)
    return checked(Balance, body)
  }

  async function orgBalance(
    grant: Grant,
    policy: PolicyGrant & { silent?: boolean },
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
  ) {
    const shared = policy.silent ?? policy.refresh === grant.refresh
    const source = shared ? grant : policy
    const org = { id: policy.org, param: shared }
    const token = await accessToken(source, "org-balance", signal, false, org)
    if (token.refresh !== source.refresh || token.sub !== source.sub || token.sid !== source.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    await beforeSend?.()
    const response = await request(where.profile + "/balance?organizationId=" + encodeURIComponent(policy.org), {
      headers: { Authorization: "Bearer " + token.access },
      redirect: "error",
      ...secureFetch,
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
    } satisfies BunFetchRequestInit)
    if (response.status === 401 || response.status === 403) {
      minted.delete(key(source, "org-balance", policy.org))
      void response.body?.cancel().catch(() => undefined)
      return undefined
    }
    if (!response.ok) throw new AccountError("Kilo profile request failed (HTTP " + response.status + ")")
    return checked(Balance, await json(response))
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

  async function policy(grant: PolicyGrant, signal: AbortSignal, options?: { fresh?: boolean; silent?: boolean }) {
    // A silent grant's refresh is the primary grant's: refreshing it without `org` would mint a personal token,
    // so its org-scoped access token is always minted (or re-minted on `fresh`) at /token with `org`. A caller
    // names a silent grant explicitly (`silent`), since a restarted process has no silent mint cached yet.
    if (options?.silent || silent.has(silentKey(grant, grant.org))) {
      const token = await silentToken(grant, signal, options?.fresh === true)
      return { access: token.access, expiresAt: token.expiresAt, origin: new URL(where.profile).origin }
    }
    const token = await accessToken(grant, "policy", signal, options?.fresh)
    if (token.refresh !== grant.refresh || token.sub !== grant.sub || token.sid !== grant.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    return { access: token.access, expiresAt: token.expiresAt, origin: new URL(where.profile).origin }
  }

  async function autoRoutingToken(grant: Grant, purpose: AutoRoutingPurpose, signal: AbortSignal) {
    if (isWorkerPurpose(purpose) && managedAutoRoutingBase(env, source) === undefined)
      throw new AccountError("Auto-routing is not available in this environment")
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

  // One purpose-scoped request: mint, re-verify the caller's generation fence, send with only the minted
  // bearer (never a caller-supplied credential), then fence again before the response is handed back.
  async function authorizedRequest(
    grant: Grant,
    purpose: Destination,
    url: URL,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void | Promise<void>,
    invalidateOnRefusal: boolean,
  ) {
    const token = await accessToken(grant, purpose, signal)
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
    if (invalidateOnRefusal && (response.status === 401 || response.status === 403)) invalidate(grant, token)
    return response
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
    return authorizedRequest(grant, "gateway", url, init, signal, check, true)
  }

  function autoRoutingDestination(url: URL, method: string): AutoRoutingPurpose | undefined {
    return resolveAutoRoutingDestination(url, method, new URL(where.api).origin, managedAutoRoutingBase(env, source))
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
    return authorizedRequest(grant, destination, url, init, signal, check, false)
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
    else request.headers.delete(ORGANIZATION_HEADER)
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
    for (const id of silent.keys()) if (id.endsWith("|" + refresh)) silent.delete(id)
    for (const flight of silentFlights) if (flight.refresh === refresh) flight.live = false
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
    silent.clear()
    for (const flight of silentFlights) flight.live = false
    minted.clear()
    for (const flight of minting.values()) flight.controller.abort()
    minting.clear()
  }

  return {
    acquire,
    acquirePolicy,
    silentPolicy,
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
