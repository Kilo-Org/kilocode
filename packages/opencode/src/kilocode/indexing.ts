import z from "zod"
import path from "path"
import { realpathSync } from "node:fs"
import { Effect, Schema } from "effect"
import {
  KILO_INDEXING_FEATURE,
  type EmbeddingTransport,
  type IndexingConfigInput,
  type IndexingTelemetryEvent,
  type VectorStoreSearchResult,
} from "@kilocode/kilo-indexing/engine"
import { toIndexingConfigInput, type IndexingConfig } from "@kilocode/kilo-indexing/config"
import { hasIndexingPlugin } from "@kilocode/kilo-indexing/detect"
import { IndexingStatus, disabledIndexingStatus } from "@kilocode/kilo-indexing/status"
import { Telemetry } from "@kilocode/kilo-telemetry"
import { fetchKiloEmbeddingModelCatalog, HEADER_FEATURE, resolveKiloGatewayBaseUrl } from "@kilocode/kilo-gateway"
import { allowed, message } from "@opencode-ai/core/kilocode/fff"
import { Instance } from "@/kilocode/instance"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { AppRuntime } from "@/effect/app-runtime"
import { Auth } from "@/auth"
import { makeRuntime } from "@/effect/run-service"
import { InstanceRef } from "@/effect/instance-ref"
import { registerDisposer } from "@/effect/instance-registry"
import { Global } from "@opencode-ai/core/global"
import * as Log from "@opencode-ai/core/util/log"
import { NamedError } from "@opencode-ai/core/util/error"
import type { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { WorkspaceContext } from "@/control-plane/workspace-context"
import { Event as IndexingEvent, Warning as IndexingWarningEvent } from "./indexing-event"
import { indexingWarningKey, type IndexingWarning } from "./indexing-warning"
import { IndexingWorker } from "./indexing-worker-client"
import { LanceDBRuntime } from "./lancedb"
import { indexingWithKiloDefault, resolveKiloIndexingAuth, type KiloIndexingAuth } from "./indexing-auth"
import { primaryWorktree } from "./primary-worktree"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import { serveAccount } from "@/kilocode/account/serve"
import { AccountError, GatewayReauthorizationRequired } from "@/kilocode/account/uts"
import { MAX_RETRY_AFTER_SECONDS } from "@/kilocode/account/wire"
import { gatewayBase } from "@/kilocode/provider/uts-gateway"

const log = Log.create({ service: "kilocode-indexing" })
const auth = makeRuntime(Auth.Service, Auth.defaultLayer)
const consent = new Map<string, boolean>()
const missing = () => disabledIndexingStatus("Indexing plugin is not enabled for this workspace.")
const noWorkspace = () =>
  disabledIndexingStatus("Codebase indexing is disabled because no workspace folder is open in VS Code.")
const unsafeRoot = () => disabledIndexingStatus(message)
const noConsent = () =>
  disabledIndexingStatus("Codebase indexing is disabled until you enable it for this project in Kilo Settings.")
const signIn = "Sign in to Kilo to use codebase indexing. Run `kilo account login`."
const reconnect = "Reconnect to Kilo to use codebase indexing. Run `kilo account logout`, then `kilo account login`."
const ACCOUNT_CHECK_MS = 1_000

class IndexingAccountProblem extends Error {
  constructor(message: string, readonly retryAfter?: number) {
    super(message)
  }
}

function accountProblem(err: unknown) {
  if (err instanceof IndexingAccountProblem) return err
  if (err instanceof GatewayReauthorizationRequired) return new IndexingAccountProblem(reconnect)
  if (err instanceof ManagedInference.ManagedInferenceError) return new IndexingAccountProblem(err.message)
  if (err instanceof AccountError) {
    switch (err.reason) {
      case "inactive":
      case "reconnect_required":
      case "revocation_pending":
        return new IndexingAccountProblem(reconnect)
      case "rate_limited":
        return new IndexingAccountProblem(
          "Kilo is temporarily limiting requests. Codebase indexing will retry.",
          err.retryAfterSeconds ?? 1,
        )
      case "unavailable":
      case "account_busy":
      case "store_unavailable":
        return new IndexingAccountProblem(
          "Kilo is temporarily unavailable. Codebase indexing will retry.",
          err.retryAfterSeconds ?? 1,
        )
      default:
        return new IndexingAccountProblem("Kilo refused to authorize codebase indexing. Check your account and settings.")
    }
  }
  return new IndexingAccountProblem("Kilo is temporarily unavailable. Codebase indexing will retry.", 1)
}

type IndexingAccount = { version: string } | { disabled?: true; problem: IndexingAccountProblem }

async function readIndexingAccount(): Promise<IndexingAccount> {
  try {
    const { state } = await serveAccount.read()
    if (state.state === "signed_in") return { version: state.version }
    if (state.state === "signed_out") return { disabled: true, problem: new IndexingAccountProblem(signIn) }
    if (state.state === "pending") {
      return { disabled: true, problem: new IndexingAccountProblem("Kilo sign-in is in progress.") }
    }
    return { problem: accountProblem(new AccountError("", state.reason, state.retryAfterSeconds)) }
  } catch (err) {
    return { problem: accountProblem(err) }
  }
}

function accountRevision() {
  try {
    return serveAccount.revision()
  } catch {
    return undefined
  }
}

function retrySeconds(value?: string) {
  if (!value) return 1
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1_000)
  return Math.max(1, Math.min(MAX_RETRY_AFTER_SECONDS, seconds || 1))
}

