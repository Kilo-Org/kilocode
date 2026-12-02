export * as KiloHost from "./host"

import {
  KiloGatewayPlugin,
  KiloManagedGatewayPlugin,
  KiloManagedPlugins,
  KiloManagedPostPlugins,
  KiloPlugins,
  KiloPostPlugins,
  KiloRemote,
  KiloSandbox,
  KiloSessionSync,
  ManagedAccount,
  type ManagedAccountController,
} from "@kilocode/kilo-plugin"
import { BrowserHub } from "@kilocode/kilo-plugin/browser/hub"
import { PagesAuth } from "@kilocode/kilo-plugin/pages/auth"
import { PluginGitSource } from "@kilocode/kilo-plugin/plugin/git-source"
import { networkHttpLayer } from "@kilocode/sandbox"
import { Environment } from "@opencode/core/environment/index"
import { LayerNodePlatform as UtilPlatform } from "@opencode/util/effect/app-node-platform"
import { KiloRead } from "@kilocode/kilo-plugin/read"
import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { ConfigDiscovery } from "@opencode/core/config/discovery"
import { Credential } from "@opencode/core/credential"
import { ConfigPluginSource } from "@opencode/core/config/plugin/source"
import { Flag } from "@opencode/core/flag"
import { ModelResolver } from "@opencode/core/model-resolver"
import { LayerNodePlatform } from "@opencode/core/effect/app-node-platform"
import { KiloConfigDiscovery } from "@opencode/core/kilocode/config/discovery"
import { KiloWorkflowDelivery } from "@opencode/core/kilocode/session/workflow-delivery"
import { authFailure } from "@opencode/core/kilocode/mcp/auth-failure"
import { McpClientMetadata } from "@opencode/core/kilocode/mcp/client-metadata"
import { KiloSseProbe } from "@opencode/core/kilocode/mcp/sse-probe"
import { KiloMcpRecovery } from "@opencode/core/kilocode/mcp/recovery"
import { KiloMcpRefresh } from "@opencode/core/kilocode/mcp/refresh"
import { Model } from "@opencode/core/model"
import { Mcp } from "@opencode/core/mcp/index"
import { Automation } from "@opencode/core/automation"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Plugin } from "@opencode/core/plugin"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionStore } from "@opencode/core/session/store"
import { ToolOutput } from "@opencode/core/tool-output"
import { ReadToolFileSystem } from "@opencode/core/tool/read-filesystem"
import type { Plugin as PluginDefinition } from "@opencode/plugin/effect/plugin"
import { IntegrationID } from "@opencode/schema/integration-id"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Npm } from "@opencode/util/npm"
import type { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Context, Duration, Effect, Layer, Schedule, type Scope } from "effect"
import { KiloApp } from "./app"
import { managedAccount, selectsManagedAccount } from "./managed-mode"
import { BrowserHub as KiloBrowserHub } from "./browser-hub"
import { KiloGatewayErrors } from "./gateway-errors"
import { KiloPluginNpm } from "./plugin-npm"
import { KiloGatewayModel } from "./gateway-model"
import { KiloSessionRevert } from "./session-revert"
import { KiloSmallModel } from "./small-model"
import { SessionSync } from "./session-sync"
import { SessionSyncOutput } from "./session-sync/tool-output"
import { Remote } from "./remote"

/**
 * The duration in milliseconds of the last activation of each Kilo plugin, by plugin ID. The startup ratchet
 * (packages/kilo-cli/script/startup.ts) reads it; nothing at runtime does.
 */
export const activations = new Map<string, number>()

export const managedReconnect = selectsManagedAccount()

// The server's SdkPlugins store with the Kilo plugins registered, the seam upstream offers to embedders. The
// plugin loader gives a registered plugin only its Scope, so the host provides the global services that a Kilo
// plugin requires: the Gateway publishes on the global Bus and the agents read the Global paths. In the managed
// account mode the CLI also provides the account controller, only to the plugin that needs it.
type HostServices =
  | Bus.Service
  | FSUtil.Service
  | Global.Service
  | Npm.Service
  | Automation.Service
  | KiloSessionSync.Service
  | KiloRemote.Service
  | BrowserHub.Service
  | SessionStore.Service
  | Scope.Scope

