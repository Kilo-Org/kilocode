import { HEADER_ORGANIZATIONID, resolveClientContext, type ClientContextResult } from "@kilocode/kilo-gateway"
import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from "node:crypto"
import { createServer } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import { AccountContextError } from "../permission/account-context-wire"
import { loginFlow } from "./browser"
import { MAX_RETRY_AFTER_SECONDS, type AccountFailureReason } from "./wire"
import { waitForAccount } from "./wait"

const CLIENT = "kilo-cli"
const LOOPBACK = "127.0.0.1"
const CALLBACK = "/callback"
const SIGN_IN_TIMEOUT = 600_000
const HTTP_TIMEOUT = 10_000
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const PROFILE_AUDIENCE = "kilo-api"
const GATEWAY_SCOPE = "kilo-gateway:inference"
const GATEWAY_AUDIENCE = "kilo-gateway"
export const HostedScopes = {
  read: "cloud-agent-next:sessions.read",
  write: "cloud-agent-next:sessions.write",
  delete: "cloud-agent-next:sessions.delete",
  repositories: "kilo-api:cloud-agent.repositories.read",
} as const
export type HostedScope = (typeof HostedScopes)[keyof typeof HostedScopes]
export const HostedOrganizationRepositoryScope = "kilo-api:cloud-agent.sessions.read" as const
export type HostedCredentialScope = HostedScope | typeof HostedOrganizationRepositoryScope
const CLOUD_AGENT_AUDIENCE = "cloud-agent-next"
const hostedScopes = Object.values(HostedScopes)
const hostedWorkerScopes = [HostedScopes.read, HostedScopes.write, HostedScopes.delete]
const LIVE_SCOPE = "session-ingest:live.connect"
const INGEST_SCOPE = "session-ingest:sessions.write"
const INGEST_AUDIENCE = "session-ingest"
const EVENT_SCOPE = "event-service:events.subscribe"
const EVENT_AUDIENCE = "event-service"
const SESSION_READ_SCOPE = HostedOrganizationRepositoryScope
// Only use a scope the issuer already granted. Not all issuers admit Exa at CLI sign-in.
const EXA_SCOPE = "kilo-api:exa.search"
const GRANT_SCOPE = `${PROFILE_SCOPE} ${GATEWAY_SCOPE} ${EVENT_SCOPE} ${SESSION_READ_SCOPE}`
const RELAY_SCOPE = `${LIVE_SCOPE} ${INGEST_SCOPE}`
const ROSTER_SCOPE = "session-ingest:live.register"
const ROSTER_GRANT_SCOPE = `${ROSTER_SCOPE} ${INGEST_SCOPE}`
const AUTO_ROUTING_READ_SCOPE = "kilo-api:auto-routing.read"
const AUTO_ROUTING_WRITE_SCOPE = "kilo-api:auto-routing.write"
const AUTO_ROUTING_AUDIENCE = "kilo-api"
const AUTO_ROUTING_WORKER_AUDIENCE = "auto-routing"
const AUTO_ROUTING_WORKER_SCOPES = {
  decide: "auto-routing:custom-router.decide",
  evalPlan: "auto-routing:custom-router.eval-plan",
  evalCase: "auto-routing:custom-router.eval-case",
  evalResult: "auto-routing:custom-router.eval-result",
} as const
const AUTO_ROUTING_GRANT_SCOPE = [
  AUTO_ROUTING_READ_SCOPE,
  AUTO_ROUTING_WRITE_SCOPE,
  AUTO_ROUTING_WORKER_SCOPES.decide,
  AUTO_ROUTING_WORKER_SCOPES.evalPlan,
  AUTO_ROUTING_WORKER_SCOPES.evalCase,
  AUTO_ROUTING_WORKER_SCOPES.evalResult,
].join(" ")
const profileTarget = { scope: PROFILE_SCOPE, audience: PROFILE_AUDIENCE }
const gatewayTarget = { scope: GATEWAY_SCOPE, audience: GATEWAY_AUDIENCE }
const policyTarget = { scope: POLICY_SCOPE, audience: PROFILE_AUDIENCE }
const ingestTarget = { scope: INGEST_SCOPE, audience: INGEST_AUDIENCE }
const liveTarget = { scope: LIVE_SCOPE, audience: INGEST_AUDIENCE }
const rosterTarget = { scope: ROSTER_SCOPE, audience: INGEST_AUDIENCE }
const eventTarget = { scope: EVENT_SCOPE, audience: EVENT_AUDIENCE }
const sessionReadTarget = { scope: SESSION_READ_SCOPE, audience: PROFILE_AUDIENCE }
const exaTarget = { scope: EXA_SCOPE, audience: PROFILE_AUDIENCE }

export type SessionReadRequest =
  | { procedure: "cliSessionsV2.list"; input: { cursor?: string; limit?: number; gitUrl?: string } }
  | { procedure: "cliSessionsV2.get"; input: { session_id: string } }
  | { procedure: "cliSessionsV2.getSessionMessages" | "cliSessionsV2.getSessionDiff"; input: { session_id: string } }
const autoRoutingReadTarget = { scope: AUTO_ROUTING_READ_SCOPE, audience: AUTO_ROUTING_AUDIENCE }
const autoRoutingWriteTarget = { scope: AUTO_ROUTING_WRITE_SCOPE, audience: AUTO_ROUTING_AUDIENCE }
const autoRoutingDecideTarget = { scope: AUTO_ROUTING_WORKER_SCOPES.decide, audience: AUTO_ROUTING_WORKER_AUDIENCE }
const autoRoutingEvalPlanTarget = {
  scope: AUTO_ROUTING_WORKER_SCOPES.evalPlan,
  audience: AUTO_ROUTING_WORKER_AUDIENCE,
}
const autoRoutingEvalCaseTarget = {
  scope: AUTO_ROUTING_WORKER_SCOPES.evalCase,
  audience: AUTO_ROUTING_WORKER_AUDIENCE,
}
const autoRoutingEvalResultTarget = {
  scope: AUTO_ROUTING_WORKER_SCOPES.evalResult,
  audience: AUTO_ROUTING_WORKER_AUDIENCE,
}
type Target =
  | typeof profileTarget
  | typeof gatewayTarget
  | typeof policyTarget
  | typeof ingestTarget
  | typeof liveTarget
  | typeof rosterTarget
  | typeof eventTarget
  | typeof sessionReadTarget
  | typeof exaTarget
  | typeof autoRoutingReadTarget
  | typeof autoRoutingWriteTarget
  | typeof autoRoutingDecideTarget
  | typeof autoRoutingEvalPlanTarget
  | typeof autoRoutingEvalCaseTarget
  | typeof autoRoutingEvalResultTarget
const JWT = z.string().regex(/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/)
const locations = {
  production: {
    issuer: "https://uts.kiloapps.io",
    profile: "https://app.kilo.ai/api/profile",
    api: "https://api.kilo.ai",
    gateway: "https://ai-gateway.kilo.ai/api/v1",
    ingest: "https://ingest.kilosessions.ai",
  },
  staging: {
    issuer: "https://uts-staging.kiloapps.io",
    profile: "https://staging-app.kilo.ai/api/profile",
    api: "https://staging-app.kilo.ai",
    gateway: "https://staging-ai-gateway.kilo.ai/api/v1",
    ingest: undefined,
  },
} as const

