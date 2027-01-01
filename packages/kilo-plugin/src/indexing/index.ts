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
import {
  byokBlocked,
  organizationPolicyKey,
  organizationPolicyState,
  refreshOrganizationPolicy,
  subscribeOrganizationPolicy,
  type OrganizationPolicySnapshot,
} from "../gateway/organization-policy"
import { ensure } from "./lancedb"
import { hasOtherIndexingProvider } from "./indexing-auth"
import { primaryWorktree } from "./primary-worktree"
import { IndexingRuntime } from "./runtime"
import { hint, semanticSearch } from "./semantic-search"
import { make as settingsFiles } from "./settings"
import { wasmDirectory } from "./tree-sitter"

// The codebase indexing plugin: one engine per Location in the indexing worker, the
// `kilocode.indexing` RPC (status, warnings, VS Code consent, status and warning events) and the `semantic_search`
// tool. The `indexing` config key comes from the Location config; the `kilo` embedder uses the Gateway account.
/**
 * An account-signed-in Location whose policy has not settled yet. Codebase indexing starts before the
 * organization policy plugin (a `KiloPlugins` entry before `KiloPostPlugins`), so the pre-settlement read must
 * fail closed rather than treat the default `personal` as a verified policy.
 */
const UNSETTLED: OrganizationPolicySnapshot = { state: "unavailable", organizationID: null, accountVersion: null }

/** A transient policy failure revalidates after this long, doubling up to the cap while the endpoint stays down. */
const POLICY_RETRY_INITIAL_MS = 1_000
const POLICY_RETRY_MAX_MS = 60_000

/**
 * The policy this Location may enforce now. A published snapshot wins; otherwise a signed-in account or a
 * registered managed account host is unverified (fail closed), never `personal`. The managed host stays
 * unverified even while the registry hides its identity, such as a signed-out store or an account whose
 * required organization is not selected yet.
 */
export function settledPolicy(
  directory: string,
  account: KiloGatewayAccounts.Identity | undefined,
): OrganizationPolicySnapshot {
  const published = organizationPolicyState(directory)
  if (published) return published
  return account || KiloGatewayAccounts.managed(directory) ? UNSETTLED : { state: "personal" }
}

/**
 * Whether the embedder a config resolves to is forbidden now. The managed account's pinned Gateway transport
 * is the only exemption; a user's own `kilo.apiKey` or custom `kilo.baseUrl` is a client credential and stays
 * subject to the policy.
 */
export function blockedByPolicy(
  config: IndexingConfig | undefined,
  policy: OrganizationPolicySnapshot,
  account: KiloGatewayAccounts.Identity | undefined,
  now = Date.now(),
): boolean {
  if (!config || !byokBlocked(policy, now)) return false
  // The same implicit default the engine resolves: `kilo` when the account supplies the bearer and no other
  // embedder is configured.
  const provider = config.provider ?? (account && !hasOtherIndexingProvider(config) ? "kilo" : "openai")
  if (provider !== "kilo" || !account) return true
  return config.kilo?.apiKey !== undefined || config.kilo?.baseUrl !== undefined
}

/**
 * The `indexing` config the engine may actually run. A forbidden embedder is disabled here; the VS Code
 * consent override cannot turn it back on because the runtime checks `blockedByPolicy` again after consent.
 * The managed account then pins the resolved Kilo transport: its gateway base replaces a configured
 * `kilo.baseUrl` and its organization replaces a configured `kilo.organizationId` (removed on personal), so
 * the managed bearer can never reach a user-configured origin or organization.
 */
export function effectiveIndexingConfig(
  config: IndexingConfig | undefined,
  policy: OrganizationPolicySnapshot,
  account: KiloGatewayAccounts.Identity | undefined,
  now = Date.now(),
): IndexingConfig | undefined {
  if (!config) return config
  if (blockedByPolicy(config, policy, account, now)) return { ...config, enabled: false }
  const implicit = config.provider === undefined && account !== undefined && !hasOtherIndexingProvider(config)
  if (config.provider !== "kilo" && !implicit) return config
  if (!account || config.kilo?.apiKey !== undefined) return config
  const kilo = { ...config.kilo }
  delete kilo.organizationId
  return {
    ...config,
    provider: "kilo",
    kilo: {
      ...kilo,
      baseUrl: account.baseURL,
      ...(account.organizationID ? { organizationId: account.organizationID } : {}),
    },
  }
}

