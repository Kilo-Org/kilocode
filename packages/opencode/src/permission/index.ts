import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder" // kilocode_change
import { ConfigPermissionV1 } from "@opencode-ai/core/v1/config/permission"
import * as Config from "@/config/config" // kilocode_change
import { InstanceState } from "@/effect/instance-state"
import { Wildcard } from "@opencode-ai/core/util/wildcard"
import { Deferred, Effect, Layer, Context } from "effect"
import os from "os"
import z from "zod" // kilocode_change
import { zod } from "@opencode-ai/core/effect-zod" // kilocode_change
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { PermissionV2 } from "@opencode-ai/core/permission" // kilocode_change - shared file-path case rule
import { Database } from "@opencode-ai/core/database/database" // kilocode_change
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionID } from "@/session/schema" // kilocode_change - used by AllowEverythingInput
// kilocode_change start
import { ConfigProtection } from "@/kilocode/permission/config-paths"
import { reconcile } from "@/kilocode/permission/approval"
import { KiloHeadless } from "@/kilocode/permission/headless"
import { drainCovered } from "@/kilocode/permission/drain"
import { ReadPermission } from "@/kilocode/permission/read"
import { AgentManagerPermission } from "@/kilocode/permission/agent-manager" // kilocode_change
import { ExternalDirectoryPermission } from "@/kilocode/permission/external-directory"
import { Auth } from "@/auth"
import * as Managed from "@/kilocode/permission/managed"
import { resolve as resolvePolicy } from "@/kilocode/permission/managed-context"
// kilocode_change end

export const Event = PermissionV1.Event
// kilocode_change start - upstream moved these types into PermissionV1; re-export them here so existing
// Kilo callers that import off `Permission.*` keep working without a repo-wide rewrite
export const Rule = PermissionV1.Rule
export type Rule = PermissionV1.Rule
export const Ruleset = PermissionV1.Ruleset
export type Ruleset = PermissionV1.Ruleset
export const Action = PermissionV1.Action
export type Action = PermissionV1.Action
export const Request = PermissionV1.Request
export type Request = PermissionV1.Request
export const Reply = PermissionV1.Reply
export type Reply = PermissionV1.Reply
export const RejectedError = PermissionV1.RejectedError
export type RejectedError = PermissionV1.RejectedError
export const CorrectedError = PermissionV1.CorrectedError
export type CorrectedError = PermissionV1.CorrectedError
export const DeniedError = PermissionV1.DeniedError
export type DeniedError = PermissionV1.DeniedError
export const NotFoundError = PermissionV1.NotFoundError
export type NotFoundError = PermissionV1.NotFoundError
export type Error = PermissionV1.Error | Managed.Refused
export const ReplyInput = PermissionV1.ReplyInput
export type ReplyInput = PermissionV1.ReplyInput
// Kilo extends upstream's AskInput with an optional hardRuleset (consumed by drain + session/prompt)
export type AskInput = Omit<PermissionV1.AskInput, "managed"> &
  Managed.Check & {
    hardRuleset?: PermissionV1.Ruleset
    reload?: () => Effect.Effect<{ ruleset: PermissionV1.Ruleset; hardRuleset?: PermissionV1.Ruleset }, Managed.Refused>
  }
// kilocode_change end

// kilocode_change start
export const SaveAlwaysRulesInput = z.object({
  requestID: zod(PermissionV1.ID),
  approvedAlways: z.string().array().optional(),
  deniedAlways: z.string().array().optional(),
  // Patterns whose saved rule the user cleared, so their config entry is deleted.
  removedAlways: z.string().array().optional(),
})

export const AllowEverythingInput = z.object({
  enable: z.boolean(),
  requestID: zod(PermissionV1.ID).optional(),
  sessionID: zod(SessionID).optional(),
})
// kilocode_change end

// kilocode_change start - describe why a call was allowed so clients can explain auto-approval
export interface AskOutcome {
  /** true when the user was prompted and replied; false when a rule auto-approved. */
  manual: boolean
  /** The winning rule (carries an optional `source` marker set at ruleset-build time). */
  rule?: Rule
  recheck?: () => Effect.Effect<void, Managed.Refused>
  enforced?: boolean
}
// kilocode_change end

