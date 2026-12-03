import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { InstanceRef } from "@/effect/instance-ref"
import { ProfileIdentity } from "@/kilocode/cloud/profile-identity"
import { resolveKiloApiOrigin } from "@/kilocode/cloud/origin"
import { capture } from "@/kilocode/instance"
import { token } from "@/kilocode/provider/catalog"
import { accountVersionStamp, localAccount, localAccountVersion } from "@/kilocode/account/local"
import { DEFAULT_KILO_AI_GATEWAY_URL, HEADER_ORGANIZATIONID, getKiloUrlFromToken } from "@kilocode/kilo-gateway"
import type { AccountRecord } from "@/kilocode/account/store"
import { AccountError, managedFetch, type AccountClient } from "@/kilocode/account/uts"
import { createPolicyClient, unrestricted, type MemberPolicy } from "@kilocode/kilo-gateway/permission-policy"
import { Global } from "@opencode-ai/core/global"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { Effect, Redacted } from "effect"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"

type Reason = "unavailable" | "unauthorized" | "invalid" | "update-required"
type Unavailable = { status: "unavailable"; organization: string; reason: Reason }
type Personal = { status: "personal" }
type Snapshot = {
  organization: string
  scope: string
  stamp: string
  unrestricted: boolean
  expiresAt: number
  matchesBearer: (value: string) => boolean
  managedVersion?: string
}
export type PolicyState =
  | Personal
  | Unavailable
  | (Snapshot & { status: "disabled"; policy: Extract<MemberPolicy, { managed: false }> })
  | (Snapshot & { status: "active"; policy: Extract<MemberPolicy, { managed: true }> })

type Selection =
  | Personal
  | Unavailable
  | {
      status: "selected"
      organization: string
      origin: string
      bearer: string
      incumbent?: string
      key: string
      managed?: { account: string; version: string; expiresAt: number }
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

const client = createPolicyClient({ fetch: managedFetch, storage: { read: (key) => read(key, 300 * 1024), write } })

const proofs = new Map<string, ReturnType<typeof prove>>()
function prove(origin: string, org: string, bearer: string, key: string) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const cached = yield* Effect.promise(() => read(key, 4096).catch(() => undefined))
      if (typeof cached === "string" && cached.trim() && cached.length <= 1024) return { account: cached } as const
      const profile = yield* ProfileIdentity.readWithBearer(
        { KILO_API_URL: origin },
        Redacted.make(bearer),
        10_000,
      ).pipe(Effect.result)
      if (profile._tag === "Failure") {
        const kind = profile.failure.kind
        return unavailable(org, kind === "signed_out" ? "unauthorized" : kind)
      }
      if (!profile.success.trim() || profile.success.length > 1024) return unavailable(org, "invalid")
      yield* Effect.promise(() => write(key, profile.success).catch(() => undefined))
      return { account: profile.success } as const
    }),
  )
}

function account(origin: string, org: string, bearer: string) {
  const key = hash("profile", origin, org, bearer)
  const pending = proofs.get(key)
  if (pending) return pending
  const flight = prove(origin, org, bearer, key).finally(() => proofs.delete(key))
  proofs.set(key, flight)
  return flight
}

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

type PolicyRead = { record: AccountRecord | undefined; oauth: AccountClient } | undefined
const policyReads = new Map<string, Promise<PolicyRead>>()

function readManagedPolicy(version: string) {
  const pending = policyReads.get(version)
  if (pending) return pending
  const flight = localAccount(async (store, oauth) => {
    if (store.version() !== version) return undefined
    return { record: await store.read(AbortSignal.timeout(10_000)), oauth }
  }).finally(() => policyReads.delete(version))
  policyReads.set(version, flight)
  return flight
}

