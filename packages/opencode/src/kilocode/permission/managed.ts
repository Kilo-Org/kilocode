import {
  detail,
  type MemberPolicy,
  type PolicyDecision,
  type PolicyDenial,
  type PolicyShell,
  type PolicyTool,
} from "@kilocode/kilo-gateway/permission-policy"
import { Wildcard } from "@opencode-ai/core/util/wildcard"
import { PermissionV2 } from "@opencode-ai/core/permission"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Effect, Schema } from "effect"
import type { PolicyState } from "./managed-context"
import type { PermissionProvenance } from "./provenance"

export type Check = {
  permission: string
  patterns: readonly string[]
  managedShell?: PolicyShell
  managedTools?: readonly PolicyTool[] | "script"
  managedOperation?: string
  agent?: string
  managedOnly?: boolean
  managedFallback?: boolean
  scope?: string
}

const dedicated = new Set([
  "agent_manager",
  "apply_patch",
  "bash",
  "board_post",
  "board_read",
  "browser_open",
  "edit",
  "glob",
  "grep",
  "lsp",
  "notebook_edit",
  "notebook_execute",
  "notebook_read",
  "read",
  "repo_clone",
  "repo_overview",
  "semantic_search",
  "skill",
  "task",
  "todowrite",
  "webfetch",
  "websearch",
  "write",
])

export function fallback(tool: string, builtin: boolean) {
  if (builtin && dedicated.has(tool)) return undefined
  if (tool === "apply_patch" || tool === "write") return "edit"
  return tool
}

export function enablesUnrestricted(rules?: PermissionV1.Ruleset) {
  return rules?.some((rule) => rule.permission === "*" && rule.pattern === "*" && rule.action === "allow") ?? false
}

export function localAllows(input: Check, rulesets: readonly PermissionV1.Ruleset[]) {
  const fold = PermissionV2.ignoresCase(input.permission)
  return rulesets.every((rules) => {
    const rule = rules.findLast(
      (rule) => Wildcard.match(input.permission, rule.permission) && Wildcard.match("*", rule.pattern, fold),
    )
    return !rule || rule.action === "allow"
  })
}

const Reason = Schema.Literals([
  "unavailable",
  "unauthorized",
  "invalid",
  "update-required",
  "denied",
  "changed",
  "interactive-required",
])
const Denial = Schema.Struct({
  reason: Schema.Literals(["rule", "fallback", "shell"]),
  subject: Schema.Literals(["command", "tool", "shell"]),
})

export class Refused extends Schema.TaggedErrorClass<Refused>()("ManagedPermissionError", {
  reason: Reason,
  message: Schema.String,
  denial: Schema.optional(Denial),
}) {}

export function metadata(error: Refused) {
  return {
    managedPermission: {
      reason: error.reason,
      ...(error.denial ? { denial: error.denial } : {}),
    },
  }
}

export function refusal(reason: typeof Reason.Type, permission?: string, message?: string, denial?: PolicyDenial) {
  const messages = {
    unavailable: "Organization permission policy is unavailable.",
    unauthorized: "Your account is not authorized to read this organization's permission policy.",
    invalid: "The organization permission policy response could not be validated.",
    "update-required": "Update Kilo to use this organization's permission policy.",
    denied: `Your organization or managed device policy does not allow ${permission ?? "this operation"}.`,
    changed: "Organization permission policy changed before execution. Retry the operation for a new authorization.",
    "interactive-required": "Organization permission policy requires interactive approval for this operation.",
  }
  return new Refused({ reason, message: message ?? messages[reason], denial })
}

export function publicState(state: PolicyState): PermissionV1.ManagedState {
  if (state.status === "personal") return { status: "personal" }
  if (state.status === "unavailable")
    return { status: state.status, organization: state.organization, reason: state.reason }
  if (state.status === "disabled")
    return { status: state.status, organization: state.organization, revision: 0, unrestricted: true }
  const flags = state.policy.policy.client_configuration
  return {
    status: state.status,
    organization: state.organization,
    revision: state.policy.revision,
    unrestricted: state.unrestricted && !flags?.disable_auto_approve,
    ...(flags ? { client_configuration: flags } : {}),
  }
}

function decision(policy: MemberPolicy, input: Check) {
  return detail(
    policy,
    {
      tool: input.permission,
      origins: input.managedTools === "script" ? undefined : input.managedTools,
      resources: input.patterns.filter((pattern) => pattern !== "*"),
      shell:
        input.managedShell ??
        (input.permission === "bash" ? { kind: "unsupported", commands: [], uncertain: true } : undefined),
    },
    Wildcard.match,
  )
}