export interface Interface {
  readonly ask: (input: AskInput) => Effect.Effect<AskOutcome, Error> // kilocode_change - was Effect<void>; returns the decision
  readonly reply: (input: ReplyInput) => Effect.Effect<boolean, NotFoundError> // kilocode_change - false leaves the ask pending
  readonly list: () => Effect.Effect<ReadonlyArray<Request>>
  // kilocode_change start
  readonly saveAlwaysRules: (input: z.infer<typeof SaveAlwaysRulesInput>) => Effect.Effect<boolean, NotFoundError>
  readonly allowEverything: (
    input: z.infer<typeof AllowEverythingInput>,
    persist?: Effect.Effect<void>,
  ) => Effect.Effect<boolean>
  readonly pending: (id: string) => Effect.Effect<Request | undefined>
  readonly managedState: () => Effect.Effect<PermissionV1.ManagedState>
  readonly unattended: (input: Managed.Check) => Effect.Effect<boolean, Managed.Refused>
  readonly authorizationScope: () => Effect.Effect<string>
  readonly canEnableUnrestricted: () => Effect.Effect<boolean>
  // kilocode_change end
}

interface PendingEntry {
  info: Request
  // kilocode_change start
  ruleset: Ruleset
  hardRuleset?: Ruleset
  saved?: boolean
  check: () => Effect.Effect<
    { stamp: string; approval: PermissionV1.RequestApproval; always: readonly string[] },
    Managed.Refused
  >
  pin: { stamp: string; scope: string }
  // kilocode_change end
  deferred: Deferred.Deferred<void, RejectedError | CorrectedError | Managed.Refused> // kilocode_change
}

interface State {
  pending: Map<PermissionV1.ID, PendingEntry>
  approved: Rule[]
  session: Record<string, Ruleset> // kilocode_change
}

export function evaluate(permission: string, pattern: string, ...rulesets: PermissionV1.Ruleset[]): PermissionV1.Rule {
  // kilocode_change start - file-path rules follow the volume's case rules on macOS
  const fold = PermissionV2.ignoresCase(permission)
  return (
    rulesets
      .flat()
      .findLast(
        (rule) => Wildcard.match(permission, rule.permission) && Wildcard.match(pattern, rule.pattern, fold),
      ) ?? {
      action: "ask",
      permission,
      pattern: "*",
    }
  )
  // kilocode_change end
}

// kilocode_change start
export function resolve(permission: string, pattern: string, ruleset: Ruleset, ...overrides: Ruleset[]): Rule {
  const evalFn =
    permission === "external_directory"
      ? (permission: string, pattern: string, ...sets: Ruleset[]) =>
          ExternalDirectoryPermission.evaluate(permission, pattern, ...sets)
      : evaluate
  const base = AgentManagerPermission.harden(
    permission,
    pattern,
    ReadPermission.harden(permission, pattern, evalFn(permission, pattern, ruleset)),
  ) // kilocode_change
  const saved = AgentManagerPermission.harden(permission, pattern, evalFn(permission, pattern, ...overrides)) // kilocode_change
  if (base.action === "deny") return base
  if (saved.action === "deny") return saved
  if (base.action === "ask") {
    // kilocode_change - compare saved coverage the way the rules matched this request
    if (saved.action === "allow" && Wildcard.match(saved.pattern, base.pattern, PermissionV2.ignoresCase(permission)))
      return saved
    return base
  }
  if (saved.action === "allow") return saved
  return base
}

function veto(permission: string, pattern: string, ruleset?: Ruleset) {
  if (!ruleset) return false
  return ExternalDirectoryPermission.evaluate(permission, pattern, ruleset).action === "deny"
}

function subset(permission: string, ruleset: Ruleset) {
  return ruleset.filter((rule) => Wildcard.match(permission, rule.permission))
}

function covered(entry: PendingEntry, approved: Ruleset, local: Ruleset) {
  if (ConfigProtection.isRequest(entry.info)) return false
  if (entry.info.metadata?.["skillShell"] === true) return false // kilocode_change - skill batch needs an explicit reply
  if (entry.info.metadata?.["sandboxEscalation"] === true) return false // kilocode_change - host access needs an explicit reply
  return entry.info.patterns.every((pattern) => {
    if (veto(entry.info.permission, pattern, entry.hardRuleset)) return false
    return resolve(entry.info.permission, pattern, entry.ruleset, approved, local).action === "allow"
  })
}
// kilocode_change end

