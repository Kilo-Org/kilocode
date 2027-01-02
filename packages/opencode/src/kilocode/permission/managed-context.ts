import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { InstanceRef } from "@/effect/instance-ref"
import { accountLocation, localAccount, localAccountVersion } from "@/kilocode/account/local"
import { serveAccount } from "@/kilocode/account/serve"
import type { AccountRecord } from "@/kilocode/account/store"
import { AccountError, managedFetch, type AccountClient } from "@/kilocode/account/uts"
import { resolveKiloApiOrigin } from "@/kilocode/cloud/origin"
import { capture } from "@/kilocode/instance"
import { loopbackGateway, resolveScope, signed, token } from "@/kilocode/provider/catalog"
import {
  DEFAULT_KILO_AI_GATEWAY_URL,
  HEADER_ORGANIZATIONID,
  getKiloUrlFromToken,
  invalidateClientContext,
  resolveClientContext,
  type ClientContextResult,
  type ClientContextState,
} from "@kilocode/kilo-gateway"
import { createPolicyClient, unrestricted, type MemberPolicy } from "@kilocode/kilo-gateway/permission-policy"
import { Global } from "@opencode-ai/core/global"
import { Context, Effect } from "effect"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { AccountContextError, type AccountReason, type WorkDenied } from "./account-context-wire"
import { resolveKey } from "@/kilocode/provider/static-key"

type Reason = "unavailable" | "unauthorized" | "invalid" | "update-required"
type Unavailable = { status: "unavailable"; organization: string; reason: Reason; denial?: WorkDenied; local?: true }
type Attribution = { origin: string; account: string; current: () => boolean; expiresAt?: number }
const attributions = new WeakMap<PolicyState, Attribution>()

export const attribution = (state: PolicyState) => attributions.get(state)

function attributed<T extends PolicyState>(state: T, data: Attribution) {
  attributions.set(state, data)
  return state
}

type Personal = {
  status: "personal"
  binding?: WorkBinding
  matchesBearer?: (value: string) => boolean
  scope?: string
}
export type WorkBinding = { origin: string; account: string; organization: string | null; locked: boolean }
export type WorkPin = Omit<WorkBinding, "locked">
export type SessionBinding = WorkBinding | { readonly anonymous: false }
export type SessionPin = WorkPin | { readonly anonymous: false }
export const Current = Context.Reference<SessionPin | null | undefined>("@kilo/CurrentWorkBinding", {
  defaultValue: () => undefined,
})
type Snapshot = {
  organization: string
  scope: string
  stamp: string
  unrestricted: boolean
  expiresAt: number
  matchesBearer: (value: string) => boolean
  binding?: WorkBinding
  locked: boolean
  managedVersion?: string
}
export type PolicyState =
  | Personal
  | Unavailable
  | (Snapshot & { status: "disabled"; policy?: Extract<MemberPolicy, { managed: false }> })
  | (Snapshot & { status: "active"; policy: Extract<MemberPolicy, { managed: true }> })

type LegacySelection = {
  status: "selected"
  organization?: string
  origin: string
  bearer: string
  incumbent?: string
  scope?: string
  mismatch: boolean
  key: string
}
type Selection =
  | Personal
  | Unavailable
  | LegacySelection
  | {
      status: "managed"
      organization: string
      origin: string
      bearer: string
      key: string
      account: string
      version: string
      expiresAt: number
    }

const uuid = z.guid()
const normalize = (value: unknown) => uuid.safeParse(value).data?.toLowerCase()
const os =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"
const gateway = new URL(DEFAULT_KILO_AI_GATEWAY_URL).origin
const root = path.join(Global.Path.data, "managed-permissions-v1")
const hash = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex")
const unavailable = (organization: string, reason: Reason): Unavailable => ({
  status: "unavailable",
  organization,
  reason,
})

function invalid(state: Unavailable): WorkDenied {
  if (state.reason === "unauthorized") {
    return { reason: "credential_rejected", message: "This operation requires a supported Kilo account credential." }
  }
  if (state.reason === "unavailable") {
    return {
      reason: "context_unavailable",
      message: "Kilo account context is unavailable. Retry before starting work.",
    }
  }
  return deny("credential_scope_mismatch")
}

