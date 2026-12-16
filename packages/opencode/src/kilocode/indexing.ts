import z from "zod"
import path from "path"
import { realpathSync } from "node:fs"
import { Effect, Schema } from "effect"
import {
  KILO_INDEXING_FEATURE,
  type IndexingConfigInput,
  type IndexingTelemetryEvent,
  type VectorStoreSearchResult,
} from "@kilocode/kilo-indexing/engine"
import { EmbeddingProblem } from "@kilocode/kilo-indexing/embedding-problem"
import { toIndexingConfigInput, type IndexingConfig } from "@kilocode/kilo-indexing/config"
import { hasIndexingPlugin } from "@kilocode/kilo-indexing/detect"
import { IndexingStatus, disabledIndexingStatus } from "@kilocode/kilo-indexing/status"
import { Telemetry, type TelemetryScope } from "@kilocode/kilo-telemetry"
import * as OptionalTelemetry from "@/kilocode/telemetry"
import { fetchKiloEmbeddingModelCatalog, HEADER_FEATURE, resolveKiloGatewayBaseUrl } from "@kilocode/kilo-gateway"
import { allowed, message } from "@opencode-ai/core/kilocode/fff"
import { Instance } from "@/kilocode/instance"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { AppRuntime } from "@/effect/app-runtime"
import { Auth } from "@/auth"
import { InstanceRef } from "@/effect/instance-ref"
import * as Project from "@/project/project"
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
import { indexingWithKiloDefault, type KiloIndexingAuth } from "./indexing-auth"
import { primaryWorktree } from "./primary-worktree"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import { serveAccount } from "@/kilocode/account/serve"
import { AccountError, GatewayReauthorizationRequired } from "@/kilocode/account/uts"
import { waitForAccount } from "@/kilocode/account/wait"
import { MAX_RETRY_AFTER_SECONDS } from "@/kilocode/account/wire"
import { gatewayBase } from "@/kilocode/provider/uts-gateway"

const log = Log.create({ service: "kilocode-indexing" })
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
const CATALOG_TIMEOUT_MS = 10_000
const EMBEDDING_PREPARATION_TIMEOUT_MS = 25_000
const EMBEDDING_REQUEST_TIMEOUT_MS = 600_000

function accountProblem(err: unknown) {
  if (err instanceof EmbeddingProblem) return err
  if (err instanceof GatewayReauthorizationRequired) return new EmbeddingProblem(reconnect)
  if (err instanceof ManagedInference.ManagedInferenceError) return new EmbeddingProblem(err.message)
  if (err instanceof AccountError) {
    switch (err.reason) {
      case "inactive":
      case "reconnect_required":
      case "revocation_pending":
        return new EmbeddingProblem(reconnect)
      case "rate_limited":
        return new EmbeddingProblem(
          "Kilo is temporarily limiting requests. Codebase indexing will retry.",
          err.retryAfterSeconds ?? 1,
        )
      case "unavailable":
      case "account_busy":
      case "store_unavailable":
        return new EmbeddingProblem(
          "Kilo is temporarily unavailable. Codebase indexing will retry.",
          err.retryAfterSeconds ?? 1,
        )
      default:
        return new EmbeddingProblem("Kilo refused to authorize codebase indexing. Check your account and settings.")
    }
  }
  return new EmbeddingProblem("Kilo is temporarily unavailable. Codebase indexing will retry.", 1)
}

type IndexingAccount = { version: string } | { disabled?: true; problem: EmbeddingProblem }

