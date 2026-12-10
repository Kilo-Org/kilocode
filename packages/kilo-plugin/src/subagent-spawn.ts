export * as KiloSubagentSpawn from "./subagent-spawn"

import { KiloQuietChild } from "@opencode/core/kilocode/session/quiet-child"
import { PermissionPolicy } from "@opencode/core/permission/policy"
import { Wildcard } from "@opencode/core/util/wildcard"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Agent } from "@opencode/schema/agent"
import type { Model } from "@opencode/schema/model"
import type { Permission } from "@opencode/schema/permission"
import type { Session } from "@opencode/schema/session"
import { Cause, Data, Effect } from "effect"

export class DelegationDeniedError extends Data.TaggedError("KiloSubagentSpawn.DelegationDeniedError")<{
  readonly agentID: Agent.ID
  readonly reason: string
}> {
  override get message() {
    return this.reason
  }
}

/**
 * A reviewed spawn request. `permissions` is the caller's allowlist; it is evaluated after the child agent's rules
 * and intersected with the initiating session's effective policy (parent agent + session overrides, with `ask`
 * converted to `deny`) while preserving ordered exceptions.
 */
export interface Request {
  readonly parentSessionID: Session.ID
  readonly agentID: Agent.ID
  readonly permissions?: Permission.Ruleset
  /** Harness-internal actions (e.g. review submission tools) allowed after delegation unless explicitly denied by name. */
  readonly internalActions?: ReadonlyArray<string>
}

export interface Plan {
  readonly parentSessionID: Session.ID
  readonly agent: Agent.ID
  readonly permissions?: Permission.Ruleset
}

function collectAllowlistRefinements(allowlist: Permission.Ruleset, action: string): Permission.Rule[] {
  const broadIndex = allowlist.findLastIndex(
    (rule) =>
      rule.effect === "allow" &&
      Wildcard.match(action, rule.action) &&
      PermissionPolicy.isUniversalPattern(rule.resource),
  )
  if (broadIndex < 0) return []
  return allowlist.slice(broadIndex + 1).filter((rule) => Wildcard.match(action, rule.action))
}

function appendRefinements(
  result: Permission.Rule[],
  refinements: readonly Permission.Rule[],
  action: string,
  parentSoFar: PermissionPolicy.Policy,
  parentResource?: string,
) {
  for (const ref of refinements) {
    if (ref.effect !== "allow") {
      result.push(ref)
      continue
    }
    const withinParent =
      parentResource === undefined ||
      Wildcard.match(ref.resource, parentResource, PermissionPolicy.ignoresCase(action, ref.resource))
    if (withinParent && PermissionPolicy.evaluate(parentSoFar, action, ref.resource).effect === "allow") {
      result.push(ref)
    }
  }
}

function projectParentAllow(input: {
  readonly result: Permission.Rule[]
  readonly rule: Permission.Rule
  readonly allowedActions: readonly string[]
  readonly allowlist: Permission.Ruleset
  readonly allowPolicy: PermissionPolicy.Policy
  readonly parentSoFar: PermissionPolicy.Policy
}) {
  for (const action of input.allowedActions) {
    if (!Wildcard.match(action, input.rule.action)) continue
    const refinements = collectAllowlistRefinements(input.allowlist, action)
    if (PermissionPolicy.isUniversalPattern(input.rule.resource)) {
      input.result.push({ action, resource: "*", effect: "allow" })
      appendRefinements(input.result, refinements, action, input.parentSoFar)
      continue
    }
    if (PermissionPolicy.evaluate(input.allowPolicy, action, input.rule.resource).effect === "allow") {
      input.result.push({ action, resource: input.rule.resource, effect: "allow" })
    }
    // Re-apply narrower allowlist deny guards (e.g. `*.env`) so a broad resource allow like `src/*` cannot bypass them.
    appendRefinements(input.result, refinements, action, input.parentSoFar, input.rule.resource)
  }
}

/**
 * Intersects a caller's read-only `allowlist` with `parentRules` (preserving ordered deny/allow exceptions and
 * converting parent `ask` rules to `deny`). A parent `allow` can never widen beyond `allowlist`, and `internalActions`
 * stay allowed unless a non-universal parent rule explicitly restricts them.
 */
