export * as KiloSubagentSpawn from "./subagent-spawn"

import { KiloQuietChild } from "@opencode/core/kilocode/session/quiet-child"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Agent } from "@opencode/schema/agent"
import type { Model } from "@opencode/schema/model"
import type { Permission } from "@opencode/schema/permission"
import type { Session } from "@opencode/schema/session"
import { Effect } from "effect"

/**
 * A reviewed spawn request. `permissions` is the caller's allowlist; it is evaluated after the child agent's rules.
 * The parent session's deny and ask rules are appended after it, so a child cannot regain anything the initiating
 * session restricted.
 */
export interface Request {
  readonly parentSessionID: Session.ID
  readonly agentID: Agent.ID
  readonly permissions?: Permission.Ruleset
}

export interface Plan {
  readonly parentSessionID: Session.ID
  readonly agent: Agent.ID
  readonly permissions?: Permission.Ruleset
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

  yield* ctx.permission.assert({
    action: "subagent",
    resources: [agent.id],
    save: [agent.id],
    sessionID: input.parentSessionID,
  })

  // A delegated child cannot answer a prompt, so a parent's `ask` becomes a deny rather than stalling the child.
  const restrictions = (parent.permissions ?? [])
    .filter((rule) => rule.effect !== "allow")
    .map((rule) => ({ ...rule, effect: "deny" as const }))
  return {
    parentSessionID: input.parentSessionID,
    agent: agent.id,
    permissions: input.permissions === undefined ? undefined : [...input.permissions, ...restrictions],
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
