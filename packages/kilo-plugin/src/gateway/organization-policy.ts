import { KiloPermissionPolicy } from "@kilocode/gateway-core"
import * as ManagedGatewaySend from "@opencode/core/kilocode/managed-gateway-send"
import { Wildcard } from "@opencode/core/util/wildcard"
import { define } from "@opencode/plugin/effect/plugin"
import type { PermissionEvaluation } from "@opencode/plugin/effect/permission"
import type { Permission } from "@opencode/schema/permission"
import type { ConfigPolicy } from "@opencode/schema/config/policy"
import { Effect, Option, Scope, Semaphore, Stream } from "effect"
import { KiloGatewayAccounts } from "./accounts"
import { ManagedAccount, type ManagedOrganizations } from "./managed"

// The organization permission policy of the managed account (v1 `managed-context.ts`): while an organization is
// selected, its member policy is read from `/api/organizations/<id>/policy/permission` with a
// `kilo-api:permission-policy.read` bearer the driver mints from the policy grant, and enforced at the
// permission boundary. This plugin is credentialless like the rest of the managed surface: it only ever holds
// the short-lived mint the driver hands it for one policy read.
//
// Failing closed is the default, not an error path: `personal` is published only for an explicit sign-out or a
// personal account the issuer context verifies as eligible (available, no locked organization, a personal
// account exists). Every unknown — a pending or failed status, a thrown status/organization read, a locked or
// org-only account that has not selected its organization, an unverifiable or expired policy — publishes
// `unavailable`, which denies tool work and removes every non-Kilo (BYOK) provider until a policy verifies.

export interface OrganizationPolicyFlags {
  readonly disableAutoApprove: boolean
  readonly disableTelemetry: boolean
  readonly hideSessionDollarValues: boolean
  readonly disableClientByok: boolean
}

/**
 * What one Location knows about its organization policy. `personal` imposes nothing and is only ever a verified
 * personal account (or an explicit sign-out). `unavailable` means policy could not be verified for the current
 * signed-in state: work under it fails closed, exactly as on v1. Its organization/version are `null` while the
 * blocking organization is not known yet (for example a locked account before its context loads).
 */
export type OrganizationPolicySnapshot =
  | { readonly state: "personal" }
  | { readonly state: "unavailable"; readonly organizationID: string | null; readonly accountVersion: string | null }
  | {
      readonly state: "active" | "disabled"
      readonly organizationID: string
      readonly accountVersion: string
      /** Published policy revision, used to invalidate pending approvals on change. */
      readonly revision?: number
      readonly policy: KiloPermissionPolicy.MemberPolicy
      readonly flags: OrganizationPolicyFlags
      /** Whether unattended/auto-approve style work stays allowed (`unrestricted_mode` and `disable_auto_approve`). */
      readonly unrestricted: boolean
      /** When the cloud last validated this policy document. */
      readonly validatedAt?: number
      /** `min(token expiry, validatedAt + max_age_seconds)`: at or after it the snapshot no longer authorizes. */
      readonly expiresAt?: number
    }

/**
 * Stable identity of the policy a snapshot enforces, ignoring volatile validation/expiry timestamps. Consumers
 * that only care about enforcement changes (indexing) diff this instead of restarting on every validation renewal.
 */
export function organizationPolicyKey(snapshot: OrganizationPolicySnapshot): string {
  if (snapshot.state === "personal") return "personal"
  if (snapshot.state === "unavailable")
    return JSON.stringify(["unavailable", snapshot.organizationID, snapshot.accountVersion])
  return JSON.stringify([
    snapshot.state,
    snapshot.organizationID,
    snapshot.accountVersion,
    snapshot.revision ?? snapshot.policy.revision,
    snapshot.policy,
    snapshot.flags,
    snapshot.unrestricted,
  ])
}

const snapshots = new Map<string, OrganizationPolicySnapshot>()
const listeners = new Map<string, Set<(snapshot: OrganizationPolicySnapshot) => void>>()
const refreshers = new Map<string, () => Effect.Effect<void>>()

/**
 * A managed Location whose policy has not been published yet. Its organization-scoped policy is unverified until
 * the plugin certifies one, so consumers fail closed exactly as for an explicit `unavailable`.
 */
const UNSETTLED: OrganizationPolicySnapshot = { state: "unavailable", organizationID: null, accountVersion: null }

/**
 * Re-reads the live account and organization policy for a Location and settles its snapshot. A consumer that holds a
 * snapshot past `expiresAt` (codebase indexing's expiry timer) restarts against a revalidated policy instead of the
 * same expired one, so an organization that still permits its embedder keeps working. With no policy plugin for the
 * Location it answers the snapshot already published, or the fail-closed default of an unpublished managed host.
 */