export function intersectPermissions(
  allowlist: Permission.Ruleset,
  parentRules: Permission.Ruleset,
  internalActions: ReadonlyArray<string> = [],
): Permission.Ruleset {
  const allowedActions = [
    ...new Set(
      allowlist
        .filter((rule) => rule.effect === "allow" && !PermissionPolicy.isUniversalPattern(rule.action))
        .map((rule) => rule.action),
    ),
  ]
  const allowPolicy = PermissionPolicy.fromRules(allowlist)
  const normalizedParent: Permission.Rule[] = parentRules.map((rule) =>
    rule.effect === "allow" ? rule : { ...rule, effect: "deny" as const },
  )
  // An unmatched parent action would ask, not allow. Review workers must never prompt for it.
  const result: Permission.Rule[] = [{ action: "*", resource: "*", effect: "deny" }]

  for (let i = 0; i < normalizedParent.length; i++) {
    const rule = normalizedParent[i]!
    if (rule.effect !== "allow") {
      result.push({ action: rule.action, resource: rule.resource, effect: "deny" })
      continue
    }
    projectParentAllow({
      result,
      rule,
      allowedActions,
      allowlist,
      allowPolicy,
      parentSoFar: PermissionPolicy.fromRules(normalizedParent.slice(0, i + 1)),
    })
  }

  for (const action of internalActions) {
    if (!allowedActions.includes(action)) continue
    const explicitlyTargeted = normalizedParent.some(
      (rule) => !PermissionPolicy.isUniversalPattern(rule.action) && Wildcard.match(action, rule.action),
    )
    if (!explicitlyTargeted) {
      result.push({ action, resource: "*", effect: "allow" })
    }
  }

  return result
}

/**
 * Resolves the child agent and checks delegation on the initiating session before any child exists. This is the
 * non-tool equivalent of the subagent tool's `permission.assert`, so a review started from Ask or Plan cannot spawn a
 * worker those agents would refuse to delegate to.
 */
export const prepare = Effect.fn("KiloSubagentSpawn.prepare")(function* (ctx: Context, input: Request) {
  const parent = yield* ctx.session.get({ sessionID: input.parentSessionID })
  const agent = yield* ctx.agent.get({ agentID: input.agentID }).pipe(
    Effect.map((result) => result.data),
    Effect.mapError(() => new Error(`Agent ${input.agentID} is not available`)),
  )
  if (agent.mode === "primary") return yield* Effect.fail(new Error(`Agent ${agent.id} cannot run as a subagent`))

  yield* ctx.permission
    .assert({
      action: "subagent",
      resources: [agent.id],
      save: [agent.id],
      sessionID: input.parentSessionID,
    })
    .pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
        const reason = Cause.pretty(cause)
        return Effect.fail(new DelegationDeniedError({ agentID: agent.id, reason }))
      }),
  )

  if (input.permissions === undefined) return { parentSessionID: input.parentSessionID, agent: agent.id }

  const parentAgent = parent.agent
    ? yield* ctx.agent.get({ agentID: parent.agent }).pipe(Effect.map((result) => result.data))
    : yield* ctx.agent.list().pipe(
        // The host lists the active default first when no agent has been selected on the session.
        Effect.map((result) => result.data.find((candidate) => candidate.mode !== "subagent" && !candidate.hidden)),
      )
  if (!parentAgent) return yield* Effect.fail(new Error("Could not resolve the initiating agent's permissions"))

  return {
    parentSessionID: input.parentSessionID,
    agent: agent.id,
    permissions: intersectPermissions(
      input.permissions,
      [...parentAgent.permissions, ...(parent.permissions ?? [])],
      input.internalActions,
    ),
  } satisfies Plan
})

/** Creates one child for a prepared plan. A quiet child finishes without waking its parent. */
export const spawn = Effect.fn("KiloSubagentSpawn.spawn")(function* (
  ctx: Context,
  plan: Plan,
  input: {
    readonly title: string
    readonly model?: Model.Ref
    readonly quiet?: boolean
  },
) {
  return yield* ctx.session.create({
    id: input.quiet ? KiloQuietChild.createSessionID() : undefined,
    parentID: plan.parentSessionID,
    agent: plan.agent,
    permissions: plan.permissions,
    title: input.title,
    ...(input.model === undefined ? {} : { model: input.model }),
  })
})
