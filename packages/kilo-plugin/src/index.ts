import { KiloAgentPlugin } from "./agent"
import { KiloAutoApprovePlugin } from "./auto-approve"
import { KiloAgentRemovePlugin } from "./agent/plugin"
// The plan file, the plan_exit tool and the post-plan follow-up question live in one plugin.
import { KiloPlanPlugin } from "./plan"
// The native `/goal` plus v1's agent-started goals; the host removes the native goal plugin.
import { KiloGoal } from "./goal"
import { KiloBranchNamePlugin } from "./branch-name"
import { KiloCommitMessagePlugin } from "./commit-message"
import { KiloManagedGatewayPlugin, ManagedAccount } from "./gateway/managed"
import { OpencodeFreeTier } from "./gateway/opencode"
import { GatewayOptions } from "./gateway/options"
import { KiloGatewayPolicyPlugin } from "./gateway/policy"
import { KiloOrganizationPolicyPlugin } from "./gateway/organization-policy"
import { KiloHandshakePlugin } from "./handshake"
// kilo_port(provider-usage:ce8e021f1ef6) v1 imported the ProviderUsage Location service into location-services.ts.
import { KiloProviderUsagePlugin } from "./provider-usage"
import { KiloReadPlugin } from "./read"
import { KiloRequestIdentity } from "./request-identity"
import { KiloOpenAIPlugin } from "./openai"
import { KiloMarketplacePlugin } from "./marketplace"
import { KiloSessionSync } from "./session-sync"
import { KiloRemote } from "./remote"
import { KiloMigration } from "./migration"

export { KiloSessionSync }
export { KiloRemote }
export { KiloMigration }
export { KiloManagedGatewayPlugin, ManagedAccount }
export type { ManagedAccountController, ManagedOrganizations } from "./gateway/managed"
export { KiloOrganizationPolicyPlugin }
export type { OrganizationPolicySnapshot } from "./gateway/organization-policy"
import { KiloPrivacyPlugin } from "./privacy"
import { KiloFlowPlugin } from "./flow"
import { KiloSettingsPlugin } from "./settings"
import { KiloSkillPlugin } from "./skill"
import { KiloHomeMemory } from "./home-memory"
import { KiloProjectRules } from "./project-rules"
import { KiloSkillConfigPlugin } from "./skill/config"
import { KiloTodoPlugin } from "./todo"
import { KiloBrowserToolPlugin } from "./browser"
// The browser tool family: the pinned Playwright MCP contract, backed by the bundled browser or the extension.
import { KiloBrowserToolsPlugin } from "./browser/tools"
import { KiloChartPlugin } from "./chart"
import { KiloWriteToolPlugin } from "./tool-write"
// kilo_port(notebook:91a426486dc8) v1 registered the notebook tools and service from the shared server.
import { KiloNotebookPlugin } from "./notebook"
import { KiloReview } from "./review"
import { KiloQuestionPlugin } from "./question"
import { KiloWakeupPlugin } from "./wakeup"
// kilo_port(agent-manager:648a508ad347) the protection guard now lives in the Agent Manager plugin.
import { KiloAgentManagerPlugin } from "./agent-manager"
import { KiloTerminalActivityPlugin } from "./terminal-activity"
import { KiloBackgroundJobs } from "./background-jobs"
import { KiloSessionDrain } from "./session-drain"
import { KiloRetentionPlugin } from "./retention"
import { KiloSubagentDelegationPlugin } from "./subagent-delegation"
import { KiloRecallPlugin } from "./recall"
import { KiloIndexingPlugin } from "./indexing"
import { KiloSandbox } from "./sandbox"
import { KiloBoard } from "./board"
import { KiloSoulPlugin } from "./soul"
import { KiloRecap } from "./recap"
import { ProjectIgnorePlugin } from "./project-ignore"

export { KiloSandbox }

/**
 * The Kilo plugins on the public plugin API (plugin-first rung 1), in registration order. The Kilo host
 * (`packages/kilo-cli/src/host.ts`) registers each one through `SdkPlugins.register` and provides the
 * global core services that a plugin names in its requirements (the Gateway uses `Bus`, the agents use
 * `Global`). They run after the built-in plugins and before the config plugins.
 *
 * Add a ported Kilo feature here. A Kilo route group is a Kilo RPC: its contract is in
 * `packages/schema/src/kilocode/<feature>.ts`, its plugin registers the handlers with `ctx.rpc.register`, and the
 * server serves it at `POST /api/rpc/<rpc id>/<method>`, as for the Gateway and the handshake.
 */