/**
 * The development endpoints are loopback-only and may be moved to private ports by the owner of the process, so a
 * test fixture never has to claim a port a normal local stack uses. Production and staging stay pinned.
 */
function development(source: Record<string, string | undefined> = process.env) {
  const parse = (value: string | undefined, fallback: string) => {
    let url: URL
    try {
      url = new URL(value ?? fallback)
    } catch {
      throw new AccountError("Invalid development endpoint override")
    }
    if (
      url.protocol !== "http:" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new AccountError("Invalid development endpoint override")
    }
    return url
  }
  const origin = (value: string | undefined, fallback: string) => {
    const url = parse(value, fallback)
    if (url.pathname !== "/") throw new AccountError("Invalid development endpoint override")
    return url.origin
  }
  const endpoint = (value: string | undefined, fallback: string) => parse(value, fallback).href
  return {
    issuer: origin(source.KILO_CLI_UTS_DEV_ISSUER, "http://localhost:8800"),
    profile: endpoint(source.KILO_CLI_UTS_DEV_PROFILE, "http://localhost:3000/api/profile"),
    api: origin(source.KILO_API_URL, "http://localhost:3000"),
    gateway: endpoint(source.KILO_CLI_UTS_DEV_GATEWAY, "http://localhost:3010/api/v1"),
    ingest: origin(source.KILO_SESSION_INGEST_URL, "http://localhost:8821"),
  }
}

function location(env: Environment) {
  return env === "development" ? development() : locations[env]
}

const Environment = z.enum(["production", "staging", "development"])
export type Environment = z.infer<typeof Environment>
export function environment(input: string | undefined): Environment {
  const parsed = Environment.safeParse(input ?? "production")
  if (!parsed.success) throw new AccountError("Invalid KILO_CLI_UTS_ENVIRONMENT")
  return parsed.data
}

export function managedGatewayBase(env: Environment): string {
  return location(env).gateway
}

/** The Kilo API REST origin the managed bearer may target for account operations. */
export function managedApiBase(env: Environment): string {
  return new URL(location(env).api).origin
}

export function managedSessionIngestBase(env: Environment): string | undefined {
  return location(env).ingest
}

export function managedEventServiceBase(env: Environment): string | undefined {
  if (env === "production") return "https://events.kiloapps.io"
  // Event Service has no staging receiver. Never send a staging bearer to production.
  if (env === "staging") return undefined
  const base = process.env.KILO_EVENT_SERVICE_URL || process.env.EVENT_SERVICE_URL || "http://localhost:8809"
  const url = new URL(base.replace(/^ws:/, "http:"))
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) throw new AccountError("Invalid development Event Service endpoint")
  return url.origin
}

/** The public auto-routing Worker origin a managed bearer may target. Staging has no receiver. */
export function managedAutoRoutingBase(env: Environment): string | undefined {
  if (env === "staging") return undefined
  // Production stays pinned: an inherited override must never redirect a production bearer.
  if (env === "production") return "https://auto-routing.kiloapps.io"
  const configured = process.env.KILO_AUTO_ROUTING_URL?.trim()
  const url = new URL(configured || "http://localhost:8810")
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) throw new AccountError("Invalid development auto-routing endpoint")
  return url.origin
}

export class AccountError extends Error {
  constructor(
    message: string,
    readonly reason: AccountFailureReason = "unavailable",
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
  }
}

export class GatewayReauthorizationRequired extends AccountError {
  constructor() {
    super("Sign out of Kilo and sign in again to authorize Kilo Gateway.")
  }
}

export class SessionIngestReauthorizationRequired extends AccountError {
  constructor() {
    super("To reconnect session sync, run `kilo account logout` and `kilo account login`.")
  }
}

export class EventsReauthorizationRequired extends AccountError {
  constructor() {
    super("To share which sessions you are viewing, run `kilo account logout` and `kilo account login`.")
  }
}

export class AutoRoutingReauthorizationRequired extends AccountError {
  constructor() {
    super(
      "To use custom auto routers, run `kilo account logout` and `kilo account login` so this device can authorize auto routing.",
      "reconnect_required",
    )
  }
}

/** An organization balance mint that did not bind to the selected organization; the caller falls back to personal. */
class OrgBalanceMismatch extends AccountError {
  constructor() {
    super("Kilo organization balance token does not match the selected organization")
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
    INGEST_SCOPE,
    EVENT_SCOPE,
    LIVE_SCOPE,
    ROSTER_SCOPE,
    SESSION_READ_SCOPE,
    EXA_SCOPE,
    AUTO_ROUTING_READ_SCOPE,
    AUTO_ROUTING_WRITE_SCOPE,
    AUTO_ROUTING_WORKER_SCOPES.decide,
    AUTO_ROUTING_WORKER_SCOPES.evalPlan,
    AUTO_ROUTING_WORKER_SCOPES.evalCase,
    AUTO_ROUTING_WORKER_SCOPES.evalResult,
    ...hostedScopes,
  ]),
})
const TokenResponse = Access.extend({
  issued_tokens: z.tuple([
    Access.extend({
      audience: z.enum([
        PROFILE_AUDIENCE,
        GATEWAY_AUDIENCE,
        INGEST_AUDIENCE,
        EVENT_AUDIENCE,
        CLOUD_AGENT_AUDIENCE,
        AUTO_ROUTING_AUDIENCE,
        AUTO_ROUTING_WORKER_AUDIENCE,
      ]),
    }),
  ]),
  refresh_token: RefreshToken.optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
})
type Issued = { answer: z.infer<typeof TokenResponse>; sub: string; sid: string; org?: string; expiresAt: number }
const Claims = Identity.extend({
  iss: z.string(),
  env: Environment,
  aud: z.enum([
    PROFILE_AUDIENCE,
    GATEWAY_AUDIENCE,
    INGEST_AUDIENCE,
    EVENT_AUDIENCE,
    CLOUD_AGENT_AUDIENCE,
    AUTO_ROUTING_AUDIENCE,
    AUTO_ROUTING_WORKER_AUDIENCE,
  ]),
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
const Profile = z.object({ user: z.object({ id: z.string(), email: z.string(), name: z.string().nullable() }) })
const Balance = z.object({ balance: z.number().finite(), isDepleted: z.boolean() })
const Status = z.discriminatedUnion("active", [
  z.object({ active: z.literal(false) }),
  Identity.extend({
    active: z.literal(true),
    iss: z.string(),
    client_id: z.literal(CLIENT),
    token_type: z.string().optional(),
    scope: z
      .string()
      .transform((value) => new Set(value.split(" ")))
      .refine((scopes) => scopes.has(PROFILE_SCOPE)),
    exp: z.number().int().positive(),
  }),
])
// RFC 6749 §5.2 error_description charset, capped so issuer text stays a short sentence.
const OAuthDescription = z.string().regex(/^[\x20\x21\x23-\x5b\x5d-\x7e]{1,200}$/)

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
    "use_dpop_nonce",
    "temporarily_unavailable",
    "rate_limited",
  ]),
  error_description: OAuthDescription.optional().catch(undefined),
})