export function refreshOrganizationPolicy(directory: string): Effect.Effect<OrganizationPolicySnapshot> {
  return Effect.gen(function* () {
    const refresh = refreshers.get(directory)
    if (refresh) yield* refresh()
    return organizationPolicySnapshot(directory)
  })
}

/** The policy a Location last published, or undefined while no plugin has settled one for it yet. */
export function organizationPolicyState(directory: string): OrganizationPolicySnapshot | undefined {
  return snapshots.get(directory) ?? (KiloGatewayAccounts.managed(directory) ? UNSETTLED : undefined)
}

/**
 * The organization policy a Location last settled on. A managed account host has an organization-scoped policy
 * even while its `read` hides the identity (a locked account, or one whose required organization is not selected
 * yet), so it stays unverified until the plugin publishes one; a Location with no managed host answers `personal`.
 */
export function organizationPolicySnapshot(directory: string): OrganizationPolicySnapshot {
  return snapshots.get(directory) ?? (KiloGatewayAccounts.managed(directory) ? UNSETTLED : { state: "personal" })
}

/**
 * Calls `listener` synchronously on every publication for the Location, so a consumer that read the pre-plugin
 * default (codebase indexing) restarts against the settled policy. Listeners must not throw. The returned
 * function unsubscribes; an unsubscribed listener hears nothing more.
 */
export function subscribeOrganizationPolicy(
  directory: string,
  listener: (snapshot: OrganizationPolicySnapshot) => void,
): () => void {
  const group = listeners.get(directory) ?? new Set<(snapshot: OrganizationPolicySnapshot) => void>()
  group.add(listener)
  listeners.set(directory, group)
  return () => {
    if (!group.delete(listener) || group.size > 0) return
    if (listeners.get(directory) === group) listeners.delete(directory)
  }
}

/**
 * Whether a snapshot forbids client BYOK now: unverified policy, an expired one, or `disable_client_byok`.
 * `personal` never blocks. A caller reads the live clock here instead of waiting for a publication.
 */
export function byokBlocked(snapshot: OrganizationPolicySnapshot, now = Date.now()): boolean {
  if (snapshot.state === "personal") return false
  if (snapshot.state === "unavailable") return true
  if (snapshot.expiresAt !== undefined && now >= snapshot.expiresAt) return true
  return snapshot.state === "active" && snapshot.flags.disableClientByok
}

export function flagsOf(policy: KiloPermissionPolicy.MemberPolicy): OrganizationPolicyFlags {
  const config = policy.managed ? policy.policy.client_configuration : undefined
  return {
    disableAutoApprove: config?.disable_auto_approve === true,
    disableTelemetry: config?.disable_telemetry === true,
    hideSessionDollarValues: config?.hide_session_dollar_values === true,
    disableClientByok: config?.disable_client_byok === true,
  }
}

// v2 renamed the tools the cloud policy still names by their v1 ids: the shell tool is `shell` here and `bash`
// in the policy document (its shell profiles only apply to tool `bash`), and the subagent tool is `subagent`
// here and `task` there. Every other v2 tool plugin keeps its v1 name.
const POLICY_TOOL: Readonly<Record<string, string>> = { shell: "bash", subagent: "task" }
const V2_TOOLS: Readonly<Record<string, readonly string[]>> = { bash: ["shell", "bash"], task: ["subagent", "task"] }

/** The cloud policy tool name for a v2 permission action. */
export function policyTool(action: string): string {
  return POLICY_TOOL[action] ?? action
}

/**
 * The shell profile a `shell` evaluation runs under. Tool metadata naming the shell wins; otherwise the
 * platform decides (PowerShell on Windows, a POSIX shell elsewhere), and a platform with neither is
 * `unsupported`, which the policy evaluator denies whenever a shell profile is configured.
 */
export function shellKind(event: Pick<PermissionEvaluation, "metadata">): KiloPermissionPolicy.PolicyShell["kind"] {
  const named = [event.metadata?.shell, event.metadata?.shellKind, event.metadata?.shell_kind].find(
    (value) => typeof value === "string" && value.length > 0,
  )
  if (typeof named === "string") {
    const name = named.toLowerCase()
    if (name.includes("powershell") || name.includes("pwsh")) return "powershell"
    if (name.includes("bash") || name.includes("zsh") || /(^|[/\\])sh(?:\.exe)?$/.test(name)) return "bash"
    return "unsupported"
  }
  if (process.platform === "win32") return "powershell"
  if (process.platform === "darwin" || process.platform === "linux") return "bash"
  return "unsupported"
}