async function readIndexingAccount(): Promise<IndexingAccount> {
  try {
    const { state } = await serveAccount.read()
    if (state.state === "signed_in") return { version: state.version }
    if (state.state === "signed_out") return { disabled: true, problem: new EmbeddingProblem(signIn) }
    if (state.state === "pending") {
      return { disabled: true, problem: new EmbeddingProblem("Kilo sign-in is in progress.") }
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

function kiloAuth(): KiloIndexingAuth {
  return { managed: true }
}

function enrichKilo(input: IndexingConfigInput, auth: KiloIndexingAuth) {
  if (input.embedderProvider !== "kilo") return input
  if (auth.managed) return { ...input, kiloApiKey: undefined, kiloBaseUrl: undefined, kiloOrganizationId: undefined }
  return input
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
            throw new EmbeddingProblem(issue.message, retry ? retrySeconds(issue.retryAfter) : undefined)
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

function trackTelemetry(event: IndexingTelemetryEvent, permit: TelemetryScope): void {
  if (event.type === "started") {
    Telemetry.trackIndexingStarted(
      {
        trigger: event.trigger,
        source: event.source,
        mode: event.mode,
        provider: event.provider,
        vectorStore: event.vectorStore,
        modelId: event.modelId,
      },
      permit,
    )
    return
  }

  if (event.type === "completed") {
    Telemetry.trackIndexingCompleted(
      {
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
      },
      permit,
    )
    return
  }

  if (event.type === "file_count") {
    Telemetry.trackIndexingFileCount(
      {
        source: event.source,
        mode: event.mode,
        provider: event.provider,
        vectorStore: event.vectorStore,
        modelId: event.modelId,
        discovered: event.discovered,
        candidate: event.candidate,
      },
      permit,
    )
    return
  }

  if (event.type === "batch_retry") {
    Telemetry.trackIndexingBatchRetry(
      {
        source: event.source,
        mode: event.mode,
        provider: event.provider,
        vectorStore: event.vectorStore,
        modelId: event.modelId,
        attempt: event.attempt,
        maxRetries: event.maxRetries,
        batchSize: event.batchSize,
        error: event.error,
      },
      permit,
    )
    return
  }

  Telemetry.trackIndexingError(
    {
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
    },
    permit,
  )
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
    managed?: {
      revision?: string
      attempt: number
      problem?: EmbeddingProblem
      retryAt?: number
      timer?: ReturnType<typeof setTimeout>
    }
  }

  export const Event = IndexingEvent
  export const Warning = IndexingWarningEvent

  const cache = new Map<string, Cache>()
  const clearing = new Map<string, Promise<void>>()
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

  function rememberProblem(managed: NonNullable<Cache["managed"]>, problem: EmbeddingProblem) {
    const seconds = problem.retryAfterSeconds
    const retryAt =
      seconds === undefined
        ? undefined
        : performance.now() + Math.max(seconds * 1_000, Math.min(30_000, 1_000 * 2 ** managed.attempt))
    if (managed.problem && (managed.retryAt ?? Infinity) >= (retryAt ?? Infinity)) return false
    managed.problem = problem
    managed.retryAt = retryAt
    return true
  }

  const boot = async (hit: Cache, attempt: number): Promise<Entry> => {
    const instance = Instance.current
    const rev = OptionalTelemetry.revision()
    const permit =
      rev === undefined
        ? Promise.resolve(null)
        : AppRuntime.runPromise(
            Effect.gen(function* () {
              const auth = yield* Auth.Service
              const cfg = yield* Config.Service
              return yield* OptionalTelemetry.account(auth, cfg, rev)
            }).pipe(Effect.provideService(InstanceRef, instance)),
          ).catch(() => null)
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
    const auth = kiloAuth()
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
    let transport: IndexingWorker.Transport = { beforeEmbedding: authorize }
    const lifetime = hit.controller.signal
    let catalogDeadline: AbortSignal | undefined
    try {
      if (managedBaseURL) {
        const managed: NonNullable<Cache["managed"]> = { revision: accountRevision(), attempt }
        hit.managed = managed
        const account = await readIndexingAccount()
        if ("problem" in account) {
          const { problem } = account
          rememberProblem(managed, problem)
          return track(
            hit,
            await inert(() => (account.disabled ? disabledIndexingStatus(problem.message) : failed(problem))),
          )
        }
        const endpoint = managedBaseURL.replace(/\/$/, "") + "/embeddings"
        const capture = (err: unknown) => {
          const problem = accountProblem(err)
          if (!lifetime.aborted && rememberProblem(managed, problem)) status(failed(problem))
          return problem
        }
        const checkCurrent = () => {
          lifetime.throwIfAborted()
          const revision = accountRevision()
          if (revision === undefined) throw capture(new AccountError("", "store_unavailable"))
          if (revision !== managed.revision) throw capture(new EmbeddingProblem(reconnect))
          if (managed.problem) throw managed.problem
        }
        transport = {
          checkCurrent,
          async managed(body, worker, validationTimeoutMs) {
            checkCurrent()
            const request = AbortSignal.any(
              validationTimeoutMs === undefined
                ? [lifetime, worker]
                : [lifetime, worker, AbortSignal.timeout(validationTimeoutMs)],
            )
            const preparation = AbortSignal.any([request, AbortSignal.timeout(EMBEDDING_PREPARATION_TIMEOUT_MS)])
            let receiving = request
            try {
              preparation.throwIfAborted()
              await waitForAccount(authorize(), preparation)
              preparation.throwIfAborted()
              const response = await serveAccount.gateway(
                account.version,
                endpoint,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json", [HEADER_FEATURE]: KILO_INDEXING_FEATURE },
                  body,
                  signal: preparation,
                },
                () => {
                  checkCurrent()
                  receiving = AbortSignal.any([request, AbortSignal.timeout(EMBEDDING_REQUEST_TIMEOUT_MS)])
                  return receiving
                },
              )
              if (!response.ok && response.status !== 400 && response.status !== 422) {
                void response.body?.cancel().catch(() => {})
                if (response.status === 401 || response.status === 403) throw new EmbeddingProblem(reconnect)
                if (
                  response.status === 408 ||
                  response.status === 425 ||
                  response.status === 429 ||
                  response.status >= 500
                ) {
                  throw new EmbeddingProblem(
                    "Kilo embeddings are temporarily unavailable. Codebase indexing will retry.",
                    retrySeconds(response.headers.get("Retry-After") ?? undefined),
                  )
                }
                throw new EmbeddingProblem(
                  "Kilo refused the embedding request. Check your account and indexing settings.",
                )
              }
              const data = response.body === null ? null : await response.arrayBuffer()
              receiving.throwIfAborted()
              return { status: response.status, body: data }
            } catch (err) {
              worker.throwIfAborted()
              throw capture(err)
            }
          },
        }
        catalogDeadline = AbortSignal.timeout(CATALOG_TIMEOUT_MS)
      } else if (resolved.enabled && resolved.embedderProvider === "kilo") {
        await authorize()
      }
      cfgInput = await model(
        resolved,
        managedBaseURL,
        catalogDeadline ? AbortSignal.any([lifetime, catalogDeadline]) : undefined,
      )
    } catch (err) {
      if (!lifetime.aborted && catalogDeadline?.aborted) {
        err = new EmbeddingProblem("Loading Kilo embedding models timed out. Codebase indexing will retry.", 1)
      }
      if (hit.managed && err instanceof EmbeddingProblem) rememberProblem(hit.managed, err)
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
      void permit
        .then((scope) => {
          if (!disposed && scope?.current()) trackTelemetry(event, scope)
        })
        .catch((err) => log.warn("indexing telemetry failed", { err }))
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
        const engine = IndexingWorker.create(dir, root, {
          status: (next) => {
            if (hit.managed?.problem) return
            if (next.state === "Complete" && hit.managed) hit.managed.attempt = 0
            status(next)
          },
          telemetry,
          warning,
          log: output,
          failure,
          transport,
        })
        base.engine = engine
        const initialized = await engine.init(cfgInput, baseline)
        if (!hit.managed?.problem) box.status = initialized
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
      const next = failed(err)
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

  function watch(dir: string, hit: Cache) {
    const managed = hit.managed
    if (!managed || hit.disposed) return
    const remaining = managed.retryAt === undefined ? ACCOUNT_CHECK_MS : managed.retryAt - performance.now()
    managed.timer = setTimeout(
      Instance.bind(async () => {
        if (hit.disposed) return
        const revision = accountRevision()
        const changed = revision !== undefined && revision !== managed.revision
        if (!changed && (managed.retryAt === undefined || performance.now() < managed.retryAt)) {
          watch(dir, hit)
          return
        }
        const replacement = start(dir, changed ? 0 : Math.min(managed.attempt + 1, 5), retire(hit))
        await replacement.promise
          .then((entry) => entry.publish())
          .catch((err) => log.error("failed to rebuild indexing", { err }))
      }),
      Math.max(0, Math.min(remaining, ACCOUNT_CHECK_MS)),
    )
    managed.timer.unref()
  }

  function start(dir: string, attempt = 0, retiring?: Promise<void>) {
    const pending = clearing.get(dir)
    const gate = Promise.withResolvers<Entry>()
    void gate.promise.catch(() => {})
    const next: Cache = {
      ready: gate.promise,
      resolve: gate.resolve,
      reject: gate.reject,
      controller: new AbortController(),
      promise: Promise.resolve(retiring)
        .then(() => pending)
        .then(
          Instance.bind(() =>
            next.disposed ? inert(missing).then((entry) => track(next, entry)) : boot(next, attempt),
          ),
        )
        .then(
          Instance.bind(async (entry) => {
            if (next.disposed) await entry.dispose()
            else watch(dir, next)
            return entry
          }),
        )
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

  export function clear(directory?: string): Promise<void> {
    const dir = directory ?? Instance.directory
    const pending = clearing.get(dir)
    if (pending) return pending
    const previous = cache.get(dir)
    cache.delete(dir)
    const task = (async () => {
      if (previous) {
        await retire(previous)
        await previous.promise.catch((err) => log.warn("indexing boot failed before clear", { err }))
      }
      const config = Config.Service.use((svc) =>
        Effect.gen(function* () {
          const cfg = yield* svc.get()
          const global = yield* svc.getGlobal()
          return toIndexingConfigInput({ ...global.indexing, ...cfg.indexing })
        }),
      )
      // CLI recovery reads config without loading an instance or bootstrapping indexing.
      const input =
        directory === undefined
          ? await AppRuntime.runPromise(config)
          : await AppRuntime.runPromise(
              Effect.gen(function* () {
                const project = yield* Project.Service
                const result = yield* project.fromDirectory(dir)
                const ctx = { directory: dir, worktree: result.sandbox, project: result.project }
                return yield* config.pipe(Effect.provideService(InstanceRef, ctx))
              }),
            )
      await IndexingWorker.clear(dir, path.join(Global.Path.state, "indexing"), input)
    })().finally(() => clearing.delete(dir))
    clearing.set(dir, task)
    return task
  }

  export async function models() {
    return fetchKiloEmbeddingModelCatalog()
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
    const current = hit()
    const entry = await current.promise
    entry.scope(WorkspaceContext.workspaceID)
    if (!entry.initialized || entry.current().state === "Disabled" || !entry.engine) return []
    if (current.managed?.problem) throw current.managed.problem
    return entry.engine.search(query, directoryPrefix)
  }
}