export const IndexingModelError = NamedError.create("IndexingModelError", {
  model: Schema.String,
})

const baselineDirectory = Effect.fn("KiloIndexing.baselineDirectory")(function* (dir: string) {
  if (Instance.project.vcs !== "git") return undefined
  const checkout = path.resolve(Instance.worktree)
  const main = yield* primaryWorktree(checkout)
  if (!main || checkout === main) return undefined

  const scope = path.relative(checkout, path.resolve(dir))
  if (scope === ".." || scope.startsWith(`..${path.sep}`) || path.isAbsolute(scope)) return undefined

  const baseline = path.resolve(main, scope)
  if (baseline === path.resolve(dir)) return undefined
  return baseline
})

function failed(err: unknown): z.infer<typeof IndexingStatus> {
  const base = IndexingModelError.isInstance(err)
    ? `Invalid indexing.model "${err.data.model}"`
    : err instanceof Error
      ? err.message
      : String(err)
  const text = base.startsWith("Failed to initialize:") ? base : `Failed to initialize: ${base}`

  return {
    state: "Error",
    message: text,
    processedFiles: 0,
    totalFiles: 0,
    percent: 0,
  }
}

function pending(): z.infer<typeof IndexingStatus> {
  return {
    state: "In Progress",
    message: "Indexing is initializing.",
    processedFiles: 0,
    totalFiles: 0,
    percent: 0,
  }
}

async function kiloAuth(cfg: Config.Info): Promise<KiloIndexingAuth> {
  if (usesManagedKiloAccount()) return { managed: true }
  const info = await auth.runPromise((svc) => svc.get("kilo"))
  return resolveKiloIndexingAuth({ config: cfg, auth: info })
}

function enrichKilo(input: IndexingConfigInput, auth: KiloIndexingAuth) {
  if (input.embedderProvider !== "kilo") return input
  if (auth.managed) return { ...input, kiloApiKey: undefined, kiloBaseUrl: undefined, kiloOrganizationId: undefined }

  return {
    ...input,
    kiloApiKey: input.kiloApiKey ?? auth.apiKey,
    kiloBaseUrl: input.kiloBaseUrl ?? auth.baseUrl,
    kiloOrganizationId: input.kiloOrganizationId ?? auth.organizationId,
  }
}