export const KiloIndexingPlugin = define<FSUtil.Service | Global.Service | Scope.Scope>({
  id: "kilocode.indexing",
  effect: Effect.fn("KiloIndexingPlugin")(function* (ctx) {
    const global = yield* Global.Service
    const config = yield* Effect.serviceOption(Config.Service)
    const npm = yield* Effect.serviceOption(Npm.Service)
    const run = Effect.runForkWith(yield* Effect.context<never>())
    const directory = ctx.location.directory
    const platform = process.env.KILO_PLATFORM
    // The registry identity without a bearer, for the config and policy callbacks that run outside an Effect.
    const read = (dir: string) => Effect.runPromise(KiloGatewayAccounts.read(dir)).catch(() => undefined)
    const identity = async (dir: string) => {
      const found = await read(dir)
      return found?.state === "signed_in" ? found.account : undefined
    }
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
        const account = await identity(directory)
        const effective = effectiveIndexingConfig(cfg, settledPolicy(directory, account), account)
        state.enabled = effective?.enabled
        return effective
      },
      // The VS Code consent override forces `enabled`, so the policy is checked again here, after consent and
      // before any worker starts: a consented project cannot run a forbidden embedder.
      blocked: async () => {
        const cfg = await Effect.runPromise(indexing())
        const account = await identity(directory)
        return blockedByPolicy(cfg, settledPolicy(directory, account), account)
      },
      // Every third-party embedding dispatch rechecks the live policy through the worker: an out-of-process
      // `kilo account select-organization` writes the shared store without an in-process event, so the engine
      // must revalidate before it sends the next batch of source text. A guarded worker is a third-party embedder
      // by construction (only those start one), so the answer never consults the current config: a switch to the
      // managed `kilo` embedder cannot re-authorize an already running third-party worker.
      verify: async () => {
        const snapshot = await Effect.runPromise(refreshOrganizationPolicy(directory))
        return !byokBlocked(snapshot)
      },
      // The `kilo` embedder runs on the Location's Gateway account, read through the account registry: a
      // managed (UTS) account demand-mints its Gateway bearer per engine start, a legacy account hands over
      // its static token. Every other embedder (Ollama, OpenAI, Voyage, and the rest) never sees this: the
      // engine only asks for its own provider.
      auth: async () => {
        const found = await read(directory)
        if (found?.state !== "signed_in") return {}
        const account = found.account
        const token = await Effect.runPromise(
          KiloGatewayAccounts.mint(directory, "gateway", {
            key: account.key,
            organizationID: account.organizationID,
          }),
        ).catch(() => undefined)
        if (!token) return {}
        return {
          apiKey: token,
          baseUrl: account.baseURL,
          key: account.key,
          managed: account.managed === true,
          ...(account.organizationID ? { organizationId: account.organizationID } : {}),
        }
      },
      // A remint is bound to the identity the engine started under: a different account, organization, or
      // gateway answers nothing, so no bearer is paired with another identity.
      remint: async (expected) => {
        const found = await read(directory)
        if (found?.state !== "signed_in") return undefined
        const account = found.account
        if (
          account.key !== expected.key ||
          account.organizationID !== expected.organizationID ||
          account.baseURL !== expected.baseURL
        )
          return undefined
        return Effect.runPromise(
          KiloGatewayAccounts.mint(directory, "gateway", {
            key: account.key,
            organizationID: account.organizationID,
          }),
        ).catch(() => undefined)
      },
      catalog: async (auth) => {
        if (!auth.apiKey) return EMPTY_KILO_EMBEDDING_MODEL_CATALOG
        const found = await Effect.runPromise(KiloGatewayAccounts.read(directory)).catch(() => undefined)
        const server = found?.state === "signed_in" ? found.account.baseURL : auth.baseUrl
        if (!server) return EMPTY_KILO_EMBEDDING_MODEL_CATALOG
        const catalog = await Effect.runPromise(
          KiloModels.embeddingModels({
            server,
            version: ctx.app.version,
            pinned: found?.state === "signed_in" && found.account.managed === true,
          }).pipe(Effect.orElseSucceed(() => undefined)),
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
              // The Kilo embedder is available exactly while the Location is signed in; reading the registry
              // identity mints no bearer.
              kilo: (yield* KiloGatewayAccounts.read(directory)).state === "signed_in",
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

    // A published policy is a live restriction: restart now so a newly forbidden embedder stops (a consenting
    // VS Code project included) and a lifted one starts again. A verified policy also stops authorizing at
    // `expiresAt` without a new publication, so a timer revalidates and restarts the engine at that instant.
    // Closing the Location must cancel every queued restart and timer: a refresh that was in flight at close
    // would otherwise rearm the timer and restart a disposed engine.
    let disposed = false
    let restarts: Promise<unknown> = Promise.resolve()
    const restartForPolicy = () => {
      restarts = restarts
        .then(() => (disposed ? undefined : runtime.restart()))
        .catch(() => undefined)
        .then(() => {
          if (!disposed) refreshTools()
        })
      return restarts
    }
    // A sign-out or organization switch settles as an account change: restart at once so the worker drops the
    // previous account's bearer and organization, and the next engine start demand-mints for the new account
    // (the embedder itself is constructed per engine start, so a restart is its remint boundary).
    const unsubscribe = KiloGatewayAccounts.subscribe(directory, () => {
      void restartForPolicy()
    })
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe))

    let expiry: ReturnType<typeof setTimeout> | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let retryDelay = POLICY_RETRY_INITIAL_MS
    const clearExpiry = () => {
      if (expiry) {
        clearTimeout(expiry)
        expiry = undefined
      }
    }
    const clearRetry = () => {
      if (retry) {
        clearTimeout(retry)
        retry = undefined
      }
    }
    // An unverified policy after a transient failure must not stop indexing forever: a bounded backoff
    // revalidates until the endpoint recovers, and any settled snapshot resets the delay.
    const scheduleRetry = () => {
      if (disposed) return
      const delay = retryDelay
      retryDelay = Math.min(retryDelay * 2, POLICY_RETRY_MAX_MS)
      retry = setTimeout(() => {
        retry = undefined
        void Effect.runPromise(refreshOrganizationPolicy(directory))
          .catch(() => organizationPolicyState(directory))
          .then((snapshot) => {
            if (disposed) return
            rearm(snapshot)
            return restartForPolicy()
          })
      }, delay)
    }
    const rearm = (settled = organizationPolicyState(directory)) => {
      if (disposed) return
      clearExpiry()
      clearRetry()
      if (!settled) return
      if (settled.state === "unavailable") {
        scheduleRetry()
        return
      }
      retryDelay = POLICY_RETRY_INITIAL_MS
      const at = settled.state === "active" || settled.state === "disabled" ? settled.expiresAt : undefined
      if (at === undefined) return
      const delay = at - Date.now()
      // Already expired: the publication that observed it settled a new snapshot, which rearm follows instead.
      if (delay <= 0 || delay > 2 ** 31 - 1) return
      expiry = setTimeout(() => {
        expiry = undefined
        // Revalidate before restarting: an idle IDE would otherwise restart against the same expired snapshot and
        // stay disabled forever, even when the organization still permits its embedder.
        void Effect.runPromise(refreshOrganizationPolicy(directory))
          .catch(() => organizationPolicyState(directory))
          .then((snapshot) => {
            if (disposed) return
            rearm(snapshot)
            return restartForPolicy()
          })
      }, delay)
    }
    let policyKey = organizationPolicyKey(settledPolicy(directory, undefined))
    const unsubscribePolicy = subscribeOrganizationPolicy(directory, (snapshot) => {
      rearm(snapshot)
      const next = organizationPolicyKey(snapshot)
      if (next === policyKey) return
      policyKey = next
      return restartForPolicy()
    })
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        disposed = true
        unsubscribePolicy()
        clearExpiry()
        clearRetry()
      }),
    )
    rearm()
  }),
})