const pluginLayer = Layer.unwrap(
  Effect.gen(function* () {
    // The managed controller depends on Linux Secret Service; ordinary hosts do not load it.
    const controller = managedReconnect
      ? (yield* Effect.promise(() => import("./account/managed"))).createManagedAccount()
      : undefined
    return Layer.effectDiscard(
      Effect.gen(function* () {
        const sdk = yield* SdkPlugins.Service
        const services = Context.pick(
          Bus.Service,
          FSUtil.Service,
          Global.Service,
          Npm.Service,
          Automation.Service,
          KiloSessionSync.Service,
          KiloRemote.Service,
          BrowserHub.Service,
          SessionStore.Service,
        )(yield* Effect.context<Exclude<HostServices, Scope.Scope>>())
        const timed = (id: string, effect: Effect.Effect<void, never, Scope.Scope>) =>
          effect.pipe(
            Effect.timed,
            Effect.map(([duration]) => {
              activations.set(id, Duration.toMillis(duration))
            }),
          )
        const bind = (plugin: PluginDefinition<HostServices>, phase?: "post"): SdkPlugins.Registration => ({
          plugin: {
            id: plugin.id,
            effect: (context) => timed(plugin.id, plugin.effect(context).pipe(Effect.provide(services))),
          },
          phase,
        })
        const bindAccount = (
          plugin: PluginDefinition<HostServices | ManagedAccount>,
          account: ManagedAccountController,
        ): SdkPlugins.Registration => ({
          plugin: {
            id: plugin.id,
            effect: (context) =>
              timed(
                plugin.id,
                plugin.effect(context).pipe(Effect.provideService(ManagedAccount, account), Effect.provide(services)),
              ),
          },
        })
        const legacy = KiloPlugins.map((plugin) => bind(plugin))
        const legacyPost = KiloPostPlugins.map((plugin) => bind(plugin, "post"))
        if (!controller) {
          yield* sdk.configure([...legacy, ...legacyPost])
          return
        }

        const credentials = yield* Credential.Service
        const legacyAccountPresent = credentials.present?.(IntegrationID.make("kilo"))
        const common = new Map([...legacy, ...legacyPost].map((item) => [item.plugin.id, item]))
        let currentMode: boolean | undefined
        const refreshMode = () => Effect.suspend(() => {
          const ownsGateway = managedAccount()
          if (ownsGateway === currentMode) return Effect.void
          currentMode = ownsGateway
          return sdk.configure(ownsGateway ? managedPlugins : legacyPlugins)
        })
        const legacyBridge = bindAccount(KiloGatewayPlugin, {
          ...controller,
          ownsGateway: managedAccount,
          legacyAccountPresent,
          refreshMode,
        })
        const legacyPlugins = [...legacy.map((item) => item.plugin.id === legacyBridge.plugin.id ? legacyBridge : item), ...legacyPost]
        const managedGateway = bindAccount(KiloManagedGatewayPlugin, { ...controller, refreshMode })
        const managedPlugins = [
          ...KiloManagedPlugins.map((plugin) => common.get(plugin.id) ?? managedGateway),
          ...KiloManagedPostPlugins.map((plugin) => common.get(plugin.id) ?? bind(plugin, "post")),
        ]
        yield* refreshMode()
        // A standalone account command can publish a grant too; every booted Location observes the same store.
        yield* refreshMode().pipe(Effect.repeat(Schedule.spaced("250 millis")), Effect.forkScoped)
      }),
    )
  }),
)

const plugins = makeGlobalNode({
  service: SdkPlugins.Service,
  layer: pluginLayer.pipe(Layer.provideMerge(SdkPlugins.layer)),
  deps: [
    Bus.node,
    FSUtil.node,
    Global.node,
    Npm.node,
    Credential.node,
    Automation.node,
    SessionSync.node,
    Remote.node,
    KiloBrowserHub.node,
    SessionStore.node,
  ],
})

/**
 * The `OPENCODE_FLAGS` value the scheduler reads in Kilo. Automations are always on, except that a deliberate
 * `-automations` (or legacy `-schedules`) entry stays an escape hatch so a release can stop unattended automations
 * without a new build.
 */
export function schedulingOverrides(overrides: string | undefined) {
  const entries = overrides?.split(",").map((flag) => flag.trim()) ?? []
  if (entries.some((flag) => flag === "-automations" || flag === "-schedules")) return overrides
  return [overrides, "automations"].filter(Boolean).join(",")
}

/**
 * Service replacements that the Kilo host gives the server it starts. `createRoutes` applies them after its
 * standard set, so they win: the Kilo plugins, Kilo's app identity and Kilo's config discovery (`kilo2.json`,
 * `.kilo2`, worktree boundary).
 */
