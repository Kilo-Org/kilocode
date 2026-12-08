import path from "path"
import { KiloModels } from "@kilocode/gateway-core"
import type { IndexingConfig } from "@kilocode/kilo-indexing/config"
import { EMPTY_KILO_EMBEDDING_MODEL_CATALOG } from "@kilocode/kilo-indexing/embedding-models"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloIndexingRpc } from "@opencode/schema/kilocode/indexing"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Npm } from "@opencode/util/npm"
import { Effect, Option, Stream, type Scope } from "effect"
import { KiloGatewayAccounts } from "../gateway/accounts"
import { ensure } from "./lancedb"
import { primaryWorktree } from "./primary-worktree"
import { IndexingRuntime } from "./runtime"
import { hint, semanticSearch } from "./semantic-search"
import { make as settingsFiles } from "./settings"
import { wasmDirectory } from "./tree-sitter"

// The codebase indexing plugin: one engine per Location in the indexing worker, the
// `kilocode.indexing` RPC (status, warnings, VS Code consent, status and warning events) and the `semantic_search`
// tool. The `indexing` config key comes from the Location config; the `kilo` embedder uses the Gateway account.
export const KiloIndexingPlugin = define<FSUtil.Service | Global.Service | Scope.Scope>({
  id: "kilocode.indexing",
  effect: Effect.fn("KiloIndexingPlugin")(function* (ctx) {
    const global = yield* Global.Service
    const config = yield* Effect.serviceOption(Config.Service)
    const npm = yield* Effect.serviceOption(Npm.Service)
    const run = Effect.runForkWith(yield* Effect.context<never>())
    const directory = ctx.location.directory
    const platform = process.env.KILO_PLATFORM
    const emit: {
      status?: (status: KiloIndexingRpc.Status) => Promise<void>
      warning?: (w: KiloIndexingRpc.Warning) => void
    } = {}
    const state = { enabled: undefined as boolean | undefined, visible: false, key: "" }

    const indexing = Effect.fn("KiloIndexingPlugin.indexing")(function* () {
      if (Option.isNone(config)) return undefined
      return KiloConfigPolicy.indexingConfig(yield* config.value.entries()) as IndexingConfig | undefined
    })

    const log = (level: "debug" | "info" | "warn" | "error", message: string, extra?: Record<string, unknown>) => {
      const effect =
        level === "error"
          ? Effect.logError(message)
          : level === "warn"
            ? Effect.logWarning(message)
            : level === "info"
              ? Effect.logInfo(message)
              : Effect.logDebug(message)
      run(effect.pipe(Effect.annotateLogs({ service: "kilocode-indexing", ...extra })))
    }

    const visible = () => (platform === "vscode" ? runtime.consented() : (state.enabled ?? runtime.ready()))
    const refreshTools = () => {
      const next = visible()
      if (next === state.visible) return
      state.visible = next
      run(ctx.tool.reload())
    }

    // The indexing worker reads the grammar directory from the environment when it starts.
    const wasm = wasmDirectory()
    if (wasm) process.env.KILO_TREE_SITTER_WASM_DIR = wasm

    // A save re-reads the config, also when no config watcher runs; the `config.updated` subscriber below then
    // restarts the engine when the effective `indexing` key changed.
    const holder: { runtime?: IndexingRuntime.Runtime } = {}
    const files = yield* settingsFiles({
      global: global.config,
      project: directory,
      reload: () => {
        const reload = Option.getOrUndefined(config)?.reload
        if (reload) return Effect.runPromise(reload())
        return holder.runtime?.restart() ?? Promise.resolve()
      },
    })
    const runtime = new IndexingRuntime.Runtime({
      directory,
      home: global.home,
      root: path.join(global.state, "indexing"),
      config: async () => {
        const cfg = await Effect.runPromise(indexing())
        state.enabled = cfg?.enabled
        return cfg
      },
      // The `kilo` embedder runs on the Location's Gateway account, read through the account registry: a
      // managed (UTS) account demand-mints its Gateway bearer per engine start, a legacy account hands over
      // its static token. Every other embedder (Ollama, OpenAI, Voyage, and the rest) never sees this: the
      // engine only asks for its own provider.
      auth: async () => {
        const account = await Effect.runPromise(KiloGatewayAccounts.info(directory, "gateway")).catch(() => undefined)
        if (!account) return {}
        return {
          apiKey: account.token,
          baseUrl: account.baseURL,
          ...(account.organizationID ? { organizationId: account.organizationID } : {}),
        }
      },
      catalog: async (auth) => {
        if (!auth.apiKey) return EMPTY_KILO_EMBEDDING_MODEL_CATALOG
        const found = await Effect.runPromise(KiloGatewayAccounts.read(directory)).catch(() => undefined)
        const server = found?.state === "signed_in" ? found.account.baseURL : auth.baseUrl
        if (!server) return EMPTY_KILO_EMBEDDING_MODEL_CATALOG
        const catalog = await Effect.runPromise(
          KiloModels.embeddingModels({ server, version: ctx.app.version }).pipe(Effect.orElseSucceed(() => undefined)),
        )
        if (!catalog) return EMPTY_KILO_EMBEDDING_MODEL_CATALOG
        return {
          defaultModel: catalog.defaultModel,
          models: catalog.models.map((model) => ({ ...model })),
          aliases: { ...catalog.aliases },
        }
      },
      lancedb: (store) => Effect.runPromise(ensure(store, Option.getOrUndefined(npm))),
      primary: (dir) => Effect.runPromise(primaryWorktree(dir)),
      publish: async (status) => {
        refreshTools()
        await emit.status?.(status)
      },
      warning: (item) => emit.warning?.(item),
      log,
    })
    holder.runtime = runtime

    const registration = yield* ctx.rpc
      .register(KiloIndexingRpc.Definition, {
        status: () => Effect.promise(() => runtime.current()),
        warnings: () => Effect.promise(() => runtime.warnings()),
        consent: (input) =>
          Effect.promise(async () => {
            await runtime.consent(input.enabled)
            refreshTools()
            return runtime.current()
          }),
        config: () =>
          Effect.gen(function* () {
            return {
              global: yield* files.read("global").pipe(Effect.orElseSucceed(() => ({}))),
              project: yield* files.read("project").pipe(Effect.orElseSucceed(() => ({}))),
              // No legacy Kilo embedder credential exists in this client; show every non-Kilo embedder as available.
              kilo: false,
            }
          }),
        "config.update": (input, context) =>
          files.write(input.scope, input.config).pipe(
            Effect.as({}),
            Effect.mapError((error) => context.error("write_failed", error.message)),
          ),
      })
      .pipe(Effect.orDie)
    emit.status = (status) => Effect.runPromise(registration.events.emit("status", { status }).pipe(Effect.ignore))
    emit.warning = (item) => run(registration.events.emit("warning", item).pipe(Effect.ignore))

    const tool = semanticSearch({
      directory,
      assert: (input) => ctx.permission.assert(input),
      search: (query, prefix) => runtime.search(query, prefix),
      current: () => runtime.current(),
    })
    const initial = yield* indexing()
    state.key = JSON.stringify(initial)
    state.enabled = initial?.enabled
    // A new worktree session plans its first step at once, so resolve the checkout that keys consent first.
    if (platform === "vscode") yield* Effect.promise(() => runtime.resolveProject())
    state.visible = visible()
    // The tool is offered while indexing is enabled for the Location (VS Code: while
    // the project has consent), and glob and grep then point to it.
    yield* ctx.tool.transform((editor) => {
      if (!state.visible) return
      editor.add(tool)
      for (const id of ["glob", "grep"])
        editor.update(id, (item) => {
          item.description = `${item.description}\n${hint}`
        })
    })

    yield* Effect.addFinalizer(() => Effect.promise(() => runtime.dispose()))

    yield* Effect.promise(() => runtime.init()).pipe(Effect.forkScoped)

    // A changed `indexing` key restarts the engine with the new settings.
    yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const key = JSON.stringify(yield* indexing())
          if (key === state.key) return
          state.key = key
          yield* Effect.promise(() => runtime.restart())
          refreshTools()
        }),
      ),
      Effect.ignore,
      Effect.forkScoped,
    )
  }),
})