/**
 * The member policy as v2 `ManagedPolicy` statements (`tool.use` deny rules), for consumers that speak that
 * seam. `ask` has no statement form, so only denies project here; the permission hook below applies the full
 * allow/ask/deny decision through `KiloPermissionPolicy.decide`. A cloud `bash`/`task` deny projects onto both
 * the v2 action (`shell`/`subagent`) and the cloud name, so no consumer spelling slips past it. A layer with a
 * valid section `decide` does not enforce yet (`shell`, `mcp_tools`, `custom_tools`) projects a wildcard deny,
 * so this seam stays as restrictive as the evaluator.
 */
export function statements(policy: KiloPermissionPolicy.MemberPolicy): ConfigPolicy.Info[] {
  if (!policy.managed) return []
  const layers = policy.policy.agent_permissions?.layers ?? []
  if (layers.some((layer) => layer.shell || layer.mcp_tools || layer.custom_tools)) {
    return [{ action: "tool.use", resource: "*", effect: "deny" }]
  }
  const deny = (tool: string, resource: string): ConfigPolicy.Info => ({
    action: "tool.use",
    resource: `${tool}:${resource}`,
    effect: "deny",
  })
  const denies = (tool: string, resources: readonly string[]) =>
    (V2_TOOLS[tool] ?? [tool]).flatMap((name) => resources.map((resource) => deny(name, resource)))
  return layers.flatMap((layer) =>
    Object.entries(layer.tools ?? {}).flatMap(([tool, rule]) => {
      if (typeof rule === "string") return rule === "deny" ? denies(tool, ["*"]) : []
      return denies(tool, [
        ...rule.rules.filter((item) => item.action === "deny").map((item) => item.pattern),
        ...(rule.fallback === "deny" ? ["*"] : []),
      ])
    }),
  )
}

const deniedMessage = "Blocked by your organization's policy"
const unavailableMessage = "Your organization's policy could not be verified, so this action is blocked."
const oneTimeMessage = "Your organization requires a one-time approval for this action."
const manualMessage = "Your organization has disabled automatic approval, so this action needs your approval."

function approvalScope(snapshot: Extract<OrganizationPolicySnapshot, { readonly state: "active" | "disabled" }>) {
  return [snapshot.organizationID, snapshot.accountVersion, snapshot.policy.organization_id, policyOs].join(":")
}

/** Apply one settled snapshot to a permission evaluation. Only ever restricts: a policy `allow` never widens a deny decided elsewhere. */
export function evaluate(snapshot: OrganizationPolicySnapshot, event: PermissionEvaluation, now = Date.now()) {
  if (snapshot.state === "personal") return
  if (snapshot.state === "unavailable" || (snapshot.expiresAt !== undefined && now >= snapshot.expiresAt)) {
    event.effect = "deny"
    event.message = unavailableMessage
    event.refusal = "organization-unavailable"
    return
  }
  if (snapshot.state === "disabled") return
  if (event.effect === "deny") return
  const tool = policyTool(event.action)
  const decision = KiloPermissionPolicy.decide(
    snapshot.policy,
    {
      tool,
      resources: event.resources,
      ...(tool === "bash"
        ? { shell: { kind: shellKind(event), commands: event.resources, uncertain: event.resources.length === 0 } }
        : {}),
    },
    Wildcard.match,
  )
  if (decision === "deny") {
    event.effect = "deny"
    event.message = deniedMessage
    event.refusal = "organization-policy"
    return
  }
  // Nobody is present to answer an `ask`: left as `ask`, the unattended rules could promote it back to `allow`,
  // so an approval-requiring policy denies outright instead of asking no one.
  if (event.unattended !== undefined && (decision === "ask" || (!snapshot.unrestricted && decision !== "allow"))) {
    event.effect = "deny"
    event.message = `Permission ${event.action} needs approval, and nobody is present to give it`
    event.refusal = "approval-required"
    return
  }
  if (decision === "ask") event.effect = "ask"
  const converted = restrictAutoApproval(event, !snapshot.unrestricted, decision === undefined)
  const cause = approvalCause(snapshot, event.effect, decision, converted)
  event.approval = {
    cause,
    human: cause !== "local",
    oneTime: cause === "organization-policy",
    revision: snapshot.revision ?? snapshot.policy.revision,
    scope: approvalScope(snapshot),
  }
  const message = approvalMessage(cause)
  if (event.effect === "ask" && message) event.message = message
}