export const overrides: LayerNode.Replacements = [
  KiloWorkflowDelivery.override,
  LayerNodePlatform.llmClient.replace(LayerNodePlatform.llmClient.mapLayer(KiloGatewayErrors.layer)),
  SessionProjector.node.replace(SessionProjector.node.mapLayer(SessionSync.captureLayer)),
  ToolOutput.node.replace(SessionSyncOutput.node),
  // Read Office documents and notebooks as text through the native read tool (rung 2, service
  // replacement): upstream keeps ownership of the tool, its description, pages and instructions.
  ReadToolFileSystem.node.replace(KiloRead.node),
  SdkPlugins.node.replace(plugins),
  // `git:` plugin specs clone into a cache directory and load from there; npm and local path targets keep the
  // upstream loader. kilo_port(plugin:25cfde80052f)
  Plugin.node.replace(Plugin.configured({ pluginSource: PluginGitSource.pluginSource })),
  // The plugin update check and `plugin.update` see the same cache instead of asking npm about a `git:` spec.
  Npm.node.replace(KiloPluginNpm.node),
  // Kilo Plan mode (kilocode.plan) and the Kilo goal (kilocode.goal, which adds the agent's `goal` tool) replace the
  // native plugins: remove operations run before the config operations.
  ConfigPluginSource.node.replace(
    ConfigPluginSource.node.mapLayer((layer) =>
      Layer.effect(
        ConfigPluginSource.Service,
        Effect.gen(function* () {
          const source = yield* ConfigPluginSource.Service
          return {
            ...source,
            operations: () =>
              source.operations().pipe(
                Effect.map((operations) => [
                  { type: "remove" as const, target: "opencode.plan" },
                  { type: "remove" as const, target: "opencode.goal" },
                  // The browser bridge owns the `browser_*` tool names (SPEC: the Playwright MCP contract, the same list
                  // on both backends). The upstream desktop browser plugin registers the same names in its `browser`
                  // namespace, so it would shadow the Kilo tools; the CLI serves the Playwright backend instead.
                  { type: "remove" as const, target: "opencode.browser" },
                  // One scheduling surface: the wakeup plugin owns the wakeup and cron tools, so the native automation
                  // tools (and their /automation command) would only duplicate the prompt and the model's choice.
                  { type: "remove" as const, target: "opencode.tool.automation" },
                  ...operations,
                ]),
              ),
          }
        }),
      ).pipe(Layer.provide(layer)),
    ),
  ),
  App.node.replace(App.configured(KiloApp)),
  // Automations are always on: the wakeup and Flow plugins own Kilo's timed work, so the scheduler reads
  // `experimental.automations` as on whatever a config says. Only an explicit `-automations` (or legacy `-schedules`)
  // in OPENCODE_FLAGS turns it off (see schedulingOverrides).
  // The scheduler resolves flags through each Location's Flag service, which reads the overrides when it is built.
  Flag.node.replace(
    Flag.node.mapLayer((layer) =>
      layer.pipe(
        Layer.provide(
          Layer.effect(
            Flag.Overrides,
            Effect.gen(function* () {
              return schedulingOverrides(yield* Flag.Overrides)
            }),
          ),
        ),
      ),
    ),
  ),
  // MCP servers see the Kilo client identity, the hosted Kilo client document and its issuer binding, and a
  // non-SSE body on the optional GET stream probe is normalized so it cannot start a reconnect loop. The Pages wrapper
  // adds the Kilo bearer to the `pages` entry that the Pages plugin registers and to nothing else. A server that fails,
  // such as on a DNS outage at startup or after sleep, is retried in the background instead of staying failed, and a
  // token refresh that cannot reach its server keeps the credential and fails so that retry can recover it.
  // kilo_port(mcp:18028d867142)
  Mcp.node.replace(
    KiloMcpRecovery.configured({
      clientInfo: { name: "kilo", version: KiloApp.version },
      host: {
        oauth: { ...McpClientMetadata.oauth, beforeConnect: KiloMcpRefresh.beforeConnect },
        fetch: (base, endpoint) => KiloMcpRefresh.transient(PagesAuth.wrap(KiloSseProbe.probe(base, endpoint))),
        authFailure,
        transient: KiloMcpRefresh.isTransient,
      },
    }),
  ),
  Model.node.replace(
    Model.node.mapLayer((layer) =>
      Layer.effect(
        Model.Service,
        Effect.gen(function* () {
          const models = yield* Model.Service
          return { ...models, small: (providerID) => KiloSmallModel.select(models, providerID) }
        }),
      ).pipe(Layer.provide(layer)),
    ),
  ),
  ModelResolver.node.replace(KiloGatewayModel.resolverNode),
  SessionRunnerModel.node.replace(KiloGatewayModel.node),
  Session.node.replace(KiloSessionRevert.node),
  // kilo_port(unattributed:config:546539fc1643) kilo_port(unattributed:config:8cdbdec70393)
  ConfigDiscovery.node.replace(Layer.succeed(ConfigDiscovery.LayoutService, KiloConfigDiscovery.layout)),
  // A sandboxed tool call spawns, writes and sends HTTP requests inside its sandbox profile.
  // kilo_port(sandbox:b09868b61af4)
  Environment.node.replace(Environment.node.mapLayer(KiloSandbox.environment)),
  UtilPlatform.httpClient.replace(
    UtilPlatform.httpClient.mapLayer((layer) => networkHttpLayer.pipe(Layer.provide(layer))),
  ),
]