class OAuthError extends AccountError {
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
      "unavailable",
      status === 503 && retryAfter > 0 ? Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(retryAfter / 1000)) : undefined,
    )
  }
}

/** The OAuth error code when the issuer refused a request (a 4xx other than throttling), else undefined. */
export function issuerRefusal(error: unknown) {
  return error instanceof OAuthError && error.status >= 400 && error.status < 500 && error.status !== 429
    ? error.code
    : undefined
}

// Silent organization mints the issuer cannot grant without interaction: organization SSO, or an issuer that predates
// silent mints and refuses the scope or the organization parameter.
const consentRequired: readonly string[] = ["interaction_required", "invalid_scope", "invalid_request"]

function signInRefusal(flow: "device" | "browser", description?: string): AccountError {
  if (!description || description === "the user denied the device" || description === "the user denied the request")
    return new AccountError(`Kilo ${flow} sign-in was denied`, "denied")
  return new AccountError(`Kilo ${flow} sign-in was refused: ${description}`, "denied")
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
    proof(url: string, nonce?: string) {
      const claims = { htu: url, htm: "POST", iat: Math.floor(Date.now() / 1000), jti: randomUUID(), nonce }
      const input = header + "." + encode(claims)
      return (
        input +
        "." +
        sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")
      )
    },
  }
}

function tokenParams(fields: Record<string, string>, target: Target = profileTarget) {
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

function scopedRequestFailure(error: unknown): unknown {
  if (!(error instanceof OAuthError)) return error
  if (error.status === 429 || error.status >= 500) {
    const seconds = Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(error.retryAfter / 1000))
    return new AccountError(
      "Kilo token service could not complete the request",
      error.status === 429 ? "rate_limited" : "unavailable",
      seconds || (error.status === 429 ? 60 : undefined),
    )
  }
  return error
}

export type PersonalProfile = { email: string; name: string | null }
export type ValidatedProfile = { profile: PersonalProfile; expiresAt: number }
export type AccountClient = {
  acquire: (
    kind: "browser" | "device",
    key: string,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
    browserFallback?: boolean,
  ) => Promise<Grant>
  acquirePolicy: (
    org: string,
    grant: Grant,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
    receive: (policy: PolicyGrant, authorized: boolean) => Promise<void>,
    kind?: "browser" | "device" | "auto",
  ) => Promise<PolicyGrant>
  /**
   * Mints the organization policy credential from the account grant itself, with no browser. Returns undefined when
   * the issuer needs interaction (organization SSO) or predates silent organization mints.
   */
  silentPolicy: (org: string, grant: Grant, signal: AbortSignal) => Promise<PolicyGrant | undefined>
  policy: (grant: PolicyGrant, signal: AbortSignal) => Promise<{ access: string; expiresAt: number; origin: string }>
  status: (grant: Grant, signal: AbortSignal, options?: { checkLocalExpiry?: boolean }) => Promise<boolean>
  profile: (grant: Grant, signal: AbortSignal, check?: () => void) => Promise<ValidatedProfile>
  organizations: (grant: Grant, signal: AbortSignal, refresh?: boolean) => Promise<ClientContextResult>
  balance: (
    grant: Grant,
    signal: AbortSignal,
    check?: () => void,
    policy?: PolicyGrant,
  ) => Promise<{ balance: number; isDepleted: boolean; scope: "organization" | "personal" }>
  gateway: (
    grant: Grant,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void,
    dispatchSignal?: () => AbortSignal,
  ) => Promise<Response>
  autoRouting: (grant: Grant, url: string, init: RequestInit, signal: AbortSignal, check: () => void) => Promise<Response>
  exa: (
    grant: Grant,
    organization: string | undefined,
    body: string,
    signal: AbortSignal,
    check: () => void,
  ) => Promise<Response | undefined>
  sessionRead: (
    grant: Grant,
    policy: PolicyGrant | undefined,
    query: SessionReadRequest,
    signal: AbortSignal,
    check: () => void,
  ) => Promise<Response>
  hostedCredential: (
    grant: Grant,
    policy: PolicyGrant | undefined,
    scope: HostedCredentialScope,
    signal: AbortSignal,
  ) => Promise<string>
  liveConnectCredential: (grant: Grant, signal: AbortSignal) => Promise<{ token: string; expiresAt: number }>
  registerRelaySession: (
    grant: Grant,
    session: { sessionId: string; parentSessionId?: string },
    signal: AbortSignal,
    check: () => void,
  ) => Promise<void>
  ingestCredential: (grant: Grant, signal: AbortSignal) => Promise<string>
  eventTicket: (grant: Grant, base: string, signal: AbortSignal, check: () => void) => Promise<Response>
  acquireRoster: (
    key: string,
    accountId: string,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
  ) => Promise<Grant>
  liveRosterCredential: (grant: Grant, signal: AbortSignal) => Promise<{ token: string; expiresAt: number }>
  revoke: (refresh: string, signal: AbortSignal) => Promise<void>
  forget: (sid?: string) => void
}

export const utsFetchOptions = { verbose: false, tls: { rejectUnauthorized: true } } as const

export function managedFetch(url: URL, init: RequestInit) {
  return fetch(url, { ...init, ...utsFetchOptions } satisfies BunFetchRequestInit)
}

type Wait = (ms: number, signal: AbortSignal) => Promise<void>

