import type { PermissionApi } from "@opencode/client/effect/api"
import type { Agent } from "@opencode/schema/agent"
import type { Permission } from "@opencode/schema/permission"
import type { Session } from "@opencode/schema/session"
import type { Tool } from "@opencode/schema/tool"
import type { Effect } from "effect"
import type { AssertInput } from "../permission.js"
import type { Hooks } from "./registration.js"

// kilocode_change start - approval provenance, capabilities and revalidation seam
export interface PermissionApprovalPlan {
  readonly cause: Permission.ApprovalCause
  readonly human: boolean
  readonly oneTime: boolean
  readonly revision?: number
  /** Opaque policy scope used by Core to detect a changed enforcement scope; never serialized to clients. */
  readonly scope?: string
}
// kilocode_change end

export interface PermissionEvaluation {
  readonly sessionID: Session.ID
  readonly agent?: Agent.ID
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly metadata?: Record<string, unknown>
  readonly source?: Permission.Source
  effect: Permission.Effect
  message?: string
  // kilocode_change start - approval provenance, refusal reason and forced revalidation for Core replies
  /** True when Core asks hooks to revalidate immediately before committing an approval. */
  readonly revalidate?: boolean
  /** Coarse approval provenance and capabilities for a request, set by an enforcement hook. */
  approval?: PermissionApprovalPlan
  /** Coarse refusal reason for a deny, set by an enforcement hook. */
  refusal?: Permission.RefusalReason
  // kilocode_change end
  // kilocode_change start - permission seam: the evaluated rules, so a hook can see which rule decided
  /** Configured and saved rules in evaluation order; the last matching rule decides `effect`. */
  readonly rules?: Permission.Ruleset
  /** Whether configured session and agent rules alone allow this call, evaluated with Core's matching options. */
  readonly configuredAllowed?: boolean
  /** Rules that settle an `ask` when nobody is present to answer it; undefined for attended work. */
  readonly unattended?: Permission.Ruleset
}
// kilocode_change end

export interface PermissionHooks {
  readonly evaluate: PermissionEvaluation
}

export type PermissionDomain = Pick<PermissionApi<unknown>, "list" | "get" | "reply"> & {
  readonly hook: Hooks<PermissionHooks>
  /**
   * Evaluates the session's permission rules and, when approval is required, prompts the user and
   * waits for the reply. Succeeds when allowed. A deny rule or a rejection with feedback fails with a
   * `Tool.Error` carrying the reason; a plain rejection ends the current step.
   */
  readonly assert: (input: AssertInput) => Effect.Effect<void, Tool.Error>
}