function embedding(input: IndexingConfigInput) {
  if (input.embedderProvider === "kilo") {
    const url = resolveKiloGatewayBaseUrl({ baseURL: input.kiloBaseUrl, token: input.kiloApiKey })
    return ManagedInference.kilo(input.kiloApiKey, input.kiloOrganizationId, URL.parse(url))
  }
  if (input.embedderProvider === "ollama")
    return {
      local: ManagedInference.endpointCredential(input.ollamaBaseUrl ? URL.parse(input.ollamaBaseUrl) : undefined),
    }
  if (input.embedderProvider === "openai-compatible")
    return {
      local:
        !!input.openAiCompatibleApiKey?.trim() ||
        ManagedInference.endpointCredential(
          input.openAiCompatibleBaseUrl ? URL.parse(input.openAiCompatibleBaseUrl) : undefined,
        ),
    }
  return { local: true }
}

async function model(input: IndexingConfigInput, managedBaseURL?: string, signal?: AbortSignal) {
  if (input.embedderProvider !== "kilo" || !input.enabled) return input

  const catalog = await fetchKiloEmbeddingModelCatalog(
    managedBaseURL
      ? {
          managedBaseURL,
          signal,
          attempts: 1,
          onError(issue) {
            const status = issue.status
            const retry = status === undefined || status === 408 || status === 425 || status === 429 || status >= 500
            throw new IndexingAccountProblem(issue.message, retry ? retrySeconds(issue.retryAfter) : undefined)
          },
        }
      : { baseURL: input.kiloBaseUrl, token: input.kiloApiKey },
  )

  if (input.modelId) {
    const id = catalog.aliases[input.modelId] ?? input.modelId
    const chosen = catalog.models.find((item) => item.id === id)
    if (catalog.models.length > 0 && !chosen) {
      throw new IndexingModelError({ model: input.modelId })
    }
    if (chosen) {
      return {
        ...input,
        modelId: chosen.id,
        modelDimension: chosen.dimension,
        searchMinScore: input.searchMinScore ?? chosen.scoreThreshold,
      }
    }
  }

  const fallback = catalog.aliases[catalog.defaultModel] ?? catalog.defaultModel
  const found = catalog.models.find((item) => item.id === fallback)
  if (!found) {
    if (input.modelId || input.modelDimension) {
      log.warn("ignoring unsupported Kilo embedding model configuration", { model: input.modelId })
    }
    return { ...input, modelId: undefined, modelDimension: undefined }
  }

  return {
    ...input,
    modelId: found.id,
    modelDimension: found.dimension,
    searchMinScore: input.searchMinScore ?? found.scoreThreshold,
  }
}

function trackTelemetry(event: IndexingTelemetryEvent): void {
  if (event.type === "started") {
    Telemetry.trackIndexingStarted({
      trigger: event.trigger,
      source: event.source,
      mode: event.mode,
      provider: event.provider,
      vectorStore: event.vectorStore,
      modelId: event.modelId,
    })
    return
  }

  if (event.type === "completed") {
    Telemetry.trackIndexingCompleted({
      trigger: event.trigger,
      source: event.source,
      mode: event.mode,
      provider: event.provider,
      vectorStore: event.vectorStore,
      modelId: event.modelId,
      filesIndexed: event.filesIndexed,
      filesDiscovered: event.filesDiscovered,
      totalBlocks: event.totalBlocks,
      batchErrors: event.batchErrors,
    })
    return
  }

  if (event.type === "file_count") {
    Telemetry.trackIndexingFileCount({
      source: event.source,
      mode: event.mode,
      provider: event.provider,
      vectorStore: event.vectorStore,
      modelId: event.modelId,
      discovered: event.discovered,
      candidate: event.candidate,
    })
    return
  }

  if (event.type === "batch_retry") {
    Telemetry.trackIndexingBatchRetry({
      source: event.source,
      mode: event.mode,
      provider: event.provider,
      vectorStore: event.vectorStore,
      modelId: event.modelId,
      attempt: event.attempt,
      maxRetries: event.maxRetries,
      batchSize: event.batchSize,
      error: event.error,
    })
    return
  }

  Telemetry.trackIndexingError({
    source: event.source,
    trigger: event.trigger,
    mode: event.mode,
    provider: event.provider,
    vectorStore: event.vectorStore,
    modelId: event.modelId,
    location: event.location,
    error: event.error,
    retryCount: event.retryCount,
    maxRetries: event.maxRetries,
  })
}