const select = Effect.fnUntraced(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  override?: string,
): Effect.fn.Return<Selection> {
  if (usesManagedKiloAccount()) {
    let org = override ?? "unknown"
    return yield* Effect.promise(async (): Promise<Selection> => {
      try {
        const noSelection = override ? unavailable(override, "unauthorized") : { status: "personal" } as const
        const version = localAccountVersion()
        if (!version) return noSelection
        const snapshot = await readManagedPolicy(version)
        if (!snapshot || localAccountVersion() !== version) return unavailable(org, "unavailable")
        const { record, oauth } = snapshot
        if (record?.phase === "revoking" && record.policy) return unavailable(record.policy.org, "unauthorized")
        if (record?.phase !== "active" || !record.policy) return noSelection
        const { policy } = record
        org = override ?? policy.org
        if (policy.org !== org || policy.sub !== record.grant.sub) return unavailable(org, "unauthorized")
        const { access: bearer, origin, expiresAt } = await oauth.policy(policy, AbortSignal.timeout(10_000))
        if (localAccountVersion() !== version || Date.now() >= expiresAt) return unavailable(org, "unavailable")
        return {
          status: "selected",
          organization: org,
          origin,
          bearer,
          key: hash(origin, org, version, os),
          managed: { account: policy.sub, version, expiresAt },
        }
      } catch (error) {
        return unavailable(org, error instanceof AccountError && error.reason === "inactive" ? "unauthorized" : "unavailable")
      }
    })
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
  const bindings = [opts?.kilocodeOrganizationId || undefined, scoped(embedded), scoped(previous), scoped(url)].filter(
    (value) => value !== undefined,
  )
  const hints = [env, info?.type === "oauth" ? info.accountId || undefined : undefined, ...bindings].filter(
    (value) => value !== undefined,
  )
  const headers = [
    ...header(opts?.headers),
    ...Object.values(provider?.models ?? {}).flatMap((model) => header(model?.headers)),
  ]
  const current = hints.map(normalize).find((value) => value !== undefined)
  if (hints.length || headers.length) {
    if (!current || [...hints, ...headers].some((value) => normalize(value) !== current)) {
      return unavailable(override ?? current ?? "unknown", "invalid")
    }
  }
  const org = override ?? current
  if (!org) return { status: "personal" }
  // A session org may differ from the global selection, not from transport bindings.
  if (override && [...bindings, ...headers].some((value) => normalize(value) !== override)) {
    return unavailable(override, "invalid")
  }

  const origin = yield* Effect.try({ try: () => resolveKiloApiOrigin(), catch: () => undefined }).pipe(Effect.result)
  if (origin._tag === "Failure") return unavailable(org, "invalid")
  const trusted = (url: URL) =>
    !url.username && !url.password && (url.origin === origin.success || url.origin === gateway)
  if ((embedded && !trusted(embedded)) || (previous && scoped(previous) !== undefined && !trusted(previous))) {
    return unavailable(org, "invalid")
  }
  if (
    (url && !trusted(url) && scoped(url) !== undefined) ||
    (!process.env.KILO_API_KEY && !stored && base && (!url || !trusted(url)))
  ) {
    return unavailable(org, "invalid")
  }
  if (typeof bearer !== "string" || !bearer.trim() || bearer === "anonymous") return unavailable(org, "unauthorized")
  if (/\s|\p{Cc}/u.test(bearer)) return unavailable(org, "invalid")

  // An environment bearer that overrides a stored org selection, or is used
  // to view an explicit session org, must belong to the same stored account.
  const incumbent =
    stored !== bearer && (override || (info?.type === "oauth" && info.accountId) || scoped(previous))
      ? stored
      : undefined
  return {
    status: "selected",
    organization: org,
    bearer,
    incumbent,
    origin: origin.success,
    key: hash(origin.success, org, bearer, incumbent, os),
  }
})

export const sessionOrganization = Effect.fnUntraced(function* (auth: Auth.Interface, config: Config.Interface) {
  const selection = yield* select(auth, config)
  if (selection.status === "personal") return null
  return selection.status === "selected" ? selection.organization : undefined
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
  const observe = (selection: Selection) => {
    const key = selection.status === "selected" ? selection.key : hash(selection)
    const prior = states.get(lane)
    if (prior?.key === key) return prior
    const next: Observation = { key, epoch: randomUUID() }
    states.set(lane, next)
    return next
  }
  const selection = yield* select(auth, config, override)
  const state = observe(selection)
  if (selection.status !== "selected") return selection
  const { organization: org, origin, bearer, incumbent, managed } = selection
  const invalidate = (reason: Reason) => {
    delete state.stamp
    return unavailable(org, reason)
  }
  const current = Effect.gen(function* () {
    if (states.get(lane) !== state) return false
    if (managed) {
      return yield* Effect.try({
        try: () => Date.now() < managed.expiresAt && localAccountVersion() === managed.version,
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => false))
    }
    const selection = yield* select(auth, config, override)
    return states.get(lane) === state && observe(selection) === state
  })
  const use = managed ? { account: managed.account } : yield* Effect.promise(() => account(origin, org, bearer))
  if (!("account" in use)) return invalidate(use.reason)
  if (incumbent) {
    const saved = yield* Effect.promise(() => account(origin, org, incumbent))
    if (!("account" in saved)) return invalidate(saved.reason)
    if (saved.account !== use.account) return invalidate("unauthorized")
  }
  if (!(yield* current)) return invalidate("unavailable")
  const ctx = yield* Effect.context()
  const result = yield* Effect.promise(() =>
    client.get(
      { origin, organization: org, account: use.account, token: bearer, os, grantVersion: managed?.version },
      () => Effect.runPromiseWith(ctx)(current),
    ),
  )
  if (!(yield* current)) return invalidate("unavailable")
  if (result.status === "unavailable") {
    const reason = result.reason
    return invalidate(
      reason === "authorization"
        ? "unauthorized"
        : reason === "unsupported-version"
          ? "update-required"
          : reason === "invalid-response"
            ? "invalid"
            : "unavailable",
    )
  }
  const { policy, etag, validatedAt } = result.entry
  const expiresAt = Math.min(validatedAt + policy.max_age_seconds * 1000, managed?.expiresAt ?? Infinity)
  const now = Date.now()
  if (now < validatedAt || now >= expiresAt) return invalidate("unavailable")
  const scope = hash(state.epoch, state.key, use.account)
  const representation = hash(scope, etag, policy)
  // Revalidation of the same representation preserves pending requests; an
  // observed outage, scope switch, or superseded representation does not.
  if (!state.stamp || state.representation !== representation) {
    state.representation = representation
    state.stamp = hash(representation, randomUUID())
  }
  if (!state.matchesBearer) {
    const fingerprint = managed ? undefined : hash(bearer)
    state.matchesBearer = (value) => fingerprint !== undefined && hash(value) === fingerprint
  }
  const snapshot = {
    organization: org,
    scope,
    stamp: state.stamp,
    unrestricted: unrestricted(policy),
    expiresAt,
    ...(managed && { managedVersion: accountVersionStamp(managed.version) }),
    matchesBearer: state.matchesBearer,
  }
  return policy.managed ? { ...snapshot, status: "active", policy } : { ...snapshot, status: "disabled", policy }
})
