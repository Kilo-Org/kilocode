import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { InstanceRef } from "@/effect/instance-ref"
import { resolveKiloApiOrigin } from "@/kilocode/cloud/origin"
import { capture } from "@/kilocode/instance"
import { loopbackGateway, signed, token } from "@/kilocode/provider/catalog"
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
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { localAccountVersion } from "@/kilocode/account/local"
import { Context, Effect } from "effect"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { AccountContextError, type AccountReason, type WorkDenied } from "./account-context-wire"

type Reason = "unavailable" | "unauthorized" | "invalid" | "update-required"
type Unavailable = { status: "unavailable"; organization: string; reason: Reason; denial?: WorkDenied }
type Personal = {
  status: "personal"
  binding?: WorkBinding
  matchesBearer?: (value: string) => boolean
  scope?: string
}
export type WorkBinding = { origin: string; account: string; organization: string | null; locked: boolean }
export type WorkPin = Omit<WorkBinding, "locked">
export const Current = Context.Reference<WorkPin | null | undefined>("@kilo/CurrentWorkBinding", {
  defaultValue: () => undefined,
})
type Snapshot = {
  organization: string
  scope: string
  stamp: string
  unrestricted: boolean
  expiresAt: number
  matchesBearer: (value: string) => boolean
  binding: WorkBinding
  locked: boolean
}
export type PolicyState =
  | Personal
  | Unavailable
  | (Snapshot & { status: "disabled" })
  | (Snapshot & { status: "active"; policy: Extract<MemberPolicy, { managed: true }> })