export namespace KiloIndexing {
  export const Status = IndexingStatus
  export type Status = z.infer<typeof Status>

  export function input(config?: IndexingConfig, global?: IndexingConfig) {
    return toIndexingConfigInput({
      ...config,
      enabled: config?.enabled ?? global?.enabled ?? false,
    })
  }

  type Entry = {
    engine?: IndexingWorker.Driver
    initialized?: boolean
    current(): Status
    warnings(): IndexingWarning[]
    scope(workspace: WorkspaceV2.ID | undefined): void
    publish(): Promise<void>
    dispose(): Promise<void>
  }

  type Cache = {
    promise: Promise<Entry>
    ready: Promise<Entry>
    resolve(entry: Entry): void
    reject(err: unknown): void
    entry?: Entry
    disposed?: boolean
    controller: AbortController
    managed?: { revision?: string; retryAfter?: number; timer?: ReturnType<typeof setTimeout> }
  }

  export const Event = IndexingEvent
  export const Warning = IndexingWarningEvent

  const cache = new Map<string, Cache>()
  const projects = new Map<string, string>()

  const inert = async (current: () => Status): Promise<Entry> => {
    const publish = async () => {
      await Bus.publish(Instance.current, Event, { status: current() })
    }

    return {
      current,
      warnings: () => [],
      scope() {},
      publish,
      async dispose() {},
    }
  }

  function track(hit: Cache, entry: Entry) {
    if (!hit.entry) hit.resolve(entry)
    hit.entry = entry
    if (hit.disposed) void entry.dispose()
    return entry
  }

