import { MANAGED_POLICY_CONTEXT_TOKENS } from "../context"
import { selectScenarios } from "../selector"
import { binApprovalScenarios, binHeadScenarios, binLocalScenarios, binRuleOrderScenarios } from "./chat-bin"
import { customScenarios } from "./chat-custom"
import { mcpCoreScenarios, mcpExtendedScenarios, mcpRuleOrderScenarios } from "./chat-mcp"
import { customerScenarios, shellInitialScenarios, shellRuleOrderScenarios } from "./chat-shell"
import { keyScenarios, toolScenarios } from "./chat-tools"
import { buildUiScenarios } from "./ui"
import type { ChatContext, ChatScenario, ManagedPolicyCatalogEntry } from "./types"

export const reload = [
  { id: "RL-01-reload-policy-ui", title: "/reload refreshes provider settings, auto-approve state, and model picker" },
  { id: "RL-02-reload-dollars", title: "/reload refreshes session dollar visibility from policy" },
  { id: "RL-03-policy-revision-mid-prompt", title: "Pending permission approval is rejected after a policy revision" },
  { id: "RL-04-reload-unrestricted", title: "/reload refreshes the unrestricted-mode tooltip" },
] as const

export function buildChatScenarios(context: ChatContext): ChatScenario[] {
  return [
    ...binHeadScenarios(context),
    ...toolScenarios(context),
    ...shellInitialScenarios(),
    ...keyScenarios(),
    ...mcpCoreScenarios(context),
    ...binLocalScenarios(),
    ...binRuleOrderScenarios(),
    ...shellRuleOrderScenarios(),
    ...mcpRuleOrderScenarios(),
    ...mcpExtendedScenarios(context),
    ...customScenarios(),
    ...binApprovalScenarios(),
    ...customerScenarios(),
  ]
}

export const ZSH_SCENARIO_SELECTORS = ["SHELL", "BIN-04-", "CFG-16-", "RL-01-"] as const

export function managedPolicyCatalog(): ManagedPolicyCatalogEntry[] {
  const chat = buildChatScenarios(MANAGED_POLICY_CONTEXT_TOKENS)
  return [
    ...buildUiScenarios().map((item) => ({ id: item.id, title: item.title, group: "CFG" })),
    ...chat.map((item) => ({
      id: item.id,
      title: item.title,
      group: item.group,
      ...(item.session ? { session: item.session } : {}),
    })),
    ...reload.map((item) => ({ id: item.id, title: item.title, group: "RELOAD" })),
  ]
}

export function listManagedPolicyScenarios(selectors?: readonly string[]): ManagedPolicyCatalogEntry[] {
  const catalog = managedPolicyCatalog()
  return selectScenarios(catalog, [...(selectors ?? [])], catalog)
}