export class Service extends Context.Service<Service, Interface>()("@opencode/Permission") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const config = yield* Config.Service // kilocode_change
    const database = yield* Database.Service // kilocode_change
    const auth = yield* Auth.Service // kilocode_change
    const state = yield* InstanceState.make<State>(
      Effect.fn("Permission.state")(function* (ctx) {
        void ctx
        const state = {
          pending: new Map<PermissionV1.ID, PendingEntry>(),
          approved: [] as Rule[], // kilocode_change - upstream dropped DB-seeded approvals; Kilo persists via config.updateGlobal
          session: {} as Record<string, Ruleset>, // kilocode_change
        }

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            for (const item of state.pending.values()) {
              yield* Deferred.fail(item.deferred, new PermissionV1.RejectedError())
            }
            state.pending.clear()
          }),
        )

        return state
      }),
    )

    // kilocode_change start
    const policy = (mode: "cached" | "reload" = "cached") => resolvePolicy(auth, config, undefined, mode)
    const managedState = () => policy().pipe(Effect.map(Managed.publicState))
    const authorizationScope = () => policy().pipe(Effect.map(Managed.scope))
    const canEnableUnrestricted = () =>
      managedState().pipe(
        Effect.map((state) => state.status !== "unavailable" && (state.status !== "active" || state.unrestricted)),
      )

    const authorize = (request: Managed.Check, mode: "cached" | "reload" = "cached") =>
      Managed.authorize(request, policy(mode), () =>
        config.mdmPermissions(request.agent).pipe(Effect.map((layers) => layers.map(fromConfig))),
      )
    // kilocode_change end

    const ask = Effect.fn("Permission.ask")(function* (input: AskInput) {
      const { approved, pending } = yield* InstanceState.get(state)
      // kilocode_change start
      const { ruleset, hardRuleset, reload, ...request } = input
      const s = yield* InstanceState.get(state)
      const local = s.session[request.sessionID] ?? []
      const initial = yield* authorize(request)
      const pin = { stamp: Managed.stamp(initial.state), scope: Managed.scope(initial.state) }
      const localRule = (permission: string, pattern: string, rules: Ruleset, session: Ruleset, manual: boolean) =>
        manual
          ? resolve(
              permission,
              pattern,
              Managed.independent(rules),
              approved.filter((rule) => rule.action === "deny"),
            )
          : resolve(permission, pattern, rules, approved, session)
      const combined = (pattern: string, rules: Ruleset, session: Ruleset, policy: typeof initial, hard?: Ruleset) => {
        const base = localRule(request.permission, pattern, rules, session, policy.manual)
        if (!policy.operation || base.action === "deny") return base
        if (veto(policy.operation, pattern, hard))
          return { permission: policy.operation, pattern, action: "deny" as const }
        const exact = localRule(policy.operation, pattern, rules, session, policy.manual)
        return exact.action === "allow" ? base : exact
      }
      // kilocode_change start - protect config access while honoring explicit global skill trust
      const isProtected = ConfigProtection.isRequest(request)
      const skill = ConfigProtection.globalSkillPattern(request)
      const blocked =
        (isProtected && skill === undefined) || request.metadata?.[ConfigProtection.DISABLE_ALWAYS_KEY] === true
      // kilocode_change end
      const check = Effect.fnUntraced(function* (approvedOnce?: boolean, mode: "cached" | "reload" = "cached") {
        const next = yield* authorize(request, mode)
        const stamp = Managed.stamp(next.state)
        if (Managed.scope(next.state) !== pin.scope || (approvedOnce !== undefined && stamp !== pin.stamp)) {
          return yield* Managed.refusal("changed")
        }
        // kilocode_change start
        const proposal = Managed.approval(next.state, next, blocked)
        const result = {
          stamp,
          approval: proposal,
          always: proposal.capabilities.always ? (skill ? [skill] : request.always) : [],
        }
        // kilocode_change end
        if (approvedOnce === false && next.ask) return yield* Managed.refusal("changed")
        if (next.state.status !== "active" || (request.managedFallback && !next.enforced)) return result
        const latest = reload ? yield* reload() : { ruleset, hardRuleset }
        for (const pattern of request.patterns) {
          const rule = combined(pattern, latest.ruleset, s.session[request.sessionID] ?? [], next, latest.hardRuleset)
          if (veto(request.permission, pattern, latest.hardRuleset) || rule.action === "deny")
            return yield* Managed.refusal("changed")
          if (approvedOnce === false && rule.action === "ask" && !request.managedOnly)
            return yield* Managed.refusal("changed")
        }
        return result
      })
      // kilocode_change end
      if (request.managedFallback && !initial.enforced)
        return { manual: false, recheck: () => Effect.asVoid(check(false)) } // kilocode_change
      let needsAsk = initial.ask // kilocode_change
      let approvedRule: Rule | undefined // kilocode_change - remember the rule that auto-approved

      // kilocode_change start - protect config access while honoring explicit global skill trust
      const trusted =
        skill && !initial.manual
          ? (() => {
              const rule = ExternalDirectoryPermission.evaluate(request.permission, skill, approved)
              return rule.action === "allow" && rule.pattern === skill
            })() ||
            (yield* config.getGlobal().pipe(
              Effect.map((global) => fromConfig(global.permission ?? {})),
              Effect.map((rules) => {
                const rule = ExternalDirectoryPermission.evaluate(request.permission, skill, rules)
                return rule.action === "allow" && rule.pattern === skill
              }),
              Effect.catch(() => Effect.succeed(false)),
            ))
          : false
      // kilocode_change end

      const forceAsk = request.metadata?.["skillShell"] === true || request.metadata?.["sandboxEscalation"] === true // kilocode_change
      for (const pattern of request.managedOnly && initial.state.status !== "active" ? [] : request.patterns) {
        // kilocode_change
        const rule = combined(pattern, ruleset, local, initial, hardRuleset) // kilocode_change
        yield* Effect.logInfo("evaluated", { permission: request.permission, pattern, action: rule })
        // kilocode_change start — saved/session approvals cannot override hard Ask/Plan denials
        if (veto(request.permission, pattern, hardRuleset)) {
          return yield* new DeniedError({ ruleset: subset(request.permission, hardRuleset ?? []) })
        }
        // kilocode_change end
        if (rule.action === "deny") {
          // kilocode_change - carry the deciding rule (not just the permission subset) for provenance
          return yield* new DeniedError({ ruleset: rule })
        }
        if (request.managedOnly) continue // kilocode_change - explicitly selected agents skip legacy prompts, not denials
        // kilocode_change start - skill shell forces a prompt instead of honoring an allow/auto-approve rule
        if (forceAsk) {
          needsAsk = true
          continue
        }
        // kilocode_change end
        // kilocode_change start - override "allow" to "ask" for protected config paths
        if (rule.action === "allow" && (!isProtected || trusted)) {
          approvedRule = rule // remember the winning rule so callers can explain the auto-approval
          continue
        }
        // kilocode_change end
        needsAsk = true
      }

      if (!needsAsk)
        return {
          manual: false,
          rule: approvedRule,
          ...(initial.enforced ? { enforced: true } : {}),
          ...(reload || initial.state.status !== "personal" ? { recheck: () => Effect.asVoid(check(false)) } : {}),
        } // kilocode_change

      // kilocode_change start - headless subagent asks fail instead of queuing for a reply that never comes (#11903)
      const proposal = Managed.approval(initial.state, initial, blocked)
      const revision = proposal.revalidation?.revision
      if (yield* KiloHeadless.denies(request.sessionID).pipe(Effect.provideService(Database.Service, database))) {
        if (revision !== undefined) return yield* Managed.refusal("interactive-required", request.permission)
        return yield* new DeniedError({ ruleset: subset(request.permission, ruleset) })
      }
      // kilocode_change end

      const id = request.id ?? PermissionV1.ID.ascending()
      const info: PermissionV1.Request = {
        id,
        sessionID: request.sessionID,
        permission: request.permission,
        patterns: request.patterns,
        // kilocode_change start - disable persistence for protected config paths outside one exact global skill
        metadata: {
          ...request.metadata,
          ...(skill ? { rules: [skill] } : {}),
          ...(!proposal.capabilities.always ? { [ConfigProtection.DISABLE_ALWAYS_KEY]: true } : {}),
          ...(isProtected && skill === undefined
            ? { [ConfigProtection.DISABLE_ALWAYS_KEY]: true, [ConfigProtection.CONFIG_PROTECTED_KEY]: true }
            : {}),
        },
        // kilocode_change end
        always: proposal.capabilities.always ? (skill ? [skill] : request.always) : [], // kilocode_change
        ...(!proposal.capabilities.automatic && revision !== undefined ? { managed: { revision } } : {}), // kilocode_change
        approval: proposal, // kilocode_change
        tool: request.tool,
      }
      yield* Effect.logInfo("asking", { id, permission: info.permission, patterns: info.patterns })

      const deferred = yield* Deferred.make<void, RejectedError | CorrectedError | Managed.Refused>() // kilocode_change
      pending.set(id, { info, ruleset, hardRuleset, deferred, check, pin }) // kilocode_change
      yield* events.publish(Event.Asked, info) // kilocode_change - was bus.publish
      // kilocode_change start - was `return yield* Effect.ensuring(...)`; report the manual decision to callers
      yield* Effect.ensuring(
        Deferred.await(deferred),
        Effect.sync(() => {
          pending.delete(id)
        }),
      )
      yield* check(true, "reload")
      return {
        manual: true,
        ...(initial.enforced ? { enforced: true } : {}),
        ...(reload || initial.state.status !== "personal" ? { recheck: () => Effect.asVoid(check(true)) } : {}),
      }
      // kilocode_change end
    })

    // kilocode_change start
    const same = (left?: PermissionV1.RequestApproval, right?: PermissionV1.RequestApproval) =>
      left !== undefined &&
      right !== undefined &&
      left.provenance === right.provenance &&
      left.capabilities.always === right.capabilities.always &&
      left.capabilities.automatic === right.capabilities.automatic &&
      left.revalidation?.revision === right.revalidation?.revision

    const automatic = (status: string | { approval: PermissionV1.RequestApproval }) =>
      typeof status === "object" && status.approval.capabilities.automatic

    const persistent = (status: string | { approval: PermissionV1.RequestApproval }) =>
      typeof status === "object" && status.approval.capabilities.always

    const local = (status: string | { approval: PermissionV1.RequestApproval }) =>
      typeof status === "object" && status.approval.provenance === "local"

    const current = Effect.fn("Permission.pendingAuthorization")(function* (
      pending: State["pending"],
      entry: PendingEntry,
    ) {
      const check = yield* entry.check().pipe(Effect.result)
      if (pending.get(entry.info.id) !== entry) return "gone" as const
      if (check._tag === "Success") {
        const next = check.success
        const stored = entry.info.approval
        const changed = !same(stored, next.approval)
        if (changed && stored?.revalidation === undefined && next.approval.revalidation !== undefined) {
          entry.pin.stamp = next.stamp
          entry.info = reconcile(entry.info, next)
          yield* events.publish(Event.Asked, entry.info)
          return "updated" as const
        }
        if (next.stamp === entry.pin.stamp) {
          if (changed) {
            entry.info = reconcile(entry.info, next)
            yield* events.publish(Event.Asked, entry.info)
            return "updated" as const
          }
          return { approval: next.approval }
        }
      }
      pending.delete(entry.info.id)
      yield* events.publish(Event.Replied, {
        sessionID: entry.info.sessionID,
        requestID: entry.info.id,
        reply: "reject",
      })
      yield* Deferred.fail(entry.deferred, check._tag === "Failure" ? check.failure : Managed.refusal("changed"))
      return "gone" as const
    })
    // kilocode_change end

    const reply = Effect.fn("Permission.reply")(function* (input: PermissionV1.ReplyInput) {
      const { approved, pending } = yield* InstanceState.get(state)
      const existing = pending.get(input.requestID)
      if (!existing) return yield* new PermissionV1.NotFoundError({ requestID: input.requestID })

      // kilocode_change start - skill-shell batches must be answered by a human; ignore machine approvals
      if (input.reply !== "reject") {
        if (
          input.reply === "always" &&
          existing.info.permission === "*" &&
          existing.info.always.includes("*") &&
          !(yield* canEnableUnrestricted())
        )
          return false
        const approval = yield* current(pending, existing)
        if (approval === "gone") return true
        if (approval === "updated") return false
        if (input.reply === "always" && !persistent(approval) && !(local(approval) && automatic(approval))) {
          yield* Effect.logWarning("Managed permission requires a one-time reply", { id: input.requestID })
          return false
        }
        if (!automatic(approval) && input.interactive !== true) {
          yield* Effect.logWarning("Managed permission requires an interactive human reply", { id: input.requestID })
          return false
        }
      }
      // (auto-approve/YOLO clients omit `interactive`) so the prompt stays pending for a real decision.
      // Log rather than fail silently: a genuine human client sets `interactive`, so a refused reply here
      // means an auto-approver tried to answer — the request intentionally stays pending for a human.
      if (
        (existing.info.metadata?.["skillShell"] === true || existing.info.metadata?.["sandboxEscalation"] === true) &&
        input.reply !== "reject" &&
        input.interactive !== true
      ) {
        yield* Effect.logWarning("sensitive permission approval refused: requires an interactive human reply", {
          id: input.requestID,
        })
        return false
      }
      // kilocode_change end

      if (pending.get(input.requestID) !== existing) return true // kilocode_change
      pending.delete(input.requestID)
      yield* events.publish(Event.Replied, {
        sessionID: existing.info.sessionID,
        requestID: existing.info.id,
        reply: input.reply,
      })

      if (input.reply === "reject") {
        yield* Deferred.fail(
          existing.deferred,
          input.message
            ? new PermissionV1.CorrectedError({ feedback: input.message })
            : new PermissionV1.RejectedError(),
        )

        for (const [id, item] of pending.entries()) {
          if (item.info.sessionID !== existing.info.sessionID) continue
          pending.delete(id)
          yield* events.publish(Event.Replied, {
            sessionID: item.info.sessionID,
            requestID: item.info.id,
            reply: "reject",
          })
          yield* Deferred.fail(item.deferred, new PermissionV1.RejectedError())
        }
        return true // kilocode_change
      }

      yield* Deferred.succeed(existing.deferred, undefined)
      if (input.reply === "once") return true // kilocode_change

      // kilocode_change start - downgrade "always" to "once" for protected config paths
      if (ConfigProtection.isRequest(existing.info) && !ConfigProtection.isGlobalSkillRequest(existing.info))
        return true
      // kilocode_change end

      for (const pattern of existing.info.always) {
        // kilocode_change start — saveAlwaysRules may have already persisted selected always-rules
        if (!existing.saved) {
          approved.push({
            permission: existing.info.permission,
            pattern,
            action: "allow",
          })
        }
      }

      yield* drainCovered(
        pending,
        approved,
        (data) => Effect.asVoid(events.publish(Event.Replied, data)),
        (entry) => current(pending, entry).pipe(Effect.map(automatic)),
      ) // kilocode_change - drain publishes replies through the same EventV2Bridge channel

      if (!existing.saved) {
        const alwaysRules: Ruleset = existing.info.always.map((pattern) => ({
          permission: existing.info.permission,
          pattern,
          action: "allow" as const,
        }))
        if (alwaysRules.length > 0) {
          yield* config.updateGlobal({ permission: toConfig(alwaysRules) }, { dispose: false })
        }
      }
      return true
      // kilocode_change end
    })

    const list = Effect.fn("Permission.list")(function* () {
      const pending = (yield* InstanceState.get(state)).pending
      // kilocode_change start - recovered asks must carry their current capability
      for (const entry of Array.from(pending.values())) yield* current(pending, entry)
      // kilocode_change end
      return Array.from(pending.values(), (item) => item.info)
    })

    // kilocode_change start
    const saveAlwaysRules = Effect.fn("Permission.saveAlwaysRules")(function* (
      input: z.infer<typeof SaveAlwaysRulesInput>,
    ) {
      const s = yield* InstanceState.get(state)
      const existing = s.pending.get(input.requestID)
      if (!existing) return yield* new NotFoundError({ requestID: input.requestID })
      if (
        existing.info.permission === "*" &&
        input.approvedAlways?.includes("*") &&
        !(yield* canEnableUnrestricted())
      ) {
        return false
      }
      if (!persistent(yield* current(s.pending, existing))) return false

      if (ConfigProtection.isRequest(existing.info) && !ConfigProtection.isGlobalSkillRequest(existing.info))
        return false

      const skill = ConfigProtection.globalSkillPattern(existing.info)
      const validRules = new Set(
        skill ? [skill] : [...((existing.info.metadata?.rules as string[] | undefined) ?? []), ...existing.info.always],
      )
      const permission = existing.info.permission

      const approvedSet = new Set(input.approvedAlways ?? [])
      const deniedSet = new Set(input.deniedAlways ?? [])
      const removedSet = new Set(input.removedAlways ?? [])
      const newRules: Rule[] = []
      for (const pattern of validRules) {
        if (approvedSet.has(pattern)) newRules.push({ permission, pattern, action: "allow" })
        if (deniedSet.has(pattern)) newRules.push({ permission, pattern, action: "deny" })
      }
      // A cleared pattern deletes its config entry. An explicit approval or denial
      // for the same pattern in this response always wins over the deletion.
      const removed = [...removedSet].filter(
        (pattern) =>
          validRules.has(pattern) &&
          !approvedSet.has(pattern) &&
          !deniedSet.has(pattern) &&
          (!SCALAR_ONLY_PERMISSIONS.has(permission) || pattern === "*"),
      )
      s.approved.push(...newRules)
      existing.saved = true

      if (removed.length > 0) {
        // The running instance resolves against its in-memory approvals as well as
        // config, so drop the removed rules here and the next matching call is
        // evaluated against the new state.
        const drop = new Set(removed)
        s.approved.splice(
          0,
          s.approved.length,
          ...s.approved.filter((rule) => !(rule.permission === permission && drop.has(rule.pattern))),
        )
      }

      if (newRules.length > 0 || removed.length > 0) {
        // Start from what the additions can express, so a rule `toConfig` leaves out (a
        // scalar-only permission with a concrete pattern) writes no entry, as before.
        // Removals then add their delete sentinels.
        const patch = toConfig(newRules)
        if (removed.length > 0) {
          if (SCALAR_ONLY_PERMISSIONS.has(permission)) patch[permission] = null
          else {
            const current = patch[permission]
            const base: Record<string, ConfigPermissionV1.Action> =
              current === undefined ? {} : typeof current === "string" ? { "*": current } : { ...current }
            for (const pattern of removed) base[pattern] = null
            // The patch only names the rows this prompt can change. Leaving the tool
            // entry in place keeps every other saved pattern, and an entry that ends
            // up holding only sentinels is inert: rule resolution ignores them.
            patch[permission] = base
          }
        }
        if (Object.keys(patch).length > 0) {
          yield* config.updateGlobal({ permission: patch }, { dispose: false })
        }
      }

      // kilocode_change - drain publishes replies through the same EventV2Bridge channel (was DeniedError)
      yield* drainCovered(
        s.pending,
        s.approved,
        (data) => Effect.asVoid(events.publish(Event.Replied, data)),
        (entry) => current(s.pending, entry).pipe(Effect.map(automatic)),
        input.requestID,
      )
      return true
    })

    const allowEverything = Effect.fn("Permission.allowEverything")(function* (
      input: z.infer<typeof AllowEverythingInput>,
      persist?: Effect.Effect<void>,
    ) {
      const s = yield* InstanceState.get(state)

      if (input.enable && !(yield* canEnableUnrestricted())) return false
      if (persist) yield* persist
      if (!input.enable) {
        if (input.sessionID) {
          delete s.session[input.sessionID]
          return true
        }
        const idx = s.approved.findLastIndex((r) => r.permission === "*" && r.pattern === "*" && r.action === "allow")
        if (idx >= 0) s.approved.splice(idx, 1)
        return true
      }

      const rule = { permission: "*", pattern: "*", action: "allow" } as const
      if (input.sessionID) s.session[input.sessionID] = [rule]
      else s.approved.push(rule)

      if (input.requestID) {
        const entry = s.pending.get(input.requestID)
        const ok = entry ? covered(entry, s.approved, s.session[entry.info.sessionID] ?? []) : false
        if (
          entry &&
          ok &&
          (!input.sessionID || entry.info.sessionID === input.sessionID) &&
          automatic(yield* current(s.pending, entry))
        ) {
          s.pending.delete(input.requestID)
          yield* events.publish(Event.Replied, {
            sessionID: entry.info.sessionID,
            requestID: entry.info.id,
            reply: "once",
          })
          yield* Deferred.succeed(entry.deferred, undefined)
        }
      }

      for (const [id, entry] of s.pending) {
        if (input.sessionID && entry.info.sessionID !== input.sessionID) continue
        if (!covered(entry, s.approved, s.session[entry.info.sessionID] ?? [])) continue
        if (!automatic(yield* current(s.pending, entry))) continue
        s.pending.delete(id)
        yield* events.publish(Event.Replied, {
          sessionID: entry.info.sessionID,
          requestID: entry.info.id,
          reply: "once",
        })
        yield* Deferred.succeed(entry.deferred, undefined)
      }
      return true
    })

    const pending = Effect.fn("Permission.pending")(function* (id: string) {
      const s = yield* InstanceState.get(state)
      const key = PermissionV1.ID.make(id)
      const entry = s.pending.get(key)
      if (entry) yield* current(s.pending, entry)
      return s.pending.get(key)?.info
    })
    // kilocode_change end

    return Service.of({
      ask,
      reply,
      list,
      saveAlwaysRules,
      allowEverything,
      pending,
      managedState,
      // kilocode_change start
      unattended: (input) =>
        Effect.gen(function* () {
          const result = yield* authorize(input).pipe(
            Effect.catch((err) =>
              err.reason === "denied" && err.denial ? Effect.fail(err) : Effect.succeed(undefined),
            ),
          )
          if (!result || result.ask || result.manual) return false
          const cfg = yield* config.get()
          const rules: Ruleset[] = [fromConfig(cfg.permission ?? {})]
          for (const value of [...Object.values(cfg.agent ?? {}), ...Object.values(cfg.mode ?? {})]) {
            if (value?.permission) rules.push(fromConfig(value.permission))
          }
          const mdm = [...(yield* config.mdmPermissions())]
          for (const name of new Set([...Object.keys(cfg.agent ?? {}), ...Object.keys(cfg.mode ?? {})])) {
            mdm.push(...(yield* config.mdmPermissions(name)))
          }
          for (const layer of mdm) rules.push(fromConfig(layer))
          return Managed.localAllows(input, rules)
        }),
      // kilocode_change end
      authorizationScope,
      canEnableUnrestricted,
    }) // kilocode_change
  }),
)