  const boot = async (hit: Cache): Promise<Entry> => {
    const instance = Instance.current
    const dir = instance.directory
    if (process.env["KILO_DISABLE_CODEBASE_INDEXING"] === "vscode-no-workspace") {
      return track(hit, await inert(() => noWorkspace()))
    }
    try {
      if (!allowed(realpathSync.native(dir))) return track(hit, await inert(() => unsafeRoot()))
    } catch (err) {
      log.warn("indexing directory resolution failed", { err, workspacePath: dir })
      return track(hit, await inert(() => failed(err)))
    }
    const startup = await AppRuntime.runPromise(
      Effect.gen(function* () {
        const baseline = yield* baselineDirectory(dir)
        const cfg = yield* Config.Service.use((svc) => svc.get())
        return { baseline, cfg }
      }),
    )
    const baseline = startup.baseline
    const cfg = startup.cfg
    const project = (await AppRuntime.runPromise(primaryWorktree(dir))) ?? dir
    projects.set(dir, project)
    if (process.env["KILO_PLATFORM"] === "vscode" && !consent.get(project)) {
      return track(hit, await inert(() => noConsent()))
    }
    if (!hasIndexingPlugin(cfg.plugin)) {
      return track(hit, await inert(() => missing()))
    }

    log.info("initializing project indexing", { workspacePath: dir, baselineDirectory: baseline })
    const root = path.join(Global.Path.state, "indexing")
    const auth = await kiloAuth(cfg)
    const globalConfig = await AppRuntime.runPromise(Config.Service.use((svc) => svc.getGlobal()))
    const global = globalConfig.indexing
    const merged = indexingWithKiloDefault({ ...global, ...cfg.indexing }, auth) ?? {}
    const indexingConfig = input(
      { ...merged, enabled: process.env["KILO_PLATFORM"] === "vscode" ? true : merged.enabled },
      global,
    )
    const resolved = enrichKilo(indexingConfig, auth)
    const managedBaseURL =
      resolved.enabled && auth.managed && resolved.embedderProvider === "kilo" ? gatewayBase() : undefined
    const authorize = async () => {
      await AppRuntime.runPromise(
        Effect.gen(function* () {
          const auth = yield* Auth.Service
          const config = yield* Config.Service
          const credential = managedBaseURL ? ManagedInference.gateway(undefined, undefined, true) : embedding(resolved)
          yield* ManagedInference.check(auth, config)({ credential })
        }).pipe(Effect.provideService(InstanceRef, instance)),
      )
    }
    let cfgInput: IndexingConfigInput
    let transport: EmbeddingTransport = { beforeEmbedding: authorize }
    let dispatchProblem: IndexingAccountProblem | undefined
    try {
      if (managedBaseURL) {
        hit.managed = { revision: accountRevision() }
        const account = await readIndexingAccount()
        if ("problem" in account) {
          const { problem } = account
          hit.managed.retryAfter = problem.retryAfter
          return track(hit, await inert(() => (account.disabled ? disabledIndexingStatus(problem.message) : failed(problem))))
        }
        const endpoint = managedBaseURL.replace(/\/$/, "") + "/embeddings"
        transport = {
          async managed(body, signal) {
            dispatchProblem = undefined
            const dispatchSignal = AbortSignal.any([hit.controller.signal, signal])
            try {
              dispatchSignal.throwIfAborted()
              await authorize()
              dispatchSignal.throwIfAborted()
              const response = await serveAccount.gateway(account.version, endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json", [HEADER_FEATURE]: KILO_INDEXING_FEATURE },
                body,
                signal: dispatchSignal,
              })
              if (response.status === 401 || response.status === 403) {
                void response.body?.cancel().catch(() => {})
                throw new IndexingAccountProblem(reconnect)
              }
              if (response.status === 429 || response.status === 408 || response.status >= 500) {
                dispatchProblem = new IndexingAccountProblem(
                  "Kilo embeddings are temporarily unavailable. Codebase indexing will retry.",
                  retrySeconds(response.headers.get("Retry-After") ?? undefined),
                )
              }
              return response
            } catch (err) {
              dispatchProblem = accountProblem(err)
              throw dispatchProblem
            }
          },
        }
      } else if (resolved.enabled && resolved.embedderProvider === "kilo") {
        await authorize()
      }
      cfgInput = await model(
        resolved,
        managedBaseURL,
        managedBaseURL ? AbortSignal.any([hit.controller.signal, AbortSignal.timeout(10_000)]) : undefined,
      )
    } catch (err) {
      if (hit.managed && err instanceof IndexingAccountProblem) hit.managed.retryAfter = err.retryAfter
      log.warn("indexing model resolution failed", { err })
      return track(hit, await inert(() => failed(err)))
    }
    const workspaces = new Set<WorkspaceV2.ID | undefined>([WorkspaceContext.workspaceID])
    const box = { status: pending() }
    const warnings = new Map<string, IndexingWarning>()
    const delivery = {
      last: undefined as Status | undefined,
      task: Promise.resolve(),
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
      time: 0,
    }
    const current = () => box.status
    let disposed = false

