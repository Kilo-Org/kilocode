import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import { localAccountVersion } from "@/kilocode/account/local"
import { serveAccount } from "@/kilocode/account/serve"
import * as Managed from "@/kilocode/permission/managed-context"
import type { MessageID, SessionID } from "@/session/schema"
import { Telemetry, type TelemetryScope } from "@kilocode/kilo-telemetry"
import * as Optional from "@opencode-ai/core/kilocode/optional-telemetry"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { Effect } from "effect"
import { createHash } from "node:crypto"

export { Scope } from "@opencode-ai/core/kilocode/optional-telemetry"

type Route = { directory: string; workspace?: string }
type Basis = { revision: string; identity: string; binding: Managed.WorkPin | null; consent: () => boolean }
type Admission = { basis: Basis; route: Route; messages: Set<MessageID> }
type Scope = TelemetryScope & { basis: Basis; remember?: (id: SessionID, msg: MessageID) => void }
const sessions = new Map<SessionID, Admission | "fresh" | null>()
// An evicted or pre-existing session may have earlier work under a different scope.
// Only a local creation can establish new session-wide provenance.
export function created(id: SessionID) {
  remember(sessions, id, "fresh")
}

export function revision() {
  try {
    return Telemetry.isEnabled() ? serveAccount.revision() : undefined
  } catch {
    return undefined
  }
}

const route = Effect.gen(function* () {
  const inst = yield* InstanceRef
  const workspace = yield* WorkspaceRef
  if (!inst) return undefined
  return { directory: inst.directory, workspace }
})

function same(a: Route, b: Route) {
  return a.directory === b.directory && a.workspace === b.workspace
}

function bound(id: SessionID, entry: Admission, scope: Scope): Scope {
  const current = () => sessions.get(id) === entry && scope.current()
  return {
    ...scope,
    current,
    check: async (signal) => current() && (await scope.check(signal)) && current(),
    remember(owner, msg) {
      if (id !== owner || !current()) return
      const list = entry.messages
      if (list.size >= 256) {
        const oldest = list.values().next()
        if (!oldest.done) list.delete(oldest.value)
      }
      list.add(msg)
    },
  }
}

function remember<K, V>(map: Map<K, V>, key: K, value: V) {
  if (!map.has(key) && map.size >= 2_048) {
    const oldest = map.keys().next()
    if (!oldest.done) map.delete(oldest.value)
  }
  map.set(key, value)
}

function identity(origin: string, account: string) {
  return createHash("sha256")
    .update(JSON.stringify([origin, account]))
    .digest("hex")
}

// A session needs the billing pin or verified personal admission. The UTS
// policy selection alone doesn't prove inference used an organization grant.
const issue = Effect.fnUntraced(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  binding: Managed.WorkPin | null | undefined,
  rev: string | undefined,
  expected?: string,
  bearer?: string,
) {
  if (!Telemetry.isEnabled() || rev === undefined || rev !== revision() || !rev.startsWith("idle")) return null
  const consent = Telemetry.consent()
  const resolve = Managed.resolve(auth, config, undefined, "export").pipe(
    Effect.withTracerEnabled(false),
    Effect.catchCause(() => Effect.succeed(undefined)),
    Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.succeed(undefined) }),
  )
  const active = yield* resolve
  const select = (state: typeof active) => {
    if (!state || state.status === "unavailable") return undefined
    if (binding !== undefined && !Managed.matches(binding, state.binding)) return undefined
    if (binding === null && state.status !== "personal") return undefined
    if (bearer !== undefined && !state.matchesBearer?.(bearer)) return undefined
    const data = Managed.attribution(state)
    if (!data && (state.status !== "personal" || (usesManagedKiloAccount() && localAccountVersion() !== null)))
      return undefined
    const org = state.status === "personal" ? null : state.organization
    const key = JSON.stringify([data?.origin, data?.account, org])
    if (expected !== undefined && expected !== key) return undefined
    if (state.status !== "personal" && state.policy?.policy.client_configuration?.disable_telemetry) return undefined
    if (data?.expiresAt !== undefined && data.expiresAt <= Date.now()) return undefined
    return { data, org, key, binding: state.binding, stamp: state.status === "personal" ? state.scope : state.stamp }
  }
  const selected = yield* Effect.try({ try: () => select(active), catch: () => undefined }).pipe(
    Effect.orElseSucceed(() => undefined),
  )
  if (!selected || rev !== revision()) return null
  const ctx = yield* Effect.context()
  const current = () => {
    if (!consent() || rev !== revision()) return false
    const data = selected.data
    try {
      return !data || ((data.expiresAt === undefined || Date.now() < data.expiresAt) && data.current())
    } catch {
      return false
    }
  }
  const scope: Scope = {
    basis: { revision: rev, identity: selected.key, binding: selected.binding ?? null, consent },
    distinctId: selected.data ? identity(selected.data.origin, selected.data.account) : null,
    organization: selected.org,
    current,
    async check(signal) {
      if (!current() || signal?.aborted) return false
      const next = select(await Effect.runPromiseWith(ctx)(resolve, { signal }))
      return !!next && next.key === selected.key && next.stamp === selected.stamp && current()
    },
  }
  return scope
})

export const turn = Effect.fnUntraced(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  id: SessionID,
  binding: Managed.WorkPin | null,
  rev: string | undefined,
) {
  const location = yield* route
  if (!location || !sessions.get(id)) return null
  const scope = yield* issue(auth, config, binding, rev)
  const prior = sessions.get(id)
  if (!prior) return null
  if (
    !scope ||
    (prior !== "fresh" &&
      (!prior.basis.consent() ||
        !same(location, prior.route) ||
        prior.basis.identity !== scope.basis.identity ||
        prior.basis.revision !== scope.basis.revision))
  ) {
    remember(sessions, id, null)
    return null
  }
  const entry = prior === "fresh" ? { route: location, basis: scope.basis, messages: new Set<MessageID>() } : prior
  remember(sessions, id, entry)
  return bound(id, entry, scope)
})

export function current(): Scope | null {
  const permit = Optional.current()
  return permit && "basis" in permit ? (permit as Scope) : null
}

export function message(id: SessionID, msg: MessageID, scope: Scope | null) {
  scope?.remember?.(id, msg)
}

export const session = Effect.fnUntraced(function* (
  auth: Auth.Interface,
  config: Config.Interface,
  id: SessionID,
  msg?: MessageID,
) {
  const entry = sessions.get(id)
  const location = yield* route
  if (
    !entry ||
    entry === "fresh" ||
    !entry.basis.consent() ||
    !location ||
    !same(location, entry.route) ||
    (msg && !entry.messages.has(msg))
  )
    return null
  const scope = yield* issue(auth, config, entry.basis.binding, entry.basis.revision, entry.basis.identity)
  return scope && sessions.get(id) === entry ? bound(id, entry, scope) : null
})

// Non-session operations that use the current account grant, such as provider sign-in.
export const account = (auth: Auth.Interface, config: Config.Interface, rev = revision(), bearer?: string) =>
  issue(auth, config, undefined, rev, undefined, bearer)

const global = new WeakMap<Config.Interface, Config.Interface>()

// The PostHog client is process-wide, so resolve the active account without borrowing any session's project config.
export const posthog = Effect.fnUntraced(function* (auth: Auth.Interface, config: Config.Interface) {
  const cfg = global.get(config) ?? { ...config, get: config.getGlobal }
  global.set(config, cfg)
  const permit = yield* account(auth, cfg)
  return permit?.current
})