export function client(
  env: Environment,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
  wait: Wait = (ms, signal) => sleep(ms, undefined, { signal }),
  authorization: BrowserAuthorization = loopback,
): AccountClient {
  const where = location(env)
  const grantScope = [
    GRANT_SCOPE,
    where.ingest ? `${RELAY_SCOPE} ${hostedScopes.join(" ")}` : "",
    AUTO_ROUTING_GRANT_SCOPE,
  ]
    .filter(Boolean)
    .join(" ")
  type Destination =
    | "profile"
    | "balance"
    | "org-balance"
    | "session-read"
    | "exa"
    | "gateway"
    | "ingest"
    | "policy"
    | "live"
    | "registration"
    | "auto-routing-read"
    | "auto-routing-write"
    | "auto-routing-decide"
    | "auto-routing-eval-plan"
    | "auto-routing-eval-case"
    | "auto-routing-eval-result"
  const targets: Record<Destination, Target> = {
    profile: profileTarget,
    balance: profileTarget,
    "org-balance": profileTarget,
    "session-read": sessionReadTarget,
    exa: exaTarget,
    gateway: gatewayTarget,
    ingest: ingestTarget,
    policy: policyTarget,
    live: liveTarget,
    registration: ingestTarget,
    "auto-routing-read": autoRoutingReadTarget,
    "auto-routing-write": autoRoutingWriteTarget,
    "auto-routing-decide": autoRoutingDecideTarget,
    "auto-routing-eval-plan": autoRoutingEvalPlanTarget,
    "auto-routing-eval-case": autoRoutingEvalCaseTarget,
    "auto-routing-eval-result": autoRoutingEvalResultTarget,
  }
  type ScopedToken = { access: string; expiresAt: number }
  type Mint = { state: "minting"; cancel: AbortController; result: Promise<ScopedToken>; waiters: number }
  type ScopedEntry = Mint | { state: "ready"; token: ScopedToken }
  type Binding = {
    grant: Grant
    entries: Map<string, ScopedEntry>
    scopes?: ReadonlySet<string>
    refused?: Map<string, OAuthError>
  }
  const scoped = new Map<string, Binding>()

  function bindingFor(grant: Grant): Binding {
    const current = scoped.get(grant.sid)
    if (
      current &&
      current.grant.refresh === grant.refresh &&
      current.grant.key === grant.key &&
      current.grant.sub === grant.sub
    )
      return current
    const binding = { grant, entries: new Map<string, ScopedEntry>() }
    scoped.set(grant.sid, binding)
    return binding
  }

  function forget(sid?: string) {
    if (sid !== undefined) {
      const binding = scoped.get(sid)
      if (binding) {
        for (const entry of binding.entries.values()) if (entry.state === "minting") entry.cancel.abort()
        binding.entries.clear()
      }
      scoped.delete(sid)
      return
    }
    for (const { entries } of scoped.values()) {
      for (const entry of entries.values()) if (entry.state === "minting") entry.cancel.abort()
      entries.clear()
    }
    scoped.clear()
  }
  // RFC 9449 §8: the issuer's latest DPoP-Nonce, carried in every proof until the issuer rotates it.
  let dpopNonce: string | undefined
  async function post(path: string, body: URLSearchParams, signal: AbortSignal, device?: ReturnType<typeof signer>) {
    const url = where.issuer + path
    body.set("client_id", CLIENT)
    let proofNonce = dpopNonce
    for (let attempt = 0; ; attempt++) {
      const response = await request(url, {
        method: "POST",
        body,
        redirect: "error",
        ...utsFetchOptions,
        signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
        headers: device ? { DPoP: device.proof(url, proofNonce) } : undefined,
      } satisfies BunFetchRequestInit)
      const nonce = device ? response.headers.get("DPoP-Nonce") : null
      if (nonce) dpopNonce = nonce
      if (response.ok) return response
      const parsed = ErrorResponse.safeParse(await json(response).catch(() => undefined))
      const code = parsed.success ? parsed.data.error : "request_failed"
      // A nonce challenge is answered once with a fresh proof; a second challenge surfaces as the error.
      if (nonce && attempt === 0 && response.status === 400 && code === "use_dpop_nonce") {
        // Another request can rotate the shared nonce while this challenge's body is being read.
        proofNonce = nonce
        continue
      }
      const retry = retryAfter(response.headers.get("Retry-After"))
      if (
        response.status === 429 &&
        ((path === "/device_authorization" && (code === "slow_down" || code === "rate_limited")) ||
          path === "/introspect" ||
          body.get("grant_type") === "refresh_token")
      ) {
        const seconds = Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(retry / 1000) || 60)
        throw new AccountError(
          "Kilo sign-in is rate-limited; retry in " + seconds + " seconds",
          "rate_limited",
          seconds,
        )
      }
      throw new OAuthError(response.status, code, retry, parsed.success ? parsed.data.error_description : undefined)
    }
  }

  async function tokens(
    params: URLSearchParams,
    device: ReturnType<typeof signer>,
    signal: AbortSignal,
    target: Target = profileTarget,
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
    target = profileTarget,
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
    return retryUnavailable(
      () => tokens(params, device, exchangeSignal, target),
      deadline,
      exchangeSignal,
      wait,
    ).catch((error: unknown) => {
      throw error instanceof OAuthError && error.status === 400 && error.code === "access_denied"
        ? signInRefusal("browser", error.description)
        : error
    })
  }

  async function deviceLogin(
    scope: string,
    org: string | undefined,
    device: ReturnType<typeof signer>,
    display: Display,
    signal: AbortSignal,
    target: Target = profileTarget,
  ): Promise<Issued> {
    const started = Date.now()
    const form = new URLSearchParams({ scope })
    if (org) form.set("org", org)
    const challenge = checked(Device, await json(await post("/device_authorization", form, signal)))
    const verify = where.issuer + "/device"
    if (
      challenge.verification_uri !== verify ||
      (challenge.verification_uri_complete !== undefined &&
        challenge.verification_uri_complete !== verify + "#user_code=" + challenge.user_code)
    ) {
      throw new AccountError("Unexpected Kilo device verification URL")
    }
    const deadline = started + challenge.expires_in * 1000
    display({
      kind: "device",
      url: verify,
      ...(challenge.verification_uri_complete === undefined ? {} : { completeUrl: challenge.verification_uri_complete }),
      code: challenge.user_code,
      expiresAt: deadline,
    })
    const params = tokenParams(
      { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: challenge.device_code },
      target,
    )
    const pollSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))])
    let interval = challenge.interval * 1000
    let delay = interval
    for (;;) {
      try {
        if (delay >= deadline - Date.now()) throw new AccountError("Kilo device code expired", "expired")
        await wait(delay, pollSignal)
        return await tokens(params, device, pollSignal, target)
      } catch (error) {
        signal.throwIfAborted()
        if (pollSignal.aborted) throw new AccountError("Kilo device code expired", "expired")
        if (error instanceof OAuthError) {
          if (error.status === 400 && error.code === "access_denied") {
            if (org !== undefined && error.description === "the account cannot authorize") {
              throw new AccountContextError({
                reason: "organization_access_blocked",
                message:
                  "Kilo could not authorize this account for the selected organization. Use the same Kilo account in your browser and complete organization SSO if required. If it still fails, ask an organization admin to verify your access.",
              })
            }
            throw signInRefusal("device", error.description)
          }
          if (error.status === 400 && error.code === "expired_token")
            throw new AccountError("Kilo device code expired", "expired")
          if ((error.status === 400 || error.status === 429) && error.code === "slow_down") interval += 5000
          else if (
            !(
              (error.status === 400 && error.code === "authorization_pending") ||
              (error.status === 503 && error.code === "temporarily_unavailable")
            )
          )
            throw error
          delay = Math.max(interval, error.retryAfter)
          if (error.code === "temporarily_unavailable" && delay >= deadline - Date.now()) throw error
        } else if (error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")) {
          delay *= 2
        } else throw error
      }
    }
  }

  async function acquirePolicy(
    org: string,
    grant: Grant,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
    receive: (policy: PolicyGrant, authorized: boolean) => Promise<void>,
    kind: "browser" | "device" | "auto" = "browser",
  ) {
    const device = signer(grant.key)
    // The organization grant also carries the profile scope, so its holder can read the organization balance.
    const ask = [POLICY_SCOPE, PROFILE_SCOPE, SESSION_READ_SCOPE, ...(where.ingest ? hostedWorkerScopes : [])].join(" ")
    // `auto` starts in the browser where this host can show one, and falls back to a device code when it cannot.
    const flow = kind === "auto" ? loginFlow(false, true) : kind
    let issued: Issued
    if (flow === "device") {
      issued = await deviceLogin(ask, org, device, display, signal, policyTarget)
    } else {
      const code = await authorization(where.issuer, ask, device.jkt, display, open, signal, org).catch(
        (error: unknown) => {
          if (kind === "auto" && error instanceof AccountError && error.reason === "browser_unavailable") return undefined
          throw error
        },
      )
      if (code) issued = await redeem(code, device, signal, policyTarget)
      else if (kind === "auto") issued = await deviceLogin(ask, org, device, display, signal, policyTarget)
      else throw new AccountError("Kilo callback listener unavailable")
    }
    const { answer, sub, sid, org: issuedOrg } = issued
    const policy = PolicyGrant.safeParse({ org, sub, sid, refresh: answer.refresh_token, key: grant.key })
    if (!policy.success) throw new AccountError("Unexpected Kilo organization grant")
    const authorized = sub === grant.sub && issuedOrg === org && answer.refresh_token_expires_in !== undefined
    await receive(policy.data, authorized)
    if (!authorized) {
      throw new AccountError(
        "Kilo did not authorize the selected organization for the signed-in account",
        sub !== grant.sub ? "account_mismatch" : "denied",
      )
    }
    return policy.data
  }

  async function acquire(
    kind: "browser" | "device",
    key: string,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
    browserFallback = false,
  ) {
    const device = signer(key)
    function complete({ answer, sub, sid, org }: Issued) {
      if (org !== undefined) throw new AccountError("Unexpected Kilo token binding")
      if (!answer.refresh_token_expires_in) throw new AccountError("Kilo did not issue a refresh grant")
      const grant = Grant.safeParse({ sub, sid, refresh: answer.refresh_token, key })
      if (!grant.success) throw new AccountError("Unexpected Kilo refresh grant binding")
      return grant.data
    }
    const code =
      kind === "browser"
        ? await authorization(where.issuer, grantScope, device.jkt, display, open, signal).catch((error: unknown) => {
            if (browserFallback && error instanceof AccountError && error.reason === "browser_unavailable")
              return undefined
            throw error
          })
        : undefined
    if (kind === "browser" && !code && !browserFallback) throw new AccountError("Kilo callback listener unavailable")
    if (code) return complete(await redeem(code, device, signal))
    return complete(await deviceLogin(grantScope, undefined, device, display, signal))
  }

  async function status(grant: Grant, signal: AbortSignal, options?: { checkLocalExpiry?: boolean }) {
    const binding = bindingFor(grant)
    const result = checked(
      Status,
      await json(await post("/introspect", new URLSearchParams({ token: grant.refresh }), signal, signer(grant.key)).catch((error: unknown) => {
        throw scopedRequestFailure(error)
      })),
    )
    if (!result.active) return false
    if (result.iss !== where.issuer || result.sid !== grant.sid || result.sub !== grant.sub)
      throw new AccountError("Unexpected Kilo grant binding")
    if (options?.checkLocalExpiry !== false && result.exp <= Date.now() / 1000) return false
    // Introspection names the entire refresh grant. A token response only names its one selected scope.
    binding.scopes = result.scope
    binding.refused?.clear()
    return true
  }

  async function revoke(refresh: string, signal: AbortSignal) {
    const params = new URLSearchParams({ token: refresh, token_type_hint: "refresh_token" })
    const deadline = Date.now() + HTTP_TIMEOUT
    const revokeSignal = AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)])
    const response = await retryUnavailable(() => post("/revoke", params, revokeSignal), deadline, revokeSignal, wait)
    if (response.status !== 200) throw new AccountError("Kilo did not acknowledge revocation")
  }

  async function mintScopedToken(
    grant: Grant,
    destination: Destination | "events" | "roster" | HostedCredentialScope,
    signal: AbortSignal,
    org?: string,
    sent = false,
  ): Promise<ScopedToken> {
    const bound = destination === "policy" ? PolicyGrant.parse(grant).org : org
    const target =
      destination in targets
        ? targets[destination as Destination]
        : destination === "events"
          ? eventTarget
          : destination === "roster"
            ? rosterTarget
            : {
                scope: destination,
                audience:
                  destination === HostedScopes.repositories || destination === SESSION_READ_SCOPE
                    ? PROFILE_AUDIENCE
                    : CLOUD_AGENT_AUDIENCE,
              }
    const binding = bindingFor(grant)
    // Share refusals across consumers of one scope, never across organizations. Policy is a silent
    // organization mint that UTS authorizes from the primary grant, not a held personal scope.
    const key = bound === undefined ? target.scope : target.scope + ":" + bound
    const refused = binding.refused?.get(key)
    if (refused || (destination !== "policy" && binding.scopes && !binding.scopes.has(target.scope))) {
      throw scopeFailure(refused)
    }

    function scopeFailure(error?: OAuthError) {
      if (destination === "gateway") return new GatewayReauthorizationRequired()
      if (destination === "ingest") return new SessionIngestReauthorizationRequired()
      if (destination === "events") return new EventsReauthorizationRequired()
      if (destination.startsWith("auto-routing")) return new AutoRoutingReauthorizationRequired()
      if (destination === "session-read")
        return new AccountError(
          bound !== undefined && !sent
            ? "Authorize the selected organization again to read cloud sessions."
            : "Reconnect your Kilo account to read cloud sessions.",
          "reconnect_required",
        )
      if (hostedScopes.some((scope) => scope === destination) || destination === SESSION_READ_SCOPE)
        return new AccountError(
          bound === undefined
            ? "Sign out of Kilo and sign in again to authorize hosted sessions"
            : "Authorize the selected organization again to use hosted sessions",
          "reconnect_required",
        )
      if (destination === "live" || destination === "roster" || destination === "registration")
        return new AccountError("Kilo refused the relay credential exchange", "reconnect_required")
      return error ?? new AccountError("Kilo has not authorized this operation", "reconnect_required")
    }

    // The account grant names the organization it mints for; an organization grant repeats its own binding.
    const params = tokenParams(
      {
        grant_type: "refresh_token",
        refresh_token: grant.refresh,
        ...(bound === undefined || (destination !== "policy" && !sent) ? {} : { org: bound }),
      },
      target,
    )
    const {
      answer,
      sub,
      sid,
      org: issuedOrg,
      expiresAt,
    } = await tokens(params, signer(grant.key), signal, target).catch((error: unknown) => {
      if (error instanceof OAuthError && issuerRefusal(error) === "invalid_scope") {
        // Dedicated grants and freshly enrolled accounts can mint before any introspection.
        // Remember only definitive refusals, even for one-use credentials whose tokens cannot be cached.
        if (!signal.aborted) (binding.refused ??= new Map()).set(key, error)
        throw scopeFailure(error)
      }
      if (
        error instanceof OAuthError &&
        (hostedScopes.some((scope) => scope === destination) || destination === SESSION_READ_SCOPE)
      ) {
        if (error.code === "invalid_grant" && bound !== undefined && !sent) throw scopeFailure()
        if (error.code === "interaction_required") {
          throw new AccountError(
            "Authorize the selected organization to use hosted sessions",
            "organization_access_blocked",
          )
        }
        if (error.status === 403 || error.code === "invalid_target" || error.code === "access_denied") {
          throw new AccountError("Kilo refused hosted session access", "denied")
        }
      }
      if (destination.startsWith("auto-routing") && error instanceof OAuthError) {
        if (error.status === 403 || error.code === "invalid_target")
          throw new AccountError("Kilo refused auto-routing access for this account", "denied")
      }
      if (destination === "session-read" && error instanceof OAuthError) {
        if (error.code === "invalid_grant" && bound !== undefined && !sent) throw scopeFailure()
        if (error.code === "interaction_required")
          throw new AccountError("Authorize the selected organization to read cloud sessions.", "organization_access_blocked")
        if (error.status === 403 || error.code === "invalid_target" || error.code === "access_denied")
          throw new AccountError("Kilo refused cloud session access", "denied")
      }
      if (!(destination === "org-balance" && !sent) && error instanceof OAuthError && error.code === "invalid_grant")
        throw new AccountError("Kilo sign-in is inactive; run account logout before signing in again", "inactive")
      if (
        (destination === "live" || destination === "roster" || destination === "registration") &&
        error instanceof OAuthError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 429
      )
        throw new AccountError("Kilo refused the relay credential exchange", "reconnect_required")
      throw scopedRequestFailure(error)
    })
    if (
      answer.refresh_token !== undefined ||
      answer.refresh_token_expires_in !== undefined ||
      sub !== grant.sub ||
      sid !== grant.sid
    ) {
      if (destination === "org-balance") throw new OrgBalanceMismatch()
      throw new AccountError("Unexpected Kilo grant binding")
    }
    if (issuedOrg !== bound) {
      if (hostedScopes.some((scope) => scope === destination) || destination === SESSION_READ_SCOPE) {
        throw new AccountError("Kilo issued a hosted credential for a different organization", "account_mismatch")
      }
      if (destination === "org-balance") throw new OrgBalanceMismatch()
      throw new AccountError("Unexpected Kilo grant binding")
    }
    signal.throwIfAborted()
    return { access: answer.access_token, expiresAt }
  }

  async function scopedToken(grant: Grant, destination: Destination, signal: AbortSignal, org?: string, sent = false) {
    signal.throwIfAborted()
    const { entries, scopes } = bindingFor(grant)
    const slot =
      destination === "policy"
        ? "policy:" + PolicyGrant.parse(grant).org
        : org !== undefined
          ? destination + ":" + org
          : destination
    const previous = entries.get(slot)
    if (
      previous?.state === "ready" &&
      previous.token.expiresAt > Date.now() + 1_000 &&
      (destination === "policy" || !scopes || scopes.has(targets[destination].scope))
    )
      return previous.token
    let mint: Mint
    if (previous?.state === "minting") mint = previous
    else {
      const cancel = new AbortController()
      const result = mintScopedToken(grant, destination, cancel.signal, org, sent)
      mint = { state: "minting", cancel, result, waiters: 0 }
      entries.set(slot, mint)
      const owner = entries
      void result.then(
        (token) => {
          if (owner.get(slot) === mint) owner.set(slot, { state: "ready", token })
        },
        () => {
          if (owner.get(slot) === mint) owner.delete(slot)
        },
      )
    }
    mint.waiters++
    try {
      return await waitForAccount(mint.result, signal)
    } finally {
      if (--mint.waiters === 0 && entries.get(slot) === mint) {
        entries.delete(slot)
        mint.cancel.abort()
      }
    }
  }

  async function personalReceiver(
    grant: Grant,
    destination: "profile" | "balance",
    signal: AbortSignal,
    check?: () => void,
  ) {
    check?.()
    const token = await scopedToken(grant, destination, signal)
    signal.throwIfAborted()
    check?.()
    const response = await request(destination === "profile" ? where.profile : where.profile + "/balance", {
      headers: { Authorization: "Bearer " + token.access },
      redirect: "error",
      ...utsFetchOptions,
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
    } satisfies BunFetchRequestInit)
    if (!response.ok) {
      const entries = scoped.get(grant.sid)?.entries
      const current = entries?.get(destination)
      if (current?.state === "ready" && current.token === token) entries?.delete(destination)
      const challenge = response.headers.get("WWW-Authenticate")
      if (
        response.status === 404 ||
        (response.status === 401 && challenge === 'Bearer error="invalid_token"') ||
        (response.status === 403 && challenge?.startsWith('Bearer error="insufficient_scope"'))
      ) {
        throw new AccountError("Kilo personal receiver does not accept this account mode", "not_available_in_this_mode")
      }
      if (response.status === 401) {
        if (!(await status(grant, signal)))
          throw new AccountError("Kilo sign-in is inactive; run account logout before signing in again", "inactive")
        throw new AccountError("Kilo personal receiver does not accept this account mode", "not_available_in_this_mode")
      }
      throw new AccountError("Kilo personal receiver request failed")
    }
    return { value: await json(response), expiresAt: token.expiresAt }
  }

  async function profile(grant: Grant, signal: AbortSignal, check?: () => void) {
    const { value, expiresAt } = await personalReceiver(grant, "profile", signal, check)
    const { id, email, name } = checked(Profile, value).user
    if (id !== grant.sub) throw new AccountError("Unexpected Kilo profile identity")
    return { profile: { email, name }, expiresAt }
  }

  async function organizations(grant: Grant, signal: AbortSignal, refresh?: boolean) {
    const { access, expiresAt } = await scopedToken(grant, "profile", signal)
    const result = await waitForAccount(
      resolveClientContext({
        origin: new URL(where.profile).origin,
        token: access,
        refresh,
        fetch: (url, init) => request(url.href, { ...init, ...utsFetchOptions } satisfies BunFetchRequestInit),
      }),
      signal,
    )
    if (result.state.status === "available" && result.account !== grant.sub)
      throw new AccountError("Unexpected Kilo profile identity", "account_mismatch")
    return { ...result, expiresAt: Math.min(result.expiresAt, expiresAt) }
  }

  async function organizationBalance(grant: Grant, policy: PolicyGrant, signal: AbortSignal, check?: () => void) {
    // A silent policy shares the account refresh and mints per organization; a dedicated policy grant is already
    // bound to its organization, so its own refresh mints the same scope with no organization parameter.
    const shared = policy.refresh === grant.refresh
    const source = shared ? grant : policy
    check?.()
    const token = await scopedToken(source, "org-balance", signal, policy.org, shared).catch((error: unknown) => {
      if (
        error instanceof OrgBalanceMismatch ||
        (error instanceof OAuthError &&
          (error.status === 401 ||
            error.status === 403 ||
            error.code === "invalid_scope" ||
            error.code === "interaction_required" ||
            error.code === "access_denied" ||
            error.code === "invalid_request" ||
            error.code === "invalid_target" ||
            (!shared && error.code === "invalid_grant"))) ||
        (error instanceof AccountError && error.message.startsWith("Unexpected Kilo"))
      )
        return undefined
      throw error
    })
    if (!token) return undefined
    signal.throwIfAborted()
    check?.()
    const response = await request(where.profile + "/balance?organizationId=" + encodeURIComponent(policy.org), {
      headers: { Authorization: "Bearer " + token.access },
      redirect: "error",
      ...utsFetchOptions,
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
    } satisfies BunFetchRequestInit)
    if (!response.ok) {
      const entries = scoped.get(source.sid)?.entries
      const slot = "org-balance:" + policy.org
      const current = entries?.get(slot)
      if (current?.state === "ready" && current.token === token) entries?.delete(slot)
      await response.body?.cancel().catch(() => undefined)
    }
    if (response.status === 401 || response.status === 403) return undefined
    if (!response.ok) throw new AccountError("Kilo organization balance request failed")
    return checked(Balance, await json(response))
  }

  async function balance(grant: Grant, signal: AbortSignal, check?: () => void, policy?: PolicyGrant) {
    if (policy) {
      const org = await organizationBalance(grant, policy, signal, check)
      if (org) return { ...org, scope: "organization" as const }
    }
    const personal = checked(Balance, (await personalReceiver(grant, "balance", signal, check)).value)
    return { ...personal, scope: "personal" as const }
  }

  async function eventTicket(grant: Grant, base: string, signal: AbortSignal, check: () => void) {
    if (base !== managedEventServiceBase(env)) throw new AccountError("Unexpected Event Service destination")
    signal.throwIfAborted()
    check()
    const { access } = await mintScopedToken(grant, "events", signal)
    signal.throwIfAborted()
    check()
    const response = await request(base + "/connect-ticket", {
      method: "POST",
      headers: { Authorization: `Bearer ${access}` },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
      ...utsFetchOptions,
    } satisfies BunFetchRequestInit)
    try {
      check()
    } catch (error) {
      void response.body?.cancel().catch(() => {})
      throw error
    }
    return response
  }

  async function gateway(
    grant: Grant,
    input: string,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void,
    dispatchSignal?: () => AbortSignal,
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
    const token = await scopedToken(grant, "gateway", signal).catch((error: unknown) => {
      if (
        url.pathname === "/api/v1/embeddings" &&
        error instanceof OAuthError &&
        (error.status === 400 || error.status === 401 || error.status === 403)
      ) {
        throw new AccountError("Kilo refused to authorize codebase indexing", "not_available_in_this_mode")
      }
      throw error
    })
    signal.throwIfAborted()
    check()
    const headers = new Headers(init.headers)
    headers.delete("x-api-key")
    headers.delete("proxy-authorization")
    headers.delete("cookie")
    headers.set("Authorization", `Bearer ${token.access}`)
    const response = await request(url.href, {
      ...init,
      headers,
      redirect: "error",
      signal: dispatchSignal?.() ?? signal,
      ...utsFetchOptions,
    } satisfies BunFetchRequestInit)
    try {
      check()
    } catch (error) {
      void response.body?.cancel().catch(() => {})
      throw error
    }
    if (response.status === 401 || response.status === 403) {
      const entries = scoped.get(grant.sid)?.entries
      const current = entries?.get("gateway")
      if (current?.state === "ready" && current.token === token) entries?.delete("gateway")
    }
    return response
  }

  function onlyQuery(url: URL, keys: readonly string[]) {
    return (
      [...url.searchParams.keys()].every((key) => keys.includes(key)) &&
      keys.every((key) => url.searchParams.getAll(key).length <= 1)
    )
  }

  function autoRoutingDestination(url: URL, method: string): Destination | undefined {
    if (url.username || url.password || url.hash) return undefined
    if (url.origin === managedApiBase(env)) {
      if (url.pathname === "/api/auto-routing/custom-routers" && !url.search)
        return method === "GET"
          ? "auto-routing-read"
          : method === "POST" || method === "DELETE"
            ? "auto-routing-write"
            : undefined
      if (
        url.pathname === "/api/auto-routing/platform-measurements" &&
        method === "GET" &&
        onlyQuery(url, ["router"])
      )
        return "auto-routing-read"
      if (
        /^\/api\/auto-routing\/custom-routers\/[^/]+\/[^/]+\/client-entries$/.test(url.pathname) &&
        (method === "POST" || (method === "DELETE" && onlyQuery(url, ["provider", "model"])))
      )
        return method === "POST" && url.search ? undefined : "auto-routing-write"
      return undefined
    }
    if (!managedAutoRoutingBase(env) || url.origin !== managedAutoRoutingBase(env) || method !== "POST" || url.search)
      return undefined
    switch (url.pathname) {
      case "/v1/decide":
        return "auto-routing-decide"
      case "/v1/eval/plan":
        return "auto-routing-eval-plan"
      case "/v1/eval/case":
        return "auto-routing-eval-case"
      case "/v1/eval/result":
        return "auto-routing-eval-result"
      default:
        return undefined
    }
  }

  function apiResponse(grant: Grant, slot: string, token: ScopedToken, response: Response, check: () => void) {
    if (response.status === 401 || response.status === 403) {
      const entries = scoped.get(grant.sid)?.entries
      const current = entries?.get(slot)
      if (current?.state === "ready" && current.token === token) entries?.delete(slot)
    }
    try {
      check()
    } catch (error) {
      void response.body?.cancel().catch(() => {})
      throw error
    }
    return response
  }

  async function exa(
    grant: Grant,
    organization: string | undefined,
    body: string,
    signal: AbortSignal,
    check: () => void,
  ) {
    // Never probe the token endpoint for an optional capability on an old or unknown grant.
    if (!bindingFor(grant).scopes?.has(EXA_SCOPE)) return
    const token = await scopedToken(grant, "exa", signal).catch((error: unknown) => {
      if (issuerRefusal(error) !== "invalid_scope") throw error
      return undefined
    })
    if (!token) return
    signal.throwIfAborted()
    check()
    const headers = new Headers({
      Authorization: `Bearer ${token.access}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    })
    if (organization) headers.set(HEADER_ORGANIZATIONID, organization)
    const response = await request(new URL(where.api).origin + "/api/exa/search", {
      method: "POST",
      body,
      headers,
      redirect: "error",
      signal,
      ...utsFetchOptions,
    } satisfies BunFetchRequestInit)
    return apiResponse(grant, "exa", token, response, check)
  }

  async function sessionRead(
    grant: Grant,
    policy: PolicyGrant | undefined,
    query: SessionReadRequest,
    signal: AbortSignal,
    check: () => void,
  ) {
    const shared = policy?.refresh === grant.refresh
    const source = shared ? grant : policy ?? grant
    const token = await scopedToken(source, "session-read", signal, policy?.org, shared)
    signal.throwIfAborted()
    check()
    const url = new URL(`/api/trpc/${query.procedure}`, new URL(where.api).origin)
    url.searchParams.set("input", JSON.stringify(query.input))
    const response = await request(url.href, {
      headers: { Authorization: `Bearer ${token.access}` },
      redirect: "error",
      signal,
      ...utsFetchOptions,
    } satisfies BunFetchRequestInit)
    return apiResponse(source, policy ? "session-read:" + policy.org : "session-read", token, response, check)
  }

  async function autoRouting(
    grant: Grant,
    input: string,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void,
  ) {
    const url = new URL(input)
    const destination = autoRoutingDestination(url, (init.method ?? "GET").toUpperCase())
    if (!destination) {
      if (!managedAutoRoutingBase(env))
        throw new AccountError("Auto routing is unavailable in staging", "not_available_in_this_mode")
      throw new AccountError("Kilo auto routing request has an unexpected destination")
    }
    const token = await scopedToken(grant, destination, signal)
    signal.throwIfAborted()
    check()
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
      ...utsFetchOptions,
    } satisfies BunFetchRequestInit)
    try {
      check()
    } catch (error) {
      void response.body?.cancel().catch(() => {})
      throw error
    }
    return response
  }
  async function liveConnectCredential(grant: Grant, signal: AbortSignal) {
    if (!where.ingest) throw new AccountError("Remote access is unavailable in staging", "not_available_in_this_mode")
    const token = await mintScopedToken(grant, "live", signal)
    return { token: token.access, expiresAt: token.expiresAt }
  }

  async function registerRelaySession(grant: Grant, session: { sessionId: string; parentSessionId?: string }, signal: AbortSignal, check: () => void) {
    if (!where.ingest) throw new AccountError("Remote access is unavailable in staging", "not_available_in_this_mode")
    const token = await scopedToken(grant, "registration", signal)
    signal.throwIfAborted()
    check()
    const response = await request(where.ingest + "/api/session", {
      method: "POST",
      headers: { Authorization: "Bearer " + token.access, "Content-Type": "application/json" },
      body: JSON.stringify(session),
      redirect: "error",
      signal,
      ...utsFetchOptions,
    } satisfies BunFetchRequestInit)
    void response.body?.cancel().catch(() => {})
    check()
    if (!response.ok) throw new AccountError("Could not register the session with the relay (HTTP " + response.status + ")")
  }

  async function ingestCredential(grant: Grant, signal: AbortSignal) {
    if (!where.ingest) throw new AccountError("Session sync is unavailable in staging", "not_available_in_this_mode")
    return (await scopedToken(grant, "ingest", signal)).access
  }

  /**
   * A separate personal grant for the selected-tenant roster socket: it holds only the roster
   * registration and session registration scopes, never `live.connect`.
   */
  async function acquireRoster(
    key: string,
    accountId: string,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
  ) {
    if (!where.ingest) throw new AccountError("Remote access is unavailable in staging", "not_available_in_this_mode")
    const device = signer(key)
    const code = await authorization(where.issuer, ROSTER_GRANT_SCOPE, device.jkt, display, open, signal)
    if (!code) throw new AccountError("Kilo callback listener unavailable")
    const { answer, sub, sid, org } = await redeem(code, device, signal, rosterTarget)
    if (sub !== accountId || org !== undefined || !answer.refresh_token_expires_in)
      throw new AccountError("Unexpected Kilo roster account")
    const grant = Grant.safeParse({ sub, sid, refresh: answer.refresh_token, key })
    if (!grant.success) throw new AccountError("Unexpected Kilo roster grant binding")
    return grant.data
  }

  /** Mint for exactly one roster socket attempt; never cached. */
  async function liveRosterCredential(grant: Grant, signal: AbortSignal) {
    if (!where.ingest) throw new AccountError("Remote access is unavailable in staging", "not_available_in_this_mode")
    const token = await mintScopedToken(grant, "roster", signal)
    return { token: token.access, expiresAt: token.expiresAt }
  }

  async function silentPolicy(org: string, grant: Grant, signal: AbortSignal) {
    // A silent policy rides the account grant: same session and refresh, bound to the organization per mint.
    const policy = PolicyGrant.parse({ ...grant, org })
    try {
      await scopedToken(policy, "policy", signal)
      return policy
    } catch (error) {
      const code = issuerRefusal(error)
      if (code === "access_denied") throw new AccountError("Kilo denied access to the selected organization", "denied")
      if (code !== undefined && consentRequired.includes(code)) return undefined
      throw error
    }
  }

  return {
    acquire,
    acquirePolicy,
    silentPolicy,
    status,
    revoke,
    profile,
    organizations,
    balance,
    gateway,
    autoRouting,
    exa,
    sessionRead,
    eventTicket,
    ingestCredential,
    hostedCredential: async (grant, policy, scope, signal) => {
      const shared = policy?.refresh === grant.refresh
      const source = shared ? grant : (policy ?? grant)
      return (await mintScopedToken(source, scope, signal, policy?.org.toLowerCase(), shared)).access
    },
    liveConnectCredential,
    registerRelaySession,
    acquireRoster,
    liveRosterCredential,
    forget,
    async policy(grant, signal) {
      return { ...(await scopedToken(grant, "policy", signal)), origin: new URL(where.profile).origin }
    },
  }
}

export type Display = (
  challenge:
    | { kind: "browser"; url: string }
    | { kind: "device"; url: string; completeUrl?: string; code: string; expiresAt: number },
) => void

type Callback =
  | { kind: "code"; code: string; receivedAt: number }
  | { kind: "error"; error: string; blocked: boolean; description?: string }
type AuthorizationCode = { code: string; receivedAt: number; redirect: string; verifier: string }
type BrowserAuthorization = (
  issuer: string,
  scope: string,
  jkt: string,
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  org?: string,
) => Promise<AuthorizationCode | undefined>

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
      const description = one("error_description")
      const blocked = org !== undefined && error === "access_denied" && description === "the account cannot authorize"
      response.end(
        blocked
          ? "This account could not authorize the organization change. Return to Kilo for details."
          : "Kilo authorization did not complete. Return to Kilo for details.",
      )
      callback.resolve({ kind: "error", error, blocked, description: OAuthDescription.safeParse(description).data })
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
    const ready = Promise.withResolvers<Callback>()
    const abort = () =>
      ready.reject(signal.aborted ? signal.reason : new AccountError("Kilo browser sign-in expired", "expired"))
    if (deadline.aborted) abort()
    else {
      deadline.addEventListener("abort", abort, { once: true })
      void callback.promise.then(ready.resolve)
      void open(url).catch(() =>
        ready.reject(
          new AccountError(
            "Could not open the browser; run account " +
              (org === undefined ? "login --device" : "select-organization " + org + " --device") +
              " instead",
            "browser_unavailable",
          ),
        ),
      )
    }
    const result = await ready.promise.finally(() => deadline.removeEventListener("abort", abort))
    if (result.kind === "error") {
      if (result.blocked) {
        throw new AccountContextError({
          reason: "organization_access_blocked",
          message:
            "Kilo could not authorize this account for the selected organization. Use the same Kilo account in your browser and complete organization SSO if required. If it still fails, ask an organization admin to verify your access.",
        })
      }
      if (result.error === "temporarily_unavailable")
        throw new AccountError("Kilo browser sign-in is temporarily unavailable; start again later")
      if (result.error === "access_denied") throw signInRefusal("browser", result.description)
      throw new AccountError("Kilo browser sign-in was refused")
    }
    return { code: result.code, receivedAt: result.receivedAt, redirect, verifier }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