    const same = (left: Status | undefined, right: Status) =>
      left?.state === right.state &&
      left.message === right.message &&
      left.processedFiles === right.processedFiles &&
      left.totalFiles === right.totalFiles &&
      left.percent === right.percent
    const report = Instance.bind((next = current()) => {
      delivery.task = delivery.task
        .then(async () => {
          if (disposed || same(delivery.last, next)) return
          await Bus.publish(Instance.current, Event, { status: next })
          delivery.last = next
        })
        .catch((err) => {
          log.error("failed to publish indexing status", { err })
        })
      return delivery.task
    })
    const clear = () => {
      if (!delivery.timer) return
      clearTimeout(delivery.timer)
      delivery.timer = undefined
    }
    const status = Instance.bind((next: Status) => {
      if (disposed) return
      const previous = current()
      box.status = next
      if (same(previous, next)) return
      const immediate = previous.state !== next.state || next.state !== "In Progress"
      if (immediate) {
        clear()
        delivery.time = Date.now()
        void report(next)
        return
      }
      if (delivery.timer) return
      const delay = Math.max(0, 250 - (Date.now() - delivery.time))
      if (delay === 0) {
        delivery.time = Date.now()
        void report(next)
        return
      }
      delivery.timer = setTimeout(
        Instance.bind(() => {
          delivery.timer = undefined
          delivery.time = Date.now()
          void report()
        }),
        delay,
      )
    })
    const telemetry = Instance.bind((event: IndexingTelemetryEvent) => {
      if (disposed) return
      trackTelemetry(event)
    })
    const warning = Instance.bind((item: IndexingWarning) => {
      if (disposed) return
      const key = indexingWarningKey(item)
      if (warnings.has(key)) return
      warnings.set(key, item)
      void Promise.all(
        [...workspaces].map((workspaceID) =>
          WorkspaceContext.provide({
            workspaceID,
            fn: () => Bus.publish(Instance.current, Warning, item),
          }),
        ),
      ).catch((err) => {
        log.error("failed to publish indexing warning", { err, workspacePath: dir })
      })
    })
    const output = Instance.bind((event: Parameters<IndexingWorker.Hooks["log"]>[0]) => {
      if (disposed) return
      log[event.level](event.message, { source: "worker", workspacePath: dir })
    })
    const base: Entry = {
      current,
      warnings: () => [...warnings.values()],
      scope: (workspaceID) => workspaces.add(workspaceID),
      publish: () => report(),
      async dispose() {
        if (disposed) return
        disposed = true
        clear()
        base.initialized = false
        await base.engine?.dispose().catch((err) => {
          log.warn("failed to dispose project indexing worker", { err, workspacePath: dir })
        })
      },
    }
    const failure = Instance.bind((err: unknown) => {
      if (disposed) return
      base.initialized = false
      log.error("project indexing worker failed", { err, workspacePath: dir })
      status(failed(err))
    })
    track(hit, base)
    await report()

    if (hit.disposed) return base

    if (!cfgInput.enabled) {
      box.status = disabledIndexingStatus()
      await report()
      return base
    }

    const err = await LanceDBRuntime.ensure(cfgInput.vectorStoreProvider)
      .then(async () => {
        if (hit.disposed) return
        const engine = IndexingWorker.create(dir, root, { status, telemetry, warning, log: output, failure, transport })
        base.engine = engine
        box.status = await engine.init(cfgInput, baseline)
        base.initialized = true
      })
      .then(
        () => undefined,
        (err) => err,
      )
    if (hit.disposed) return base

    if (err) {
      await base.engine?.dispose().catch((disposeErr) => {
        log.warn("failed to dispose failed project indexing worker", { err: disposeErr, workspacePath: dir })
      })
      base.engine = undefined
      if (hit.managed) hit.managed.retryAfter = dispatchProblem?.retryAfter
      const next = failed(dispatchProblem ?? err)
      status(next)
      log.error("project indexing initialization failed", {
        err,
        workspacePath: dir,
      })
      await report(next)
      return base
    }

    log.info("project indexing initialized", {
      workspacePath: dir,
      state: current().state,
    })
    await report()