function expand(pattern: string): string {
  if (pattern.startsWith("~/")) return os.homedir() + pattern.slice(1)
  if (pattern === "~") return os.homedir()
  if (pattern.startsWith("$HOME/")) return os.homedir() + pattern.slice(5)
  if (pattern.startsWith("$HOME")) return os.homedir() + pattern.slice(5)
  return pattern
}

export function fromConfig(permission: ConfigPermissionV1.Info) {
  const ruleset: PermissionV1.Rule[] = []
  for (const [key, value] of Object.entries(permission)) {
    if (typeof value === "string") {
      ruleset.push({ permission: key, action: value, pattern: "*" })
      continue
    }
    if (value === null) continue // kilocode_change — null is a delete sentinel
    ruleset.push(
      // kilocode_change start — filter out null entries (delete sentinels)
      ...Object.entries(value)
        .filter(([, action]) => action !== null)
        .map(([pattern, action]) => ({
          permission: key,
          pattern: expand(pattern),
          action: action as Action,
        })),
      // kilocode_change end
    )
  }
  return ruleset
}

export function merge(...rulesets: PermissionV1.Ruleset[]): PermissionV1.Rule[] {
  return rulesets.flat()
}

// kilocode_change start - the one map from a tool name to the permission that governs it
// A Map keeps the lookup to entries this file defines, so a name inherited from
// Object.prototype resolves to itself instead of to a built-in member.
const ALIASES = new Map<string, string>([
  ["edit", "edit"],
  ["write", "edit"],
  ["apply_patch", "edit"],
  ["list_mcp_resources", "read"],
  ["list_mcp_resource_templates", "read"],
  ["read_mcp_resource", "read"],
  ["kilo_local_recall", "recall"],
])