function approvalCause(
  snapshot: Extract<OrganizationPolicySnapshot, { readonly state: "active" | "disabled" }>,
  effect: PermissionEvaluation["effect"],
  decision: "allow" | "deny" | "ask" | undefined,
  converted: boolean,
): Permission.ApprovalCause {
  if (effect !== "ask") return "local"
  if (decision === "ask") return "organization-policy"
  if (snapshot.flags.disableAutoApprove || !snapshot.unrestricted || converted) return "organization-manual"
  return "local"
}

function approvalMessage(cause: Permission.ApprovalCause) {
  if (cause === "organization-policy") return oneTimeMessage
  if (cause === "organization-manual") return manualMessage
  return undefined
}

function restrictAutoApproval(event: PermissionEvaluation, prohibited: boolean, absent: boolean) {
  if (!prohibited || event.effect !== "allow") return false
  if (event.configuredAllowed === true) return false
  if (event.configuredAllowed === false || absent) {
    event.effect = "ask"
    return true
  }
  return false
}

const policyOs =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"

const client = KiloPermissionPolicy.createPolicyClient()

/** One driver call as a settled outcome, so a throw is told apart from a legitimate empty answer. */
function attempt<A>(run: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (error) => error }).pipe(
    Effect.match({
      onFailure: (error) => ({ ok: false as const, error }),
      onSuccess: (value) => ({ ok: true as const, value }),
    }),
  )
}

const TRANSIENT_MINT: Readonly<Record<string, true>> = {
  rate_limited: true,
  account_busy: true,
}

function isTransientMint(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("transient" in error && error.transient === true) return true
  return "reason" in error && typeof error.reason === "string" && TRANSIENT_MINT[error.reason] === true
}

/**
 * Whether the issuer client context carried on the organizations answer (`context` on the CLI driver)
 * verifies a personal account: available, no locked organization, a personal account exists.
 * `undefined` when the driver carries no such context and the typed fields decide alone.
 */
function contextAllowsPersonal(orgs: ManagedOrganizations): boolean | undefined {
  if (orgs.context !== undefined) {
    const state = orgs.context.state
    return (
      state.status === "available" &&
      (state.lockedOrganizationId === undefined || state.lockedOrganizationId === null) &&
      state.lockedOrganization === undefined &&
      (state.hasPersonalAccount === undefined || state.hasPersonalAccount === true)
    )
  }
  const raw: unknown = orgs
  if (typeof raw !== "object" || raw === null || !("clientContext" in raw)) return undefined
  const context: unknown = raw.clientContext
  const state: unknown = typeof context === "object" && context !== null && "state" in context ? context.state : context
  if (typeof state !== "object" || state === null) return false
  return (
    "status" in state &&
    state.status === "available" &&
    "lockedOrganizationId" in state &&
    state.lockedOrganizationId === null &&
    "hasPersonalAccount" in state &&
    state.hasPersonalAccount === true
  )
}