const messages = {
  execution_unavailable:
    "Delegated Kilo sign-in cannot verify organization restrictions for execution. Use an account-level sign-in for Kilo work.",
  organization_locked:
    "This account can only be used in the organization that restricts it. Select that organization to continue.",
  locked_organization_access_blocked:
    "Access to the organization that restricts this account is blocked. Contact its administrator to restore access or remove the restriction.",
  personal_account_disabled: "This Kilo account does not have Personal access. Select an authorized organization.",
  organization_unknown:
    "Kilo Cloud did not confirm access and policy enrollment for the selected organization. Refresh account context and try again.",
  credential_scope_mismatch:
    "The active Kilo credential or configuration does not permit this organization selection. Check the account and organization overrides.",
  context_changed: "Kilo account context changed while it was being checked. Retry the operation.",
  policy_unavailable: "The organization permission policy is unavailable. Retry before starting work.",
  policy_unauthorized:
    "This Kilo credential cannot read the organization's permission policy. Use a supported account sign-in.",
  policy_invalid: "The organization permission policy could not be validated. Work is blocked.",
  policy_update_required: "Update Kilo to use this organization's permission policy.",
} satisfies Partial<Record<AccountReason, string>>

function deny(reason: keyof typeof messages, context?: ClientContextState): WorkDenied {
  return { reason, message: messages[reason], ...(context ? { context } : {}) }
}

function refusal(organization: string | undefined, denial: WorkDenied, reason: Reason = "unavailable"): Unavailable {
  return { ...unavailable(organization ?? "unknown", reason), denial }
}

async function read(key: string, max: number): Promise<unknown> {
  const file = await fs.open(path.join(root, `${key}.json`), "r")
  try {
    if ((await file.stat()).size > max) return undefined
    return JSON.parse(await file.readFile("utf8"))
  } finally {
    await file.close()
  }
}

