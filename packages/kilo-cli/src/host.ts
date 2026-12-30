export * as KiloHost from "./host"

import {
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
import { terminalActivityPty } from "@kilocode/kilo-plugin/terminal-activity"
import { networkHttpLayer } from "@kilocode/sandbox"
import { Environment } from "@opencode/core/environment/index"
import { LayerNodePlatform as UtilPlatform } from "@opencode/util/effect/app-node-platform"
import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { ConfigDiscovery } from "@opencode/core/config/discovery"
import { Credential } from "@opencode/core/credential"
import { ConfigPluginSource } from "@opencode/core/config/plugin/source"
import { Database } from "@opencode/core/database/database"
import { FileSystemSearch } from "@opencode/core/filesystem/search"
import { Flag } from "@opencode/core/flag"
import { Job } from "@opencode/core/job"
import { LayerNodePlatform } from "@opencode/core/effect/app-node-platform"
import { KiloConfigDiscovery } from "@opencode/core/kilocode/config/discovery"
import * as ManagedGatewayTransport from "@opencode/core/kilocode/managed-gateway-transport"
import { KiloWorkflowDelivery } from "@opencode/core/kilocode/session/workflow-delivery"
import { RetentionRemoval } from "@opencode/core/kilocode/session/retention-removal"
import { authFailure } from "@opencode/core/kilocode/mcp/auth-failure"
import { McpClientMetadata } from "@opencode/core/kilocode/mcp/client-metadata"
import { KiloSseProbe } from "@opencode/core/kilocode/mcp/sse-probe"
import { KiloMcpRecovery } from "@opencode/core/kilocode/mcp/recovery"
import { KiloMcpRefresh } from "@opencode/core/kilocode/mcp/refresh"
import { Model } from "@opencode/core/model"
import { SessionRunnerLLM } from "@opencode/core/session/runner/llm"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionStep } from "@opencode/core/session/runner/step"
import { ModelResolver } from "@opencode/core/model-resolver"
import { Mcp } from "@opencode/core/mcp/index"
import { Automation } from "@opencode/core/automation"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Plugin } from "@opencode/core/plugin"
import { Session } from "@opencode/core/session"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTitle } from "@opencode/core/session/title"
import { Shell } from "@opencode/core/shell"
import type { Plugin as PluginDefinition } from "@opencode/plugin/effect/plugin"
import { IntegrationID } from "@opencode/schema/integration-id"
import { makeGlobalNode, makeLocationNode } from "@opencode/util/effect/app-node"
import { Npm } from "@opencode/util/npm"
import type { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { sql } from "drizzle-orm"
import { Context, Duration, Effect, Layer, type Scope } from "effect"
import { KiloApp } from "./app"
import { canonicalLegacyDatabase, LEGACY_INTEGRATION_ID } from "./account/legacy"
import { BrowserHub as KiloBrowserHub } from "./browser-hub"
import { KiloFileSystemSearch } from "./filesystem-search"
import { KiloGatewayErrors } from "./gateway-errors"
import { KiloGatewayModel } from "./gateway-model"
import { KiloPluginNpm } from "./plugin-npm"
import { KiloSessionRevert } from "./session-revert"
import { KiloSessionTitle } from "./session-title"
import { KiloSmallModel } from "./small-model"
import { SessionSync } from "./session-sync"
import { Remote } from "./remote"

/**
 * The duration in milliseconds of the last activation of each Kilo plugin, by plugin ID. The startup ratchet
 * (packages/kilo-cli/script/startup.ts) reads it; nothing at runtime does.
 */
export const activations = new Map<string, number>()

/**
 * The CLI's Kilo account is always the managed UTS account: there is no legacy Gateway, stored legacy credential or
 * issuer selector in any entry. `serve` advertises the managed runtime docs contract.
 */
export const managed = true

// The server's SdkPlugins store with the Kilo plugins registered, the seam upstream offers to embedders. The
// plugin loader gives a registered plugin only its Scope, so the host provides the global services that a Kilo
// plugin requires: the Gateway publishes on the global Bus and the agents read the Global paths. In the managed
// account mode the CLI also provides the account controller, only to the plugin that needs it.
type HostServices =
  | Bus.Service
  | Database.Service
  | RetentionRemoval.Service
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
    const { createManagedAccount } = yield* Effect.promise(() => import("./account/managed"))
    const { withStaticKey } = yield* Effect.promise(() => import("./account/static-key"))
    return Layer.effectDiscard(
      Effect.gen(function* () {
        const sdk = yield* SdkPlugins.Service
        const services = Context.pick(
          Bus.Service,
          Database.Service,
          RetentionRemoval.Service,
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
        const registerManaged = (
          plugin: PluginDefinition<HostServices | ManagedAccount>,
          account: ManagedAccountController,
          phase?: "post",
        ) =>
          sdk.register(
            {
              id: plugin.id,
              effect: (context) =>
                timed(
                  plugin.id,
                  plugin.effect(context).pipe(Effect.provideService(ManagedAccount, account), Effect.provide(services)),
                ),
            },
            { phase },
          )
        const credentials = yield* Credential.Service
        const integration = IntegrationID.make(LEGACY_INTEGRATION_ID)
        const legacyAccountPresent = credentials.present?.(integration) ?? Effect.succeed(false)
        const db = (yield* Database.Service).db
        const main = (yield* db.all<{ name: string; file: string }>("PRAGMA database_list").pipe(Effect.orDie))
          .find((entry) => entry.name === "main")
        const database = main?.file ? yield* Effect.promise(() => canonicalLegacyDatabase(main.file)) : undefined
        const legacy = database ? {
          database,
          ids: () => Effect.runPromise(db.all<{ id: string }>(sql`SELECT id FROM credential WHERE integration_id = ${integration}`)
            .pipe(Effect.map((rows) => rows.map((row) => row.id)))),
          remove: (ids: readonly string[]) => Effect.runPromise(credentials.removeIntegration(integration, ids)),
        } : undefined
        // KILO_API_KEY, when set, replaces the managed login for the whole process (see account/static-key.ts).
        const account = {
          ...withStaticKey(createManagedAccount(undefined, () => Effect.runPromise(legacyAccountPresent), legacy)),
          legacyAccountPresent,
        }
        yield* Effect.forEach(KiloPlugins, (plugin) => registerManaged(plugin, account))
        yield* Effect.forEach(KiloPostPlugins, (plugin) => registerManaged(plugin, account, "post"))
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
    Database.node,
    RetentionRemoval.node,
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
export function schedulingEnabled(overrides: string | undefined) {
  const entries = overrides?.split(",").map((flag) => flag.trim()) ?? []
  return !entries.some((flag) => flag === "-automations" || flag === "-schedules")
}

/**
 * Service replacements that the Kilo host gives the server it starts. `createRoutes` applies them after its
 * standard set, so they win: the Kilo plugins, Kilo's app identity and Kilo's config discovery (`kilo2.json`,
 * `.kilo2`, worktree boundary).
 */
export const overrides: LayerNode.Replacements = [
  terminalActivityPty,
  KiloWorkflowDelivery.override,
  LayerNodePlatform.aiClient.replace(LayerNodePlatform.aiClient.mapLayer(KiloGatewayErrors.layer)),
  ModelResolver.node.replace(KiloGatewayModel.resolverNode),
  SessionRunnerModel.node.replace(KiloGatewayModel.node),
  // Publish batched tool-input deltas so clients can show live file paths and diff counts while a write, edit, or patch streams.
  SessionRunnerLLM.node.replace(
    SessionRunnerLLM.node.mapLayer((layer) =>
      layer.pipe(Layer.provide(Layer.succeed(SessionStep.StreamToolInput, true))),
    ),
  ),
  SessionProjector.node.replace(
    KiloSessionTitle.cleanupNode(
      SessionProjector.node.mapLayer(SessionSync.captureLayer).mapLayer(RetentionRemoval.guardLayer),
    ),
  ),
  // Never run broad FFF or Ripgrep file enumeration in home or filesystem root directories,
  // while preserving KILO_DISABLE_FFF / OPENCODE_DISABLE_FFF.
  FileSystemSearch.node.replace(KiloFileSystemSearch.configured({ fff: KiloFileSystemSearch.fffEnabled() })),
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
  // This host routes every `kilo` model through the managed Gateway: its App layer carries the routing capability
  // that `SessionModelRequest` and `Generate` read at construction, so an embedder that never sets it keeps its own
  // configured `kilo` transport instead of failing on a missing managed sender.
  App.node.replace(
    App.configured(KiloApp).mapLayer((layer) =>
      layer.pipe(Layer.provideMerge(Layer.succeed(ManagedGatewayTransport.Routing, true))),
    ),
  ),
  // The host keeps timed Flows and wakeups enabled unless the operator set the kill switch.
  Automation.node.replace(
    Automation.node.mapLayer((layer) => layer.pipe(Layer.provide(
      Layer.effect(Automation.EnabledOverride, Effect.map(Flag.Overrides, schedulingEnabled)),
    ))),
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
  Session.node.replace(KiloSessionRevert.node),
  SessionTitle.node.replace(KiloSessionTitle.node),
  Shell.node.replace(
    makeLocationNode({
      service: Shell.Service,
      deps: [Shell.node.mapLayer((layer) => layer), Job.node],
      layer: Layer.effect(
        Shell.Service,
        Effect.gen(function* () {
          const shell = yield* Shell.Service
          const jobs = yield* Job.Service
          return Shell.Service.of({
            ...shell,
            remove: Effect.fnUntraced(function* (id) {
              // Shell jobs share the shell ID. After exit the job may still be reading the file removal deletes.
              const info = yield* shell.get(id)
              yield* (info.status === "running" ? jobs.cancel(id) : jobs.wait({ id }))
              yield* shell.remove(id)
            }),
          })
        }),
      ),
    }),
  ),
  // kilo_port(unattributed:config:546539fc1643) kilo_port(unattributed:config:8cdbdec70393)
  ConfigDiscovery.node.replace(Layer.succeed(ConfigDiscovery.LayoutService, KiloConfigDiscovery.layout)),
  // A sandboxed tool call spawns, writes and sends HTTP requests inside its sandbox profile.
  // kilo_port(sandbox:b09868b61af4)
  Environment.node.replace(Environment.node.mapLayer(KiloSandbox.environment)),
  Shell.daemonNode.replace(Shell.daemonNode.mapLayer(KiloSandbox.shellDaemon)),
  UtilPlatform.httpClient.replace(
    UtilPlatform.httpClient.mapLayer((layer) => networkHttpLayer.pipe(Layer.provide(layer))),
  ),
]