type Selection =
  | { status: "personal" }
  | Unavailable
  | {
      status: "selected"
      organization?: string
      origin: string
      bearer: string
      incumbent?: string
      scope?: string
      mismatch: boolean
      key: string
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
    "Kilo Cloud did not confirm policy enrollment for the selected organization. Refresh account context and try again.",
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

export const delegated = Effect.fnUntraced(function* () {
  // UTS account custody is Linux-only. Never read or exchange a grant just to
  // retry execution with a credential that was issued for a different receiver.
  if (process.platform !== "linux") return
  const version = yield* Effect.try({ try: localAccountVersion, catch: () => undefined }).pipe(Effect.result)
  if (version._tag === "Failure" || version.success) return deny("execution_unavailable")
})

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

const client = createPolicyClient({ now: () => Date.now(), storage: { read: (key) => read(key, 300 * 1024), write } })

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

const select = Effect.fnUntraced(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  options?: { organization: string | null; switching?: boolean },
): Effect.fn.Return<Selection> {
  const override = options?.organization
  if (usesManagedKiloAccount()) {
    const denial = yield* delegated()
    if (denial) return refusal(override ?? undefined, denial)
    return override ? unavailable(override, "unauthorized") : { status: "personal" }
  }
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

export const sessionOrganization = Effect.fnUntraced(function* (auth: Auth.Interface, config: Config.Interface) {
  const selection = yield* select(auth, config)
  if (selection.status === "personal") return null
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

const lookup = Effect.fnUntraced(function* (selection: Extract<Selection, { status: "selected" }>, refresh?: boolean) {
  return yield* Effect.promise(() =>
    resolveClientContext({
      origin: selection.origin,
      token: selection.bearer,
      scope: selection.scope,
      refresh,
    }),
  )
})

const fresh = Effect.fnUntraced(function* (
  selection: Extract<Selection, { status: "selected" }>,
  use: ClientContextResult,
) {
  if (use.expiresAt <= Date.now()) return false
  return (yield* lookup(selection)) === use && use.expiresAt > Date.now()
})

const assess = Effect.fnUntraced(function* (
  selection: Extract<Selection, { status: "selected" }>,
  use: ClientContextResult,
) {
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
  if (org && !state.organizations.some((entry) => entry.id === org)) return deny("organization_unknown", state)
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
})

export const context = Effect.fn("ManagedPermission.context")(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  options?: { refresh?: boolean; organization?: string | null },
): Effect.fn.Return<Resolved> {
  const org = options?.organization == null ? options?.organization : normalize(options.organization)
  if (options?.organization != null && !org) return { denial: deny("credential_scope_mismatch") }
  const input = org === undefined ? undefined : { organization: org, switching: true }
  const selection = yield* select(auth, config, input)
  observe(auth, selection)
  if (selection.status === "personal") return input ? { denial: deny("credential_scope_mismatch") } : {}
  if (selection.status === "unavailable") return { denial: invalid(selection) }
  const use = yield* lookup(selection, options?.refresh)
  const denial = yield* assess(selection, use)
  const current = yield* select(auth, config, input)
  if (
    current.status !== "selected" ||
    current.key !== selection.key ||
    (use.state.status === "available" && !(yield* fresh(selection, use)))
  ) {
    return { denial: deny("context_changed") }
  }
  return {
    state: use.state,
    profile: use.profile,
    denial,
    organization: selection.organization,
    origin: selection.origin,
    bearer: selection.bearer,
  }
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
    const key = selection.status === "selected" ? selection.key : hash(selection)
    const prior = states.get(lane)
    if (prior?.key === key) return prior
    const next: Observation = { key, epoch: randomUUID() }
    states.set(lane, next)
    return next
  }
  const options = override === undefined ? undefined : { organization: override }
  const selection = yield* select(auth, config, options)
  observe(auth, selection)
  const state = observeLane(selection)
  if (selection.status !== "selected") return selection
  const { organization: org, origin, bearer } = selection
  const invalidate = (denial: WorkDenied, reason: Reason = "unavailable") => {
    delete state.stamp
    return refusal(org, denial, reason)
  }
  const current = Effect.gen(function* () {
    if (states.get(lane) !== state) return false
    const selection = yield* select(auth, config, options)
    return states.get(lane) === state && observeLane(selection) === state
  })
  const use = yield* lookup(selection)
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
  if (!(yield* current) || !use.account || use.state.status !== "available" || use.expiresAt <= Date.now()) {
    return invalidate(deny("context_changed"))
  }
  const { account } = use
  const locked = !!use.state.lockedOrganizationId
  const binding = { origin, account, organization: org ?? null, locked }
  const scope = hash(selection.key, account)
  const fingerprint = hash(bearer)
  state.matchesBearer ??= (value) => hash(value) === fingerprint
  if (!org) {
    if (!(yield* fresh(selection, use))) return invalidate(deny("context_changed"))
    return { status: "personal", binding, scope, matchesBearer: state.matchesBearer }
  }

  const enrolled = use.state.organizations.find((entry) => entry.id === org)
  const ctx = yield* Effect.context()
  const valid = Effect.gen(function* () {
    if (!(yield* current) || use.expiresAt <= Date.now()) return false
    // An explicit account refresh can supersede a still-fresh context during a policy request.
    return yield* fresh(selection, use)
  })
  const result = enrolled?.managed
    ? yield* Effect.promise(() =>
        client.get({ origin, organization: org, account, token: bearer, os }, () => Effect.runPromiseWith(ctx)(valid)),
      )
    : undefined
  if (!(yield* valid)) return invalidate(deny("context_changed"))
  if (result?.status === "unavailable") {
    switch (result.reason) {
      case "authorization":
        return invalidate(deny("policy_unauthorized", use.state), "unauthorized")
      case "unsupported-version":
        return invalidate(deny("policy_update_required", use.state), "update-required")
      case "invalid-response":
        return invalidate(deny("policy_invalid", use.state), "invalid")
      default:
        return invalidate(deny("policy_unavailable", use.state))
    }
  }
  const entry = result?.entry
  // Enrollment and the effective policy are independent reads. Do not weaken an
  // enrolled organization on a contradictory response from the policy endpoint.
  if (enrolled?.managed && !entry?.policy.managed) return invalidate(deny("policy_invalid", use.state), "invalid")
  const expiresAt = entry
    ? Math.min(use.expiresAt, entry.validatedAt + entry.policy.max_age_seconds * 1000)
    : use.expiresAt
  const now = Date.now()
  if (now >= expiresAt || (entry && now < entry.validatedAt)) return invalidate(deny("policy_unavailable", use.state))
  const representation = hash(state.epoch, scope, locked, entry?.etag, entry?.policy)
  // Revalidation of the same representation preserves pending requests; an
  // observed outage, scope switch, or superseded representation does not.
  if (!state.stamp || state.representation !== representation) {
    state.representation = representation
    state.stamp = hash(representation, randomUUID())
  }
  const snapshot = {
    organization: org,
    scope,
    stamp: state.stamp,
    unrestricted: !entry || unrestricted(entry.policy),
    expiresAt,
    matchesBearer: state.matchesBearer,
    binding,
    locked,
  }
  return entry?.policy.managed
    ? { ...snapshot, status: "active", policy: entry.policy }
    : { ...snapshot, status: "disabled" }
})

export const admit = Effect.fn("ManagedPermission.admit")(function* (auth: Auth.Interface, cfg: Config.Interface) {
  const state = yield* resolve(auth, cfg)
  if (state.status === "unavailable") return yield* new AccountContextError(state.denial ?? invalid(state))
  return state.binding
})

export function matches(expected: WorkPin | null, current?: WorkPin) {
  return expected === null
    ? current === undefined
    : !!current &&
        expected.origin === current.origin &&
        expected.account === current.account &&
        expected.organization === current.organization
}

export const catalog = Effect.fn("ManagedPermission.catalog")(function* (auth: Auth.Interface, cfg: Config.Interface) {
  const selection = yield* select(auth, cfg)
  observe(auth, selection)
  if (selection.status !== "selected") return selection
  const use = yield* lookup(selection)
  const denial = yield* assess(selection, use)
  const current = yield* select(auth, cfg)
  if (
    current.status !== "selected" ||
    current.key !== selection.key ||
    (use.state.status === "available" && !(yield* fresh(selection, use)))
  ) {
    return unavailable(selection.organization ?? "unknown", "unavailable")
  }
  if (
    selection.organization &&
    !selection.mismatch &&
    (!denial ||
      denial.reason === "context_invalid" ||
      denial.reason === "context_unavailable" ||
      denial.reason === "organization_unknown")
  ) {
    // The org endpoint still authenticates the bearer and applies Model Access.
    // A displayable catalog grants no authority to execute.
    return {
      status: "member" as const,
      organization: selection.organization,
      bearer: selection.bearer,
      scope: hash(selection.key, use.account),
    }
  }
  return denial ? unavailable(selection.organization ?? "unknown", "unavailable") : { status: "personal" as const }
})