export const KiloOrganizationPolicyPlugin = define<Scope.Scope>({
  id: "kilocode.gateway.organization-policy",
  effect: Effect.fn(function* (ctx) {
    const managed = yield* Effect.serviceOption(ManagedAccount)
    if (Option.isNone(managed)) return
    const account = managed.value
    const directory = ctx.location.directory
    // Background loads are forked INTO the Location's scope: a load still reading the account store when the
    // server closes is interrupted with it, so no fiber holds the keyring/lock database open (Windows EBUSY).
    const scope = yield* Scope.Scope
    const context = yield* Effect.context<never>()
    const run = (effect: Effect.Effect<void>) =>
      Effect.runForkWith(context)(effect.pipe(Effect.forkIn(scope), Effect.asVoid))
    let current: OrganizationPolicySnapshot = organizationPolicySnapshot(directory)
    let appliedByokBlocked = byokBlocked(current)
    // Fences a load still in flight when the plugin closes, so its completion never publishes into a disposed
    // Location. Serialization below means a newer load never supersedes a running one.
    let generation = 0
    let closed = false
    let loading: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const clearTimer = () => {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
    }
    // One load at a time. A later load used to bump `generation` and exit early, letting a consumer that awaited
    // it evaluate against the snapshot of the previous selection; the semaphore makes every load settle `current`
    // for the selection it read before it returns.
    const semaphore = Semaphore.makeUnsafe(1)

    const notify = (next: OrganizationPolicySnapshot) => {
      for (const listener of listeners.get(directory) ?? []) listener(next)
    }

    const scheduleRefresh = (next: OrganizationPolicySnapshot, retry = false) => {
      clearTimer()
      if (closed || (next.state !== "active" && next.state !== "disabled") || next.expiresAt === undefined) return
      const remaining = next.expiresAt - Date.now()
      const delay = retry
        ? Math.min(10_000, Math.floor(remaining / 2))
        : remaining < 4_000
          ? 0
          : remaining - Math.min(30_000, Math.max(1_000, Math.floor(remaining / 4)))
      if (delay < 1_000) return
      const scheduled = next
      timer = setTimeout(() => {
        timer = undefined
        if (!closed) run(refreshBeforeExpiry(scheduled))
      }, delay)
      timer.unref?.()
    }

    const publish = (next: OrganizationPolicySnapshot) =>
      Effect.gen(function* () {
        const changed = JSON.stringify(current) !== JSON.stringify(next)
        // The first publication is a change even when it lands on the `personal` default: a consumer that read
        // the pre-plugin default before this plugin started must restart against the settled policy.
        const first = !snapshots.has(directory)
        current = next
        snapshots.set(directory, next)
        scheduleRefresh(next)
        if (first || changed) notify(next)
        const nextBlocked = byokBlocked(next)
        // Compare against the BYOK state last applied to the provider inventory rather than the clock on the
        // previous snapshot, so a late renewal that crosses expiry and newly forbids BYOK still reloads.
        if (changed && (appliedByokBlocked !== nextBlocked || next.state === "unavailable")) {
          appliedByokBlocked = nextBlocked
          yield* ctx.provider.reload()
        }
      })
    const failClosed = (organizationID: string | null, accountVersion: string | null) =>
      publish({ state: "unavailable", organizationID, accountVersion })

    const keep = () =>
      current.state === "personal"
        ? { organizationID: null, accountVersion: null }
        : { organizationID: current.organizationID, accountVersion: current.accountVersion }
    // Safe diagnostics for a fail-closed settle: only a closed stage/reason code ever reaches the log, never
    // a token, header, secret, or identity field.
    const warn = (stage: string, reason: string) =>
      Effect.logWarning("organization policy unverified", { stage, reason })

    const deny = (stage: string, reason: string, organizationID: string | null, accountVersion: string | null) =>
      Effect.gen(function* () {
        yield* warn(stage, reason)
        yield* failClosed(organizationID, accountVersion)
      })

    type Live =
      | { readonly kind: "status_failed" }
      | { readonly kind: "org_failed"; readonly accountVersion: string }
      | { readonly kind: "signed_out"; readonly certified: boolean }
      | { readonly kind: "blocked" }
      | { readonly kind: "account"; readonly accountVersion: string; readonly organizationID: string | null }

    // One live read of (status, organization): the driver's atomic snapshot when it carries one, so status and
    // selection come from the same account generation; otherwise the paired status+organization reads, for
    // drivers (test fakes) without a snapshot.
    const readLive: Effect.Effect<Live> = Effect.gen(function* () {
      if (account.statusSnapshot) {
        const found = yield* attempt((signal) => account.statusSnapshot!(signal))
        if (!found.ok) return { kind: "status_failed" } as const
        const snap = found.value
        if (snap.state === "signed_out") return { kind: "signed_out", certified: snap.version === null }
        if (snap.state !== "signed_in") return { kind: "blocked" } as const
        return { kind: "account", accountVersion: snap.version, organizationID: snap.organizationID }
      }
      const found = yield* attempt((signal) => account.status(signal))
      if (!found.ok) return { kind: "status_failed" } as const
      const status = found.value
      if (status.state === "signed_out") return { kind: "signed_out", certified: status.version === null }
      if (status.state !== "signed_in" || status.version === undefined) return { kind: "blocked" } as const
      if (!account.organization) return { kind: "org_failed", accountVersion: status.version }
      const selected = yield* attempt(() => account.organization!())
      if (!selected.ok) return { kind: "org_failed", accountVersion: status.version }
      return { kind: "account", accountVersion: status.version, organizationID: selected.value }
    })

    // A selected personal account (`organizationID === null`) is `personal` only when the issuer context
    // verifies it: a locked, access-blocked, conflicted or org-only account fails closed until its required
    // organization is selected and that organization's policy verifies.
    const verifyPersonal = (gen: number, accountVersion: string) =>
      Effect.gen(function* () {
        if (!account.organizations)
          return yield* deny("verify_personal", "organizations_unavailable", null, accountVersion)
        const found = yield* attempt((signal) => account.organizations!(false, signal))
        if (gen !== generation) return
        if (!found.ok) return yield* deny("verify_personal", "org_read_failed", null, accountVersion)
        const orgs = found.value
        if (orgs.accountVersion !== accountVersion)
          return yield* deny("verify_personal", "account_version_mismatch", null, accountVersion)
        // The two reads disagree about the selection: trust neither and fail closed on the named organization.
        if (orgs.selectedOrganizationId)
          return yield* deny("verify_personal", "organization_selected", orgs.selectedOrganizationId, accountVersion)
        if (contextAllowsPersonal(orgs) === false)
          return yield* deny("verify_personal", "personal_not_allowed", orgs.lockedOrganizationId, accountVersion)
        if (orgs.lockedOrganizationId !== null)
          return yield* deny("verify_personal", "organization_locked", orgs.lockedOrganizationId, accountVersion)
        if (orgs.hasPersonalAccount !== true)
          return yield* deny(
            "verify_personal",
            "personal_account_unavailable",
            orgs.organizations[0]?.id ?? null,
            accountVersion,
          )
        yield* publish({ state: "personal" })
      })

    // The selection still live after an async policy read, so a token or policy minted for a superseded
    // organization/account generation is never published as the current one.
    const stillLive = (organizationID: string, accountVersion: string) =>
      Effect.gen(function* () {
        const live = yield* readLive
        return (
          live.kind === "account" && live.accountVersion === accountVersion && live.organizationID === organizationID
        )
      })

    // One verified policy read for a fenced generation: the snapshot it settles on, `unavailable` on every
    // failure to prove the token and the policy still belong to the live selection.
    type FetchOutcome = { readonly snapshot: OrganizationPolicySnapshot; readonly transient: boolean }

    const mintAndGet = (
      gen: number,
      organizationID: string,
      accountVersion: string,
      stillActive: () => boolean,
      fresh = false,
    ) =>
      Effect.gen(function* () {
        const minted = yield* attempt((signal) => account.policyToken!(signal, fresh ? { fresh: true } : undefined))
        if (gen !== generation) return { kind: "stale" as const }
        if (!minted.ok)
          return { kind: "fail" as const, reason: "mint_failed", transient: isTransientMint(minted.error) }
        const token = minted.value
        if (token.organization !== organizationID || token.accountVersion !== accountVersion)
          return { kind: "fail" as const, reason: "mint_failed", transient: false }
        if (Date.now() >= token.expiresAt)
          return { kind: "fail" as const, reason: "expired_in_transit", transient: true }
        const result = yield* Effect.promise(() =>
          client.get(
            {
              origin: token.origin,
              organization: token.organization,
              account: token.accountVersion,
              token: token.access,
              os: policyOs,
              grantVersion: token.accountVersion,
            },
            () => Promise.resolve(gen === generation && stillActive()),
            true,
          ),
        )
        if (gen !== generation) return { kind: "stale" as const }
        return { kind: "done" as const, token, result }
      })

    const fetchSnapshot = (
      gen: number,
      organizationID: string,
      accountVersion: string,
      stillActive: () => boolean,
      onAuthRefusal?: () => Effect.Effect<void>,
    ) =>
      Effect.gen(function* () {
        const blocked: OrganizationPolicySnapshot = { state: "unavailable", organizationID, accountVersion }
        const fail = (reason: string, transient = false) =>
          Effect.gen(function* () {
            yield* warn("fetch", reason)
            return { snapshot: blocked, transient } satisfies FetchOutcome
          })
        if (!account.policyToken) return yield* fail("mint_unavailable")
        let step = yield* mintAndGet(gen, organizationID, accountVersion, stillActive)
        let retried = false
        if (step.kind === "done" && step.result?.status === "unavailable" && step.result.reason === "authorization") {
          // A single-flighted request may have joined an older flight's expired bearer; fail closed immediately
          // so guards never authorize work while recovery is in flight, then force a fresh mint and retry once.
          retried = true
          if (onAuthRefusal) yield* onAuthRefusal()
          step = yield* mintAndGet(gen, organizationID, accountVersion, stillActive, true)
        }
        if (step.kind === "stale") return { snapshot: blocked, transient: false } satisfies FetchOutcome
        if (step.kind === "fail") return yield* fail(step.reason, !retried && step.transient)
        if (!(yield* stillLive(organizationID, accountVersion))) return yield* fail("still_live_failed")
        const { token, result } = step
        if (!result || result.status !== "ok")
          return yield* fail(
            result ? `policy_${result.reason}` : "policy_failed",
            !retried && result?.reason === "transport",
          )
        const policy = result.entry.policy
        const validatedAt = result.entry.validatedAt
        const expiresAt = Math.min(token.expiresAt, validatedAt + policy.max_age_seconds * 1000)
        if (Date.now() >= expiresAt) return yield* fail("expired_in_transit", !retried)
        const flags = flagsOf(policy)
        const settled: OrganizationPolicySnapshot = {
          state: policy.managed ? "active" : "disabled",
          organizationID,
          accountVersion,
          revision: policy.revision,
          policy,
          flags,
          unrestricted: KiloPermissionPolicy.unrestricted(policy) && !flags.disableAutoApprove,
          validatedAt,
          expiresAt,
        }
        return { snapshot: settled, transient: false } satisfies FetchOutcome
      })

    type SettledPolicySnapshot = Extract<OrganizationPolicySnapshot, { readonly state: "active" | "disabled" }>

    const settleRenewal = (
      gen: number,
      scheduled: SettledPolicySnapshot,
      matches: () => boolean,
      outcome: FetchOutcome,
    ) =>
      Effect.gen(function* () {
        if (closed || gen !== generation || !matches()) return
        if (outcome.snapshot.state !== "unavailable") {
          const still = yield* stillLive(scheduled.organizationID, scheduled.accountVersion)
          if (closed || gen !== generation || !matches()) return
          const valid =
            still &&
            (outcome.snapshot.state === "personal" ||
              outcome.snapshot.expiresAt === undefined ||
              Date.now() < outcome.snapshot.expiresAt)
          if (valid) yield* publish(outcome.snapshot)
          else
            yield* publish({
              state: "unavailable",
              organizationID: scheduled.organizationID,
              accountVersion: scheduled.accountVersion,
            })
          return
        }
        const expired = scheduled.expiresAt === undefined || Date.now() >= scheduled.expiresAt
        const live =
          outcome.transient && !expired && (yield* stillLive(scheduled.organizationID, scheduled.accountVersion))
        if (closed || gen !== generation || !matches()) return
        if (!live) yield* publish(outcome.snapshot)
        else scheduleRefresh(scheduled, true)
      }).pipe(semaphore.withPermits(1))

    // Runs renewal network I/O outside `semaphore` so live permission/BYOK checks against an unexpired policy
    // never block on the background fetch, then reacquires `semaphore` to re-verify identity before publishing.
    const refreshBeforeExpiry = (scheduled: SettledPolicySnapshot) =>
      Effect.gen(function* () {
        if (closed || current !== scheduled) return false
        const gen = generation
        let expected: OrganizationPolicySnapshot = scheduled
        const onAuthRefusal = () =>
          Effect.gen(function* () {
            if (closed || gen !== generation || current !== expected) return
            const blocked: OrganizationPolicySnapshot = {
              state: "unavailable",
              organizationID: scheduled.organizationID,
              accountVersion: scheduled.accountVersion,
            }
            yield* publish(blocked)
            expected = current
          }).pipe(semaphore.withPermits(1))
        const outcome = yield* fetchSnapshot(
          gen,
          scheduled.organizationID,
          scheduled.accountVersion,
          () => !closed && current === expected,
          onAuthRefusal,
        )
        yield* settleRenewal(gen, scheduled, () => current === expected, outcome)
        // Only a freshly published managed snapshot proves the policy is still verifiable for approval commit.
        return current !== scheduled && (current.state === "active" || current.state === "disabled")
      }).pipe(Effect.catchCause(() => Effect.succeed(false)))

    const loadPolicy = (gen: number, organizationID: string, accountVersion: string) =>
      Effect.gen(function* () {
        const fresh =
          (current.state === "active" || current.state === "disabled") &&
          current.organizationID === organizationID &&
          current.accountVersion === accountVersion &&
          (current.expiresAt === undefined || Date.now() < current.expiresAt)
        // `unavailable` never short-circuits: every load may retry it. A verified snapshot serves until expiry.
        if (fresh) return
        const key = `${organizationID}:${accountVersion}`
        if (loading === key) return
        loading = key
        // Fail closed from the moment the organization is known until its policy verifies.
        yield* failClosed(organizationID, accountVersion)
        const outcome = yield* fetchSnapshot(gen, organizationID, accountVersion, () => loading === key)
        if (gen !== generation) return
        loading = undefined
        yield* publish(outcome.snapshot)
      })

    const load = Effect.gen(function* () {
      if (closed) return
      const gen = generation
      loading = undefined
      const live = yield* readLive
      if (gen !== generation || closed) return
      // `certified` is the driver's `version: null` empty durable store, so this is an explicit sign-out. An
      // indeterminate read (`version: undefined`: a handle exists but the durable read failed) keeps the
      // previous snapshot's fail-closed state instead of lifting every organization restriction.
      if (live.kind === "signed_out")
        return live.certified
          ? yield* publish({ state: "personal" })
          : yield* deny("load", "sign_out_uncertified", keep().organizationID, keep().accountVersion)
      if (live.kind === "status_failed")
        return yield* deny("load", "status_failed", keep().organizationID, keep().accountVersion)
      if (live.kind === "blocked")
        return yield* deny("load", "status_not_signed_in", keep().organizationID, keep().accountVersion)
      if (live.kind === "org_failed") return yield* deny("load", "org_read_failed", null, live.accountVersion)
      if (live.organizationID === null) return yield* verifyPersonal(gen, live.accountVersion)
      yield* loadPolicy(gen, live.organizationID, live.accountVersion)
    }).pipe(
      Effect.catchCause(() => Effect.void),
      semaphore.withPermits(1),
    )

    // Registered before the first load so a concurrent `refreshOrganizationPolicy` call during this plugin's
    // initial load awaits the serialized load instead of missing the refresher and reading the pre-plugin default.
    const refresh = () => load
    refreshers.set(directory, refresh)
    // The finalizer is installed before the first cancellable load: an activation interrupted mid-load must not
    // leak the refresher, or a snapshot the load published, for the Location.
    let unsubscribe: (() => void) | undefined
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true
        generation++
        loading = undefined
        clearTimer()
        unsubscribe?.()
        if (refreshers.get(directory) === refresh) refreshers.delete(directory)
        if (snapshots.get(directory) === current) snapshots.delete(directory)
      }),
    )
    // While policy is unverified (`unavailable` or expired) or `disable_client_byok` applies, only the Kilo
    // Gateway may serve inference (v1 `managed-inference.ts`): every non-Kilo provider leaves the inventory,
    // and `publish` reloads providers synchronously on every state change so none can serve in between.
    yield* ctx.provider.transform((editor) => {
      const blocked = byokBlocked(current)
      appliedByokBlocked = blocked
      if (!blocked) return
      for (const record of editor.list()) {
        if (record.provider.id !== "kilo") editor.remove(record.provider.id)
      }
    })

    yield* ctx.permission.hook("evaluate", (event) =>
      Effect.gen(function* () {
        // Refresh a stale generation before deciding, so a switch that settled without a config event still
        // binds this evaluation to the organization now selected.
        const prior = current
        yield* load
        // Revalidation before committing an approval must observe a policy revision published since the prompt
        // opened, even while the cached snapshot is still within its freshness window.
        if (event.revalidate && current === prior && (current.state === "active" || current.state === "disabled")) {
          const fresh = yield* refreshBeforeExpiry(current)
          if (!fresh) {
            event.effect = "deny"
            event.message = unavailableMessage
            event.refusal = "organization-unavailable"
            return
          }
        }
        evaluate(current, event)
      }),
    )

    // Enforce the same restriction at model dispatch, not only in the provider inventory: a request already
    // built (or a provider a config reload re-added) must not reach a non-Kilo provider while the policy forbids
    // client BYOK. A managed Kilo request stays exempt — it is the policy's own transport. Every non-Kilo request
    // rereads the live account and selection first: an out-of-process `kilo account select-organization` writes the
    // shared store without an in-process event, so the cached snapshot can still allow BYOK.
    yield* ctx.session.hook("model.request", (event) =>
      Effect.gen(function* () {
        if (event.model.providerID === "kilo") return
        yield* load
        if (!byokBlocked(current)) return
        // Remove the stale providers before this request fails, so the next inventory read reflects the policy.
        yield* ctx.provider.reload()
        return yield* Effect.die(new Error(unavailableMessage))
      }),
    )

    // Register the stateless send guard before the initial policy load so no non-Kilo Generate.* request
    // dispatches unguarded while startup I/O is still in flight.
    const unregister = ManagedGatewaySend.registerGuard({ directory, workspaceID: ctx.location.workspaceID }, () =>
      Effect.gen(function* () {
        yield* load
        if (byokBlocked(current)) return yield* Effect.fail(new Error(unavailableMessage))
      }),
    )
    yield* Effect.addFinalizer(() => Effect.sync(unregister))

    yield* load
    unsubscribe = KiloGatewayAccounts.subscribe(directory, () => run(load))
    yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
      Stream.runForEach(() => load),
      Effect.ignore,
      Effect.forkScoped,
    )
  }),
})