export function permissionFor(tool: string): string {
  return ALIASES.get(tool) ?? tool
}
// kilocode_change end

export function disabled(tools: string[], ruleset: PermissionV1.Ruleset): Set<string> {
  return new Set(
    tools.filter((tool) => {
      const permission = permissionFor(tool) // kilocode_change - shared tool-to-permission map
      const rule = ruleset.findLast((rule) => Wildcard.match(permission, rule.permission))
      return rule?.pattern === "*" && rule.action === "deny"
    }),
  )
}

export const defaultLayer: Layer.Layer<Service> = Layer.suspend(() => AppNodeBuilder.build(node)) // kilocode_change - build from the LayerNode graph

// kilocode_change start — inverse of fromConfig: convert rules back to config format
const SCALAR_ONLY_PERMISSIONS = new Set(["todowrite", "todoread", "question", "webfetch", "websearch", "doom_loop"])

export function toConfig(rules: Ruleset): ConfigPermissionV1.Info {
  const result: ConfigPermissionV1.Info = {}
  for (const rule of rules) {
    const existing = result[rule.permission]

    if (SCALAR_ONLY_PERMISSIONS.has(rule.permission)) {
      if (rule.pattern === "*") result[rule.permission] = rule.action
      continue
    }

    if (existing === undefined || existing === null) {
      result[rule.permission] = { [rule.pattern]: rule.action }
      continue
    }
    if (typeof existing === "string") {
      result[rule.permission] = { "*": existing, [rule.pattern]: rule.action }
      continue
    }
    result[rule.permission] = { ...existing, [rule.pattern]: rule.action }
  }
  return result
}
// kilocode_change end

export function visibleTools<T>(tools: Record<string, T>, ruleset: PermissionV1.Ruleset): Record<string, T> {
  const hidden = disabled(Object.keys(tools), ruleset)
  return Object.fromEntries(Object.entries(tools).filter(([name]) => !hidden.has(name)))
}

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [EventV2Bridge.node, Config.node, Database.node, Auth.node], // kilocode_change
})

export * as Permission from "."