function target(input: Check, denial: PolicyDenial) {
  if (denial.subject === "shell") {
    const shell = input.managedShell
    if (shell?.name && /^[a-z0-9][a-z0-9._+-]{0,63}$/i.test(shell.name)) return shell.name
    if (!shell || shell.kind === "unsupported") return "shell"
    return shell.kind
  }
  if (denial.subject === "command") {
    const command = input.patterns.length === 1 ? input.patterns.at(0) : undefined
    if (!command || command.includes(": ") || /[\u0000-\u001f\u007f]/.test(command)) return "Command"
    return `Command "${command}"`
  }
  const origins = input.managedTools === "script" ? undefined : input.managedTools
  const key = origins?.length === 1 ? origins.at(0)?.key : undefined
  const tool = input.managedOperation ?? (key && !key.includes("*") ? key : input.permission)
  return `Tool "${tool}"`
}

function denied(input: Check, decision?: PolicyDecision) {
  const denial = decision?.action === "deny" ? decision.denial : undefined
  if (!denial) return refusal("denied", input.permission)
  const name = target(input, denial)
  const message =
    denial.reason === "fallback"
      ? `${name} is blocked by your organization's fallback policy.`
      : `${name} is blocked by your organization's policy.`
  return refusal("denied", input.permission, message, denial)
}

export const authorize = Effect.fn("Permission.managed")(function* (
  request: Check,
  policy: Effect.Effect<PolicyState>,
  mdm: () => Effect.Effect<readonly PermissionV1.Ruleset[]>,
) {
  const state = yield* policy
  if (state.status === "unavailable") return yield* refusal(state.reason, undefined, state.denial?.message)
  if (request.scope !== undefined && request.scope !== scope(state)) return yield* refusal("changed")
  if (state.status !== "active") return { state, ask: false, enforced: false, manual: false }
  const layers = yield* mdm()
  const patterns = request.patterns.length ? request.patterns : ["*"]
  // The MCP resource operation is a fallback permission, but shares the read's policy snapshot and prompt.
  const decisions = (input: Check) => {
    const policy = decision(state.policy, input)
    const actions = [
      policy.action,
      ...layers.flatMap((rules) =>
        patterns.map(
          (pattern) =>
            rules.findLast(
              (rule) => Wildcard.match(input.permission, rule.permission) && Wildcard.match(pattern, rule.pattern),
            )?.action,
        ),
      ),
    ]
    return { actions, policy }
  }
  const primary = decisions(request)
  const input = request.managedOperation ? { permission: request.managedOperation, patterns } : undefined
  const exact = input ? decisions(input) : undefined
  if (primary.actions.includes("deny")) return yield* denied(request, primary.policy)
  if (input && exact?.actions.includes("deny")) return yield* denied(input, exact.policy)
  const operation = exact?.actions.some((value) => value !== undefined) ? request.managedOperation : undefined
  return {
    state,
    operation,
    ask: primary.actions.includes("ask") || exact?.actions.includes("ask") === true,
    enforced: operation !== undefined || primary.actions.some((value) => value !== undefined),
    manual: state.policy.policy.client_configuration?.disable_auto_approve === true,
  }
})

export function independent(rules: PermissionV1.Ruleset) {
  // Legacy global config stores remembered grants in the same shape as authored rules.
  return rules.filter(
    (rule: PermissionProvenance.SourcedRule) =>
      rule.action !== "allow" || (rule.source !== "yolo" && rule.source !== "global"),
  )
}

export function revision(state: PolicyState, manual: boolean) {
  return manual && state.status === "active" ? state.policy.revision : undefined
}

export function approval(
  state: PolicyState,
  result: { ask: boolean; manual: boolean; operation?: string },
  blocked = false,
): PermissionV1.RequestApproval {
  const value = revision(state, result.ask || result.manual || !!result.operation)
  return {
    provenance: result.ask ? "organization_policy" : result.manual ? "organization_manual" : "local",
    capabilities: {
      always: !result.ask && !blocked,
      automatic: !result.ask && !result.manual,
    },
    ...(value !== undefined ? { revalidation: { revision: value } } : {}),
  }
}

export function stamp(state: PolicyState) {
  if (state.status === "active" || state.status === "disabled") return state.stamp
  return scope(state)
}

export function scope(state: PolicyState) {
  return state.status === "unavailable" ? state.status : (state.scope ?? "personal")
}