async function write(key: string, value: unknown) {
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  const temp = path.join(root, `.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" })
    await fs.rename(temp, path.join(root, `${key}.json`))
  } finally {
    await fs.rm(temp, { force: true })
  }
}

const client = createPolicyClient({
  fetch: managedFetch,
  now: () => Date.now(),
  storage: { read: (key) => read(key, 300 * 1024), write },
})
const exportPolicy = createPolicyClient({ fetch: managedFetch, now: () => Date.now(), maxAge: 0 })

function scoped(url?: URL | null) {
  const match = url?.pathname.match(/\/api\/(?:(?:gateway\/)?v1\/)?organizations(?:\/([^/]+))?(?:\/|$)/)
  return match ? (match.at(1) ?? "") : undefined
}

function header(headers: unknown) {
  if (!headers || typeof headers !== "object") return []
  return Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === HEADER_ORGANIZATIONID.toLowerCase())
    .map(([, value]): unknown => value)
}

type PolicyRead =
  | { record: AccountRecord | undefined; oauth: AccountClient; windowDefault?: { org: string | null } }
  | undefined
type PersonalCache = { key: string; sub: string; expiresAt: number }
const policyReads = new Map<string, Promise<PolicyRead>>()
// Bounded non-secret personal-account classification cache (monotonic clock) to avoid hot-path SQLite lock/keyring reads.
const PERSONAL_CACHE_MS = 30_000
let cachedPersonal: PersonalCache | undefined

function policyReadKey(version: string) {
  const { dir, env } = accountLocation()
  return JSON.stringify([dir, env, version, serveAccount.windowScope()])
}

function readManagedPolicy(version: string) {
  const key = policyReadKey(version)
  const pending = policyReads.get(key)
  if (pending) return pending
  const flight = localAccount(async (store, oauth) => {
    if (store.version() !== version) return undefined
    const record = await store.read(AbortSignal.timeout(10_000))
    const windowDefault =
      serveAccount.windowScoped() && record?.phase === "active"
        ? store.windowOrganization(record.grant.sub)
        : undefined
    return { record, oauth, windowDefault }
  }).finally(() => policyReads.delete(key))
  policyReads.set(key, flight)
  return flight
}

async function managedSelection(override?: string): Promise<Selection> {
  // A run authenticated by KILO_API_KEY does not use the managed login or its organization policy.
  const key = resolveKey().kind
  if (key === "key" || key === "proxy") return { status: "personal" }
  const window = serveAccount.windowOrganization()
  let org = override ?? window ?? undefined
  // A failed optional account lookup must not block local work, but an unverified selection — or any unreadable
  // store/version check in a window-scoped process that may hold a SQLite window default — must fail closed.
  const unresolved = (reason: Reason, denial?: WorkDenied): Unavailable => ({
    ...unavailable(org ?? "unknown", reason),
    ...(denial && { denial }),
    ...(org === undefined && window === undefined && !serveAccount.windowScoped() && { local: true }),
  })
  try {
    const noSelection = () => (org !== undefined ? unresolved("unauthorized") : ({ status: "personal" } as const))
    const version = localAccountVersion()
    if (!version) {
      cachedPersonal = undefined
      return noSelection()
    }
    const key = policyReadKey(version)
    if (!override && cachedPersonal?.key === key && performance.now() < cachedPersonal.expiresAt) {
      const windowKey = serveAccount.windowScope()
      return attributed(
        { status: "personal" },
        {
          origin: accountLocation().env,
          account: cachedPersonal.sub,
          current: () => localAccountVersion() === version && serveAccount.windowScope() === windowKey,
        },
      )
    }
    const snapshot = await readManagedPolicy(version)
    if (!snapshot) return unresolved("unavailable")
    const { record, oauth, windowDefault } = snapshot
    if (window === undefined && (record?.phase === "active" || record?.phase === "revoking")) {
      org ??= record.policy?.org ?? (record.phase === "active" ? (windowDefault?.org ?? undefined) : undefined)
    }
    if (localAccountVersion() !== version) return unresolved("unavailable")
    if (record?.phase === "revoking" && record.policy) return unavailable(record.policy.org, "unauthorized")
    // A window-scoped serve process runs its own organization; the stored selection governs every other process. An
    // unresolved window organization throws, so the selection fails closed instead of using the stored one.
    const own = record?.phase === "active" ? await serveAccount.windowSelection(record.grant) : undefined
    const windowKey = serveAccount.windowScope()
    const policy = own ? own.policy : record?.phase === "active" ? record.policy : undefined
    if (record?.phase === "active" && !policy && record.organizationRequired) {
      cachedPersonal = undefined
      return refusal(override ?? org, deny(record.organizationRequired), "unauthorized")
    }
    if (!override && record?.phase === "active" && !policy) {
      if (policyReadKey(version) === key) {
        cachedPersonal = { key, sub: record.grant.sub, expiresAt: performance.now() + PERSONAL_CACHE_MS }
      }
      return attributed(
        { status: "personal" },
        {
          origin: accountLocation().env,
          account: record.grant.sub,
          current: () => localAccountVersion() === version && serveAccount.windowScope() === windowKey,
        },
      )
    }
    cachedPersonal = undefined
    if (record?.phase !== "active" || !policy) return noSelection()
    org = override ?? policy.org
    if (policy.org !== org || policy.sub !== record.grant.sub) {
      return refusal(org, deny("credential_scope_mismatch"), "invalid")
    }
    const { access: bearer, origin, expiresAt } = await oauth.policy(policy, AbortSignal.timeout(10_000))
    if (localAccountVersion() !== version || serveAccount.windowScope() !== windowKey || Date.now() >= expiresAt)
      return unavailable(org, "unavailable")
    return {
      status: "managed",
      organization: org,
      origin,
      bearer,
      key: hash(origin, org, version, os),
      account: policy.sub,
      version,
      expiresAt,
    }
  } catch (error) {
    if (error instanceof AccountError) {
      const inactive = error.reason === "inactive"
      return unresolved(inactive ? "unauthorized" : "unavailable", {
        reason: inactive ? "credential_rejected" : "context_unavailable",
        message: error.message,
      })
    }
    return unresolved("unavailable")
  }
}

const managedScope = Effect.fnUntraced(function* (config: Config.Interface, override?: string) {
  const provider = (yield* config.get()).provider?.kilo
  return resolveScope({
    provider: provider
      ? {
          api: provider.api,
          options: provider.options,
          models:
            provider.models &&
            Object.fromEntries(Object.entries(provider.models).map(([id, model]) => [id, model ?? undefined])),
        }
      : undefined,
    env: process.env.KILO_ORG_ID,
    override,
  })
})

const legacySelection = Effect.fnUntraced(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  options?: { organization: string | null; switching?: boolean },
): Effect.fn.Return<LegacySelection | Personal | Unavailable> {
  const override = options?.organization
  const provider = (yield* config.get()).provider?.kilo
  const saved = yield* auth.get("kilo").pipe(Effect.result)
  const env = process.env.KILO_ORG_ID || undefined
  if (saved._tag === "Failure") return unavailable(override ?? normalize(env) ?? "unknown", "unavailable")
  const info = saved.success
  const opts = provider?.options
  const value: unknown = token(opts, info)
  const bearer = typeof value === "string" ? value : undefined
  const stored = info?.type === "oauth" ? info.access : info?.type === "api" ? info.key : undefined
  const embedded = URL.parse(getKiloUrlFromToken("", bearer ?? ""))
  const previous = URL.parse(getKiloUrlFromToken("", stored ?? ""))
  const base = opts?.baseURL || provider?.api
  const url = base
    ? URL.parse(base.replace(/\$\{([^}]+)\}/g, (value, name: string) => process.env[name] ?? value))
    : undefined
  const credentials = [signed(bearer) ?? undefined, scoped(embedded)].filter((value) => value !== undefined)
  const scope = credentials.map(normalize).find((value) => value !== undefined)
  const bindings = [opts?.kilocodeOrganizationId || undefined, ...credentials, scoped(url)].filter(
    (value) => value !== undefined,
  )
  const configured = [env, ...bindings]
  const savedOrg = info?.type === "oauth" ? info.accountId || undefined : undefined
  const hints = [env, ...(options?.switching ? [] : [savedOrg]), ...bindings].filter((value) => value !== undefined)
  const headers = [
    ...header(opts?.headers),
    ...Object.values(provider?.models ?? {}).flatMap((model) => header(model?.headers)),
  ]
  const current = hints.map(normalize).find((value) => value !== undefined)
  const org = options ? (override ?? undefined) : current
  const mismatch =
    hints.some((value) => !current || normalize(value) !== current) ||
    headers.some((value) => !normalize(value) || normalize(value) !== (options ? org : current)) ||
    (!!options &&
      [...(options.switching ? configured : bindings), ...headers].some(
        (value) => value !== undefined && (!org || normalize(value) !== org),
      ))
  if (!bearer || bearer === "anonymous") {
    if (org || mismatch || (stored && stored !== "anonymous")) {
      return unavailable(org ?? "unknown", mismatch ? "invalid" : "unauthorized")
    }
    return { status: "personal" }
  }

  const origin = yield* Effect.try({ try: () => resolveKiloApiOrigin(), catch: () => undefined }).pipe(Effect.result)
  if (origin._tag === "Failure") return unavailable(org ?? "unknown", "invalid")
  const trusted = (url: URL) =>
    !url.username && !url.password && (url.origin === origin.success || url.origin === gateway || loopbackGateway(url))
  if (embedded && !trusted(embedded)) {
    return unavailable(org ?? "unknown", "invalid")
  }
  if (
    (url && !trusted(url) && scoped(url) !== undefined) ||
    (!process.env.KILO_API_KEY && !stored && base && (!url || !trusted(url)))
  ) {
    return unavailable(org ?? "unknown", "invalid")
  }
  if (!bearer.trim() || /\s|\p{Cc}/u.test(bearer)) return unavailable(org ?? "unknown", "invalid")

  // An environment bearer that overrides a stored org selection, or is used
  // to view an explicit session org, must belong to the same stored account.
  const incumbent =
    stored !== bearer && (override || savedOrg || scoped(previous) || signed(stored)) ? stored : undefined
  return {
    status: "selected",
    organization: org,
    bearer,
    incumbent,
    scope,
    mismatch: mismatch || (!!options?.switching && stored !== bearer),
    origin: origin.success,
    key: hash(origin.success, org, bearer, incumbent, scope, mismatch, options?.switching && stored),
  }
})

const select = Effect.fnUntraced(function* (
  _auth: Auth.Interface,
  config: Config.Interface,
  override?: string,
): Effect.fn.Return<Selection> {
  const scope = yield* managedScope(config, override)
  if (scope.kind === "unavailable") {
    return refusal(scope.organization ?? scope.current, deny("credential_scope_mismatch"), "invalid")
  }
  return yield* Effect.promise(() => managedSelection(normalize(scope.organization)))
})

export const sessionOrganization = Effect.fnUntraced(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  override?: unknown,
) {
  const org = normalize(override)
  if (override !== undefined && !org) return undefined
  const selection = yield* select(auth, config, org)
  if (selection.status === "personal") return null
  if (selection.status === "managed") return selection.organization
  return selection.status === "selected" && !selection.mismatch ? (selection.organization ?? null) : undefined
})

type Resolved = {
  state?: ClientContextState
  profile?: ClientContextResult["profile"]
  denial?: WorkDenied
  organization?: string
  origin?: string
  bearer?: string
}

const observed = new WeakMap<Auth.Interface, { origin?: string; bearer?: string }>()

function observe(auth: Auth.Interface, selection: Selection) {
  const prior = observed.get(auth)
  const next = selection.status === "selected" ? { origin: selection.origin, bearer: selection.bearer } : {}
  if (prior?.bearer && (prior.bearer !== next.bearer || prior.origin !== next.origin)) {
    invalidateClientContext(prior.bearer)
  }
  observed.set(auth, next)
}

const lookup = Effect.fnUntraced(function* (selection: LegacySelection, refresh?: boolean) {
  return yield* Effect.promise(() =>
    resolveClientContext({
      origin: selection.origin,
      token: selection.bearer,
      scope: selection.scope,
      refresh,
    }),
  )
})

const fresh = Effect.fnUntraced(function* (selection: LegacySelection, use: ClientContextResult) {
  if (use.expiresAt <= Date.now()) return false
  return (yield* lookup(selection)) === use && use.expiresAt > Date.now()
})

const assess = Effect.fnUntraced(function* (selection: LegacySelection, use: ClientContextResult) {
  const { state } = use
  const org = selection.organization
  if (state.status !== "available")
    return { reason: state.reason, message: state.message, context: state } satisfies WorkDenied
  if (!use.account || use.expiresAt <= Date.now()) return deny("context_changed", state)
  if (state.lockedOrganizationId) {
    if (state.lockedOrganization.status === "access_blocked") return deny("locked_organization_access_blocked", state)
    if (state.lockedOrganizationId !== org) return deny("organization_locked", state)
  }
  if (selection.mismatch) return deny("credential_scope_mismatch", state)
  if (!org && !state.hasPersonalAccount) return deny("personal_account_disabled", state)
  // Enrollment describes policy coverage; only the profile list confirms access.
  if (
    org &&
    (!state.organizations.some((entry) => entry.id === org) ||
      !use.profile?.organizations?.some((entry) => entry.id.toLowerCase() === org))
  ) {
    return deny("organization_unknown", state)
  }
  const incumbent = selection.incumbent
  if (incumbent) {
    const saved = yield* Effect.promise(() =>
      resolveClientContext({
        origin: selection.origin,
        token: incumbent,
        scope: normalize(signed(incumbent)) ?? normalize(scoped(URL.parse(getKiloUrlFromToken("", incumbent)))),
      }),
    )
    if (saved.state.status !== "available" || saved.account !== use.account)
      return deny("credential_scope_mismatch", state)
  }
  return undefined
})

export const context = Effect.fn("ManagedPermission.context")(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  options?: { refresh?: boolean; organization?: string | null },
): Effect.fn.Return<Resolved> {
  const org = options?.organization == null ? options?.organization : normalize(options.organization)
  if (options?.organization != null && !org) return { denial: deny("credential_scope_mismatch") }
  const input = org === undefined ? undefined : { organization: org, switching: true }
  return input ? { denial: deny("credential_scope_mismatch") } : {}
})

type Observation = {
  key: string
  epoch: string
  representation?: string
  stamp?: string
  matchesBearer?: (value: string) => boolean
}
const observations = new WeakMap<Config.Interface, Map<string, Observation>>()

export const resolve = Effect.fn("ManagedPermission.resolve")(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  organization?: string,
  mode: "cached" | "reload" | "export" = "cached",
): Effect.fn.Return<PolicyState> {
  const override = normalize(organization)
  if (organization !== undefined && !override) return unavailable("unknown", "invalid")
  const dir = ((yield* InstanceRef) ?? capture())?.directory ?? ""
  // An explicit historical session read must not churn current execution stamps.
  const lane = JSON.stringify([dir, override])
  const existing = observations.get(config)
  const states = existing ?? new Map<string, Observation>()
  if (!existing) observations.set(config, states)
  const observeLane = (selection: Selection) => {
    const key = selection.status === "selected" || selection.status === "managed" ? selection.key : hash(selection)
    const prior = states.get(lane)
    if (prior?.key === key) return prior
    const next: Observation = { key, epoch: randomUUID() }
    states.set(lane, next)
    return next
  }
  const selection = yield* select(auth, config, override)
  const windowKey = serveAccount.windowScope()
  observe(auth, selection)
  const state = observeLane(selection)
  if (selection.status !== "selected" && selection.status !== "managed") return selection
  const { organization: org, origin, bearer } = selection
  const managed = selection.status === "managed" ? selection : undefined
  const invalidate = (denial: WorkDenied, reason: Reason = "unavailable") => {
    delete state.stamp
    return refusal(org, denial, reason)
  }
  const current = Effect.gen(function* () {
    if (states.get(lane) !== state || serveAccount.windowScope() !== windowKey) return false
    if (managed) {
      const scope = yield* managedScope(config, override)
      if (
        states.get(lane) !== state ||
        scope.kind === "unavailable" ||
        (scope.kind === "selected" && normalize(scope.organization) !== org)
      )
        return false
      return yield* Effect.try({
        try: () => Date.now() < managed.expiresAt && localAccountVersion() === managed.version,
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => false))
    }
    return false
  })
  const use = selection.status === "selected" ? yield* lookup(selection) : undefined
  if (selection.status === "selected" && use) {
    const denial = yield* assess(selection, use)
    if (denial) {
      return invalidate(
        denial,
        denial.reason === "credential_rejected"
          ? "unauthorized"
          : denial.reason === "context_invalid" || denial.reason === "credential_scope_mismatch"
            ? "invalid"
            : "unavailable",
      )
    }
  }
  if (!(yield* current)) return invalidate(deny("context_changed"))
  const account = managed?.account ?? use?.account
  const context = use?.state.status === "available" ? use.state : undefined
  if (!account || (!managed && !context)) return invalidate(deny("context_changed"))
  const locked = !!context?.lockedOrganizationId
  const binding = managed ? undefined : { origin, account, organization: org ?? null, locked }
  const scope = managed ? hash(state.epoch, state.key, account) : hash(selection.key, account)
  const fingerprint = managed ? undefined : hash(bearer)
  state.matchesBearer ??= (value) => fingerprint !== undefined && hash(value) === fingerprint
  const valid = Effect.gen(function* () {
    if (!(yield* current)) return false
    // Explicit refresh supersedes even still-fresh context during a policy request.
    return selection.status !== "selected" || (!!use && (yield* fresh(selection, use)))
  })
  if (!org) {
    if (!(yield* valid)) return invalidate(deny("context_changed"))
    return attributed(
      { status: "personal", binding, scope, matchesBearer: state.matchesBearer },
      {
        origin,
        account,
        expiresAt: use?.expiresAt,
        current: () => states.get(lane) === state && serveAccount.windowScope() === windowKey,
      },
    )
  }

  const enrolled = context?.organizations.some((entry) => entry.id === org && entry.managed)
  const ctx = yield* Effect.context()
  const result =
    managed || enrolled
      ? yield* Effect.promise(() =>
          (mode === "export" ? exportPolicy : client).get(
            { origin, organization: org, account, token: bearer, os, grantVersion: managed?.version },
            () => Effect.runPromiseWith(ctx)(valid),
            mode === "reload",
          ),
        )
      : undefined
  if (!(yield* valid)) return invalidate(deny("context_changed"))
  if (result?.status === "unavailable") {
    switch (result.reason) {
      case "authorization":
        return invalidate(deny("policy_unauthorized", context), "unauthorized")
      case "unsupported-version":
        return invalidate(deny("policy_update_required", context), "update-required")
      case "invalid-response":
        return invalidate(deny("policy_invalid", context), "invalid")
      default:
        return invalidate(deny("policy_unavailable", context))
    }
  }
  const entry = result?.entry
  const policy = entry?.policy
  // Enrollment and the effective policy are independent reads. Do not weaken an
  // enrolled organization on a contradictory response from the policy endpoint.
  if (enrolled && !policy?.managed) return invalidate(deny("policy_invalid", context), "invalid")
  const expiresAt = Math.min(
    use?.expiresAt ?? managed?.expiresAt ?? 0,
    entry ? entry.validatedAt + entry.policy.max_age_seconds * 1000 : Infinity,
  )
  const now = Date.now()
  if (now >= expiresAt || (entry && now < entry.validatedAt)) return invalidate(deny("policy_unavailable", context))
  const representation = hash(state.epoch, scope, locked, entry?.etag, entry?.policy)
  // Revalidation of the same representation preserves pending requests; an
  // observed outage, scope switch, or superseded representation does not.
  if (!state.stamp || state.representation !== representation) {
    state.representation = representation
    state.stamp = hash(representation, randomUUID())
  }
  const stamp = state.stamp
  const snapshot = {
    organization: org,
    scope,
    stamp,
    unrestricted: !entry || unrestricted(entry.policy),
    expiresAt,
    // The same organization-bound version the managed catalog and Gateway dispatch carry.
    ...(managed ? { managedVersion: serveAccount.projectedVersion(managed.version, managed.organization) } : { binding }),
    matchesBearer: state.matchesBearer,
    locked,
  }
  const data = {
    origin,
    account,
    expiresAt,
    current: () =>
      states.get(lane) === state &&
      state.stamp === stamp &&
      serveAccount.windowScope() === windowKey &&
      (!managed || localAccountVersion() === managed.version),
  }
  if (policy?.managed) return attributed({ ...snapshot, status: "active", policy }, data)
  return attributed({ ...snapshot, status: "disabled", ...(policy && { policy }) }, data)
})

export const admit = Effect.fn("ManagedPermission.admit")(function* (auth: Auth.Interface, cfg: Config.Interface) {
  const state = yield* resolve(auth, cfg)
  if (state.status === "unavailable" && !state.local) {
    return yield* new AccountContextError(state.denial ?? invalid(state))
  }
  return state
})

export function activeBinding(state: PolicyState): WorkBinding | undefined {
  if (state.status === "unavailable" || state.status === "personal") return undefined
  if (state.binding) return state.binding
  const owner = attribution(state)
  return owner
    ? { origin: owner.origin, account: owner.account, organization: state.organization, locked: state.locked }
    : undefined
}

export function isWorkPin(pin: SessionPin | null | undefined): pin is WorkPin {
  return pin != null && "origin" in pin
}

export function matches(expected: SessionPin | null, current?: WorkPin) {
  if (!isWorkPin(expected)) return current === undefined
  return (
    !!current &&
    expected.origin === current.origin &&
    expected.account === current.account &&
    expected.organization === current.organization
  )
}

export const catalog = Effect.fn("ManagedPermission.catalog")(function* () {
  return { status: "personal" as const }
})