    return base
  }

  function retire(hit: Cache) {
    hit.disposed = true
    hit.controller.abort()
    clearTimeout(hit.managed?.timer)
    return hit.entry?.dispose()
  }

  function watch(dir: string, hit: Cache, attempt: number, retryAt?: number) {
    const managed = hit.managed
    if (!managed || hit.disposed) return
    if (retryAt === undefined && managed.retryAfter !== undefined) {
      const retryMs = Math.max(managed.retryAfter * 1_000, Math.min(30_000, 1_000 * 2 ** attempt))
      retryAt = performance.now() + retryMs
    }
    const remaining = retryAt === undefined ? ACCOUNT_CHECK_MS : retryAt - performance.now()
    managed.timer = setTimeout(
      Instance.bind(async () => {
        if (hit.disposed) return
        const revision = accountRevision()
        const changed = revision !== undefined && revision !== managed.revision
        if (!changed && (retryAt === undefined || performance.now() < retryAt)) {
          watch(dir, hit, attempt, retryAt)
          return
        }
        const replacement = start(dir, changed ? 0 : Math.min(attempt + 1, 5), retire(hit))
        await replacement.promise
          .then((entry) => entry.publish())
          .catch((err) => log.error("failed to rebuild indexing", { err }))
      }),
      Math.max(0, Math.min(remaining, ACCOUNT_CHECK_MS)),
    )
    managed.timer.unref()
  }

  function start(dir: string, attempt = 0, retiring?: Promise<void>) {
    const gate = Promise.withResolvers<Entry>()
    void gate.promise.catch(() => {})
    const next: Cache = {
      ready: gate.promise,
      resolve: gate.resolve,
      reject: gate.reject,
      controller: new AbortController(),
      promise: Promise.resolve(retiring)
        .then(Instance.bind(() => boot(next)))
        .then(Instance.bind(async (entry) => {
          if (next.disposed) await entry.dispose()
          else watch(dir, next, attempt)
          return entry
        }))
        .catch((err) => {
          next.reject(err)
          if (cache.get(dir) === next) cache.delete(dir)
          throw err
        }),
    }
    cache.set(dir, next)
    return next
  }

  const hit = () => {
    const dir = Instance.directory
    return cache.get(dir) ?? start(dir)
  }

  registerDisposer(async (dir) => {
    const hit = cache.get(dir)
    cache.delete(dir)
    projects.delete(dir)
    if (hit) await retire(hit)
  })

  export async function init() {
    const current = hit()
    void current.promise.catch((err) => {
      log.error("failed to initialize indexing", { err })
    })
    await current.ready
  }

  /** VS Code supplies machine-local project consent before indexing can start. */
  export async function setConsent(enabled: boolean) {
    if (process.env["KILO_PLATFORM"] !== "vscode") return
    const dir = Instance.directory
    const project = (await AppRuntime.runPromise(primaryWorktree(dir))) ?? dir
    if (consent.get(project) === enabled) return
    consent.set(project, enabled)
    const hits = [...cache.entries()].filter(([path]) => (projects.get(path) ?? path) === project)
    for (const [path, hit] of hits) {
      cache.delete(path)
      projects.delete(path)
      await retire(hit)
    }
  }

  /** True when VS Code has supplied consent for the project of the directory. */
  export async function consented(dir: string) {
    const project = projects.get(dir) ?? (await AppRuntime.runPromise(primaryWorktree(dir))) ?? dir
    projects.set(dir, project)
    return consent.get(project) === true
  }

  export async function current(): Promise<Status> {
    const entry = await hit().ready
    entry.scope(WorkspaceContext.workspaceID)
    return entry.current()
  }

  export async function models() {
    if (usesManagedKiloAccount()) return fetchKiloEmbeddingModelCatalog({ managedBaseURL: gatewayBase() })
    try {
      const cfg = await AppRuntime.runPromise(Config.Service.use((svc) => svc.getGlobal()))
      const auth = await kiloAuth(cfg)
      const catalog = await fetchKiloEmbeddingModelCatalog({ baseURL: auth.baseUrl, token: auth.apiKey })
      if (catalog.models.length > 0 || (!auth.baseUrl && !auth.apiKey)) return catalog
      const fallback = await fetchKiloEmbeddingModelCatalog()
      return fallback.models.length > 0 ? fallback : catalog
    } catch (err) {
      log.warn("falling back to public Kilo embedding model catalog", { err })
      return fetchKiloEmbeddingModelCatalog()
    }
  }

  export async function warnings(): Promise<IndexingWarning[]> {
    const entry = await hit().ready
    entry.scope(WorkspaceContext.workspaceID)
    return entry.warnings()
  }

  export function ready(): boolean {
    const entry = cache.get(Instance.directory)?.entry
    if (!entry?.initialized) return false
    return entry.current().state !== "Disabled"
  }

  export async function available(): Promise<boolean> {
    const entry = await hit().ready
    entry.scope(WorkspaceContext.workspaceID)
    if (!entry.initialized) return false
    return entry.current().state !== "Disabled"
  }

  export async function search(query: string, directoryPrefix?: string): Promise<VectorStoreSearchResult[]> {
    const entry = await hit().promise
    entry.scope(WorkspaceContext.workspaceID)
    if (!entry.initialized || entry.current().state === "Disabled" || !entry.engine) return []
    return entry.engine.search(query, directoryPrefix)
  }
}