// kilo_port(server:5e0f8563b425) v1 added the Kilo HttpApi groups to the upstream Api; v2 serves each Kilo group as
// the RPC of a plugin in this list.
export const KiloPlugins = [
  KiloHandshakePlugin,
  // The machine-wide move of a Kilo v1 install into v2 (kilocode.migration), served from the host's global service.
  KiloMigration.plugin,
  KiloProjectRules,
  // Global saved auto-approve: runs before Flow, Browser, Agent Manager, managed Policy and Sandbox hardening hooks.
  KiloAutoApprovePlugin,
  // v1 imported the Kilo agent module into agent.ts. kilo_port(agent:2e5632e7bfc6)
  KiloAgentPlugin.Plugin,
  // The plan_exit tool and the post-plan handoff question.
  KiloPlanPlugin,
  KiloGoal.Plugin,
  // The Kilo user agent on model requests to other providers. Before the Gateway, whose request headers are its
  // own, and before the config plugins, so a user plugin can still replace it.
  KiloRequestIdentity.Plugin,
  // The managed account Gateway: the only Kilo account surface on this client. It reads the live grant only through
  // the host-injected `ManagedAccount`, never a stored legacy credential or the environment.
  KiloManagedGatewayPlugin,
  // v1 listed the ProviderUsage node in the Location services. kilo_port(provider-usage:b0945f511fb3)
  KiloProviderUsagePlugin,
  KiloOpenAIPlugin,
  KiloMarketplacePlugin,
  KiloFlowPlugin,
  KiloRemote.plugin,
  KiloSkillPlugin,
  KiloHomeMemory,
  // Replaces the upstream OpenCode and report built-in skills with Kilo's config guide.
  KiloSkillConfigPlugin.Plugin,
  KiloAgentRemovePlugin,
  // Rung 1: names the extracted formats in the native read tool description. The host swaps the
  // reader behind it for the filesystem service (rung 2).
  KiloReadPlugin,
  KiloTodoPlugin,
  KiloWriteToolPlugin,
  KiloBrowserToolPlugin,
  // The `browser_*` tools of the pinned Playwright MCP contract, over the configured backend.
  KiloBrowserToolsPlugin,
  KiloNotebookPlugin,
  // The chart tool and its skill, for the VS Code chat that draws the chart. It registers nothing elsewhere.
  KiloChartPlugin,
  KiloCommitMessagePlugin,
  KiloPrivacyPlugin,
  KiloSettingsPlugin,
  KiloBranchNamePlugin,
  KiloAgentManagerPlugin,
  KiloTerminalActivityPlugin,
  // Per-job list and stop for the background subagents of one session.
  KiloBackgroundJobs.Plugin,
  // Waits until a session and the work it started have gone quiet. kilo_port(goals:b983b6af7e4b)
  KiloSessionDrain.Plugin,
  KiloRetentionPlugin,
  KiloSessionSync.plugin,
  KiloRecallPlugin,
  // Codebase indexing: its engine and `semantic_search`; the `kilo` embedder demand-mints through the Gateway
  // account registry, every other embedder keeps its own credentials.
  KiloIndexingPlugin,
  // The Kilo review command replaces the built-in `review`. kilo_port(review:efc710228c1f)
  KiloReview.Plugin,
  KiloQuestionPlugin.Plugin,
  // Wakeups and cron tasks, and the pending state clients show as scheduled.
  KiloWakeupPlugin,
  // Kilo Swarm: the shared board of a main session and its subagents.
  KiloBoard.Plugin,
  // Away/return session recaps and `/recap` command.
  KiloRecap.Plugin,
] as const

/** Kilo plugins that run after the config plugins: the host registers them with phase `post`. */
export const KiloPostPlugins = [
  KiloAgentPlugin.Ceiling,
  // Config can add model aliases after Gateway discovery; apply the hide policy to the final inventory by outbound id.
  KiloGatewayPolicyPlugin,
  // The selected organization's permission policy, enforced after auto-approve and the config policies so an
  // organization deny or `disable_auto_approve` still wins.
  KiloOrganizationPolicyPlugin,
  // Config transforms run after the Gateway; normalize and strip the legacy account keys they can overlay back in.
  GatewayOptions.Plugin,
  // Upstream's own free-tier policy: independent of Kilo credentials and still needed for the `opencode` provider.
  OpencodeFreeTier.Plugin,
  // The default Kilo referer and title of the other providers, where config did not set its own.
  KiloRequestIdentity.Referer,
  // The sandbox wraps every tool, so it registers after the config plugins and their tools.
  KiloSandbox.Plugin,
  // Applies after model templates and before the persona becomes the first system part.
  KiloSubagentDelegationPlugin,
  // Leads the system prompt with the Kilo persona, after every plugin that replaces the first system part.
  KiloSoulPlugin,
  ProjectIgnorePlugin,
] as const
