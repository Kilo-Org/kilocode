export * as IndexingRuntime from "./runtime"

import path from "path"
import { realpathSync } from "node:fs"
import type { IndexingConfig } from "@kilocode/kilo-indexing/config"
import { toIndexingConfigInput } from "@kilocode/kilo-indexing/config"
import type { VectorStoreSearchResult } from "@kilocode/kilo-indexing/engine"
import type { KiloEmbeddingModel, KiloEmbeddingModelCatalog } from "@kilocode/kilo-indexing/embedding-models"
import { disabledIndexingStatus, type IndexingStatus } from "@kilocode/kilo-indexing/status"
import { indexingWithKiloDefault, type KiloIndexingAuth } from "./indexing-auth"
import { indexingWarningKey, type IndexingWarning } from "./indexing-warning"
import { IndexingWorker } from "./indexing-worker-client"
import { allowed, message } from "./root"

export type Status = IndexingStatus
type Input = ReturnType<typeof toIndexingConfigInput>

/** What a runtime needs from its Location. The plugin supplies it; tests supply fakes. */
export interface Host {
  readonly directory: string
  /** The user's home directory, which is never indexed. */
  readonly home: string
  /** The index root: one LanceDB store per project below it. */
  readonly root: string
  /** The effective `indexing` config. */
  readonly config: () => Promise<IndexingConfig | undefined>
  /** The Kilo credentials for the `kilo` embedder. Read only when indexing is on, so a disabled Location waits for nothing. */
  readonly auth: () => Promise<KiloIndexingAuth>
  /** Whether the organization policy forbids the configured embedder now; checked after the VS Code consent override. */
  readonly blocked?: () => Promise<boolean>
  /** A bearer for one embedding request, bound to the managed identity the engine started under. */
  readonly remint?: (expected: ManagedIdentity) => Promise<string | undefined>
  /** Whether the live organization policy still allows a third-party embedding dispatch. */
  readonly verify?: () => Promise<boolean>
  readonly catalog: (auth: KiloIndexingAuth) => Promise<KiloEmbeddingModelCatalog>
  readonly lancedb: (store: string | undefined) => Promise<void>
  /** The primary checkout of the directory's repository, or undefined outside Git. */
  readonly primary: (directory: string) => Promise<string | undefined>
  readonly publish: (status: Status) => Promise<void>
  readonly warning: (warning: IndexingWarning) => void
  readonly log: (level: "debug" | "info" | "warn" | "error", message: string, extra?: Record<string, unknown>) => void
  readonly env?: Record<string, string | undefined>
}

export class IndexingModelError extends Error {
  constructor(readonly model: string) {
    super(`Invalid indexing.model "${model}"`)
  }
}

const noWorkspace = () =>
  disabledIndexingStatus("Codebase indexing is disabled because no workspace folder is open in VS Code.")
const unsafeRoot = () => disabledIndexingStatus(message)
const noConsent = () =>
  disabledIndexingStatus("Codebase indexing is disabled until you enable it for this project in Kilo Settings.")
const policyBlocked = () => disabledIndexingStatus("Codebase indexing is disabled by your organization's policy.")

function failed(err: unknown): Status {
  const base = err instanceof IndexingModelError ? err.message : err instanceof Error ? err.message : String(err)
  const text = base.startsWith("Failed to initialize:") ? base : `Failed to initialize: ${base}`

  return {
    state: "Error",
    message: text,
    processedFiles: 0,
    totalFiles: 0,
    percent: 0,
  }
}

function pending(): Status {
  return {
    state: "In Progress",
    message: "Indexing is initializing.",
    processedFiles: 0,
    totalFiles: 0,
    percent: 0,
  }
}

/** The managed account one engine started under; its bearer remints per request against that same identity. */
export interface ManagedIdentity {
  readonly key: string
  readonly organizationID: string | null
  readonly baseURL: string
}

function enrichKilo(input: Input, auth: KiloIndexingAuth) {
  if (input.embedderProvider !== "kilo") return input
  // A user's own Kilo key is a static credential: it keeps its configured URL and never remints.
  if (input.kiloApiKey !== undefined) return input

  // The managed account pins the transport after the effective embedder resolved: its Gateway base replaces a
  // configured `kilo.baseUrl`, and a personal account drops a configured `kilo.organizationId` outright.
  if (auth.managed === true && auth.apiKey !== undefined) {
    const rest = { ...input }
    delete rest.kiloOrganizationId
    return {
      ...rest,
      kiloApiKey: auth.apiKey,
      kiloRemint: true,
      kiloPinned: true,
      kiloBaseUrl: auth.baseUrl,
      ...(auth.organizationId === undefined ? {} : { kiloOrganizationId: auth.organizationId }),
    }
  }

  return {
    ...input,
    kiloApiKey: auth.apiKey,
    // A legacy static credential does not expire minutes after the engine starts: it stays the static bearer
    // and keeps the legacy gateway URL rewriting.
    kiloRemint: false,
    kiloBaseUrl: input.kiloBaseUrl ?? auth.baseUrl,
    kiloOrganizationId: input.kiloOrganizationId ?? auth.organizationId,
  }
}

async function model(host: Host, input: Input, auth: KiloIndexingAuth): Promise<Input> {
  if (input.embedderProvider !== "kilo" || !input.enabled) return input

  const catalog = await host.catalog(auth)

  if (input.modelId) {
    const id = catalog.aliases[input.modelId] ?? input.modelId
    const chosen = catalog.models.find((item) => item.id === id)
    if (catalog.models.length > 0 && !chosen) {
      throw new IndexingModelError(input.modelId)
    }
    if (chosen) return await selected(host, input, catalog, chosen)
  }

  const fallback = catalog.aliases[catalog.defaultModel] ?? catalog.defaultModel
  const found = catalog.models.find((item) => item.id === fallback)
  if (!found) {
    if (input.modelId || input.modelDimension) {
      host.log("warn", "ignoring unsupported Kilo embedding model configuration", { model: input.modelId })
    }
    return { ...input, modelId: undefined, modelDimension: undefined }
  }

  return await selected(host, input, catalog, found)
}

/**
 * The engine input for a catalog model. The catalog default is a preset, even when the settings editor saved its id
 * explicitly (VS Code stores the shown default on enable), so it is validated and replaced when the Gateway refuses
 * it. Any other explicit model is a deliberate choice and is kept.
 */
async function selected(
  host: Host,
  input: Input,
  catalog: KiloEmbeddingModelCatalog,
  chosen: KiloEmbeddingModel,
): Promise<Input> {
  const isDefault = chosen.id === (catalog.aliases[catalog.defaultModel] ?? catalog.defaultModel)
  const model = isDefault ? await servableModel(input, chosen, catalog) : chosen
  if (model.id !== chosen.id) {
    host.log("warn", "Kilo embedding catalog default is unavailable; using a fallback model", {
      defaultModel: chosen.id,
      model: model.id,
    })
  }

  return {
    ...input,
    modelId: model.id,
    modelDimension: model.dimension,
    searchMinScore: input.searchMinScore ?? model.scoreThreshold,
  }
}

/**
 * A catalog entry the Gateway answers for. The chat catalog substitutes a default that is missing from its list;
 * indexing also substitutes a default that is listed but refused, which is what a stale catalog entry looks like.
 * Only an account or connection failure stops the search, because it fails every candidate alike; one model's refusal
 * says nothing about the next.
 */
async function servableModel(input: Input, model: KiloEmbeddingModel, catalog: KiloEmbeddingModelCatalog) {
  const apiKey = input.kiloApiKey
  if (!apiKey) return model

  const { probeKiloEmbeddingModel } = await import("@kilocode/kilo-indexing/kilo-embedder")
  const probe = (candidate: KiloEmbeddingModel) =>
    probeKiloEmbeddingModel({
      apiKey,
      baseUrl: input.kiloBaseUrl,
      organizationId: input.kiloOrganizationId,
      pinned: input.kiloPinned === true,
      modelId: candidate.id,
      dimensions: candidate.dimension,
    })

  const first = await probe(model)
  if (first.valid || !first.modelUnavailable) return model

  const candidates = catalog.models
    .filter((item) => item.id !== model.id)
    .sort((left, right) => Number(right.note === "code") - Number(left.note === "code"))
  for (const candidate of candidates) {
    const result = await probe(candidate)
    if (result.valid) return candidate
    if (result.accountWide) return model
  }
  return model
}

/** The engine input of an effective `indexing` config. VS Code enables indexing through project consent instead. */
export function input(config?: IndexingConfig, platform?: string) {
  return toIndexingConfigInput({
    ...config,
    enabled: platform === "vscode" ? true : (config?.enabled ?? false),
  })
}

// Machine-local consent from VS Code, by project root. It lives for the server process, as the extension sends it
// again for each server it starts.
const consent = new Map<string, boolean>()
const live = new Set<Runtime>()

type Entry = {
  engine?: IndexingWorker.Driver
  initialized?: boolean
  current(): Status
  warnings(): IndexingWarning[]
  publish(): Promise<void>
  dispose(): Promise<void>
}

type Boot = {
  promise: Promise<Entry>
  ready: Promise<Entry>
  resolve(entry: Entry): void
  entry?: Entry
  disposed?: boolean
}

/** The codebase index of one Location: lifecycle, status delivery, consent and search. */
export class Runtime {
  private boot: Boot | undefined
  private project: string | undefined
  private closed = false
  private haltedBoot: Boot | undefined

  constructor(private readonly host: Host) {
    live.add(this)
  }

  private get env() {
    return this.host.env ?? process.env
  }

  // An accessor, so control-flow narrowing of the `boot` field before an await cannot hide the boot init() made.
  private get replacement() {
    return this.boot
  }

  private hit() {
    // A closed runtime never starts another worker: reads answer from an inert entry instead of a new boot.
    if (this.closed) return this.halted()
    if (this.boot) return this.boot
    const gate = Promise.withResolvers<Entry>()
    const next = { ready: gate.promise, resolve: gate.resolve } as Boot
    next.promise = this.start(next)
      .then(async (entry) => {
        if (next.disposed) {
          await entry.dispose()
          return entry
        }
        next.entry = entry
        return entry
      })
      .catch((err) => {
        gate.reject(err)
        if (this.boot === next) this.boot = undefined
        throw err
      })
    this.boot = next
    return next
  }

  /** The boot a closed runtime answers from: one inert entry, never a start. */
  private halted(): Boot {
    if (this.haltedBoot) return this.haltedBoot
    const entry = this.inert(() => disabledIndexingStatus("Codebase indexing is stopped."))
    this.haltedBoot = {
      promise: Promise.resolve(entry),
      ready: Promise.resolve(entry),
      resolve: () => {},
      entry,
      disposed: true,
    }
    return this.haltedBoot
  }

  private inert(current: () => Status): Entry {
    return {
      current,
      warnings: () => [],
      publish: () => this.host.publish(current()),
      async dispose() {},
    }
  }

  private track(hit: Boot, entry: Entry) {
    if (!hit.entry) hit.resolve(entry)
    hit.entry = entry
    if (hit.disposed) void entry.dispose()
    return entry
  }

  private async baselineDirectory(dir: string) {
    const checkout = await this.checkout(dir)
    if (!checkout) return undefined
    const main = await this.host.primary(checkout)
    if (!main || checkout === main) return undefined

    const scope = path.relative(checkout, path.resolve(dir))
    if (scope === ".." || scope.startsWith(`..${path.sep}`) || path.isAbsolute(scope)) return undefined

    const baseline = path.resolve(main, scope)
    if (baseline === path.resolve(dir)) return undefined
    return baseline
  }

  // The top level of the checkout that contains `dir`, linked worktree or not.
  private async checkout(dir: string) {
    const proc = Bun.spawn(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], {
      cwd: dir,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    })
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return code === 0 ? path.resolve(text.replace(/\r?\n$/, "")) : undefined
  }

  private async start(hit: Boot): Promise<Entry> {
    const host = this.host
    const dir = host.directory
    if (this.env["KILO_DISABLE_CODEBASE_INDEXING"] === "vscode-no-workspace") {
      return this.track(hit, this.inert(() => noWorkspace()))
    }
    try {
      if (!allowed(realpathSync.native(dir), host.home)) return this.track(hit, this.inert(() => unsafeRoot()))
    } catch (err) {
      host.log("warn", "indexing directory resolution failed", { err, workspacePath: dir })
      return this.track(hit, this.inert(() => failed(err)))
    }
    // A disabled Location answers from the config alone: no Git query, no account wait, no worker.
    const config = await host.config()
    // A policy denial is not the user's `enabled` choice: VS Code consent forces `enabled` in `input`, so the
    // policy is checked separately here, after consent and before any worker or embedder starts.
    if (await host.blocked?.()) return this.track(hit, this.inert(() => policyBlocked()))
    if (!input(config, this.env["KILO_PLATFORM"]).enabled) {
      return this.track(hit, this.inert(() => disabledIndexingStatus()))
    }

    const project = await this.resolveProject()
    if (this.env["KILO_PLATFORM"] === "vscode" && !consent.get(project)) {
      return this.track(hit, this.inert(() => noConsent()))
    }
    const baseline = await this.baselineDirectory(dir).catch(() => undefined)

    host.log("info", "initializing project indexing", { workspacePath: dir, baselineDirectory: baseline })
    const auth = await host.auth()
    const merged = indexingWithKiloDefault(config, auth) ?? {}
    let cfgInput: Input
    try {
      cfgInput = await model(host, enrichKilo(input(merged, this.env["KILO_PLATFORM"]), auth), auth)
    } catch (err) {
      host.log("warn", "indexing model resolution failed", { err })
      return this.track(hit, this.inert(() => failed(err)))
    }
    // The managed identity this engine starts under. Every later bearer is minted against exactly it, so an
    // account or organization switch mid-scan answers no bearer instead of pairing one with the old scan.
    const bound: ManagedIdentity | undefined =
      cfgInput.kiloRemint === true &&
      auth.key !== undefined &&
      auth.baseUrl !== undefined &&
      cfgInput.kiloBaseUrl === auth.baseUrl
        ? { key: auth.key, organizationID: auth.organizationId ?? null, baseURL: auth.baseUrl }
        : undefined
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
    const report = (next = current()) => {
      delivery.task = delivery.task
        .then(async () => {
          if (disposed || same(delivery.last, next)) return
          await host.publish(next)
          delivery.last = next
        })
        .catch((err) => {
          host.log("error", "failed to publish indexing status", { err })
        })
      return delivery.task
    }
    const clear = () => {
      if (!delivery.timer) return
      clearTimeout(delivery.timer)
      delivery.timer = undefined
    }
    // Progress updates are coalesced to one event per 250 ms; a state change is delivered at once.
    const status = (next: Status) => {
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
      delivery.timer = setTimeout(() => {
        delivery.timer = undefined
        delivery.time = Date.now()
        void report()
      }, delay)
    }
    const warning = (item: IndexingWarning) => {
      if (disposed) return
      const key = indexingWarningKey(item)
      if (warnings.has(key)) return
      warnings.set(key, item)
      host.warning(item)
    }
    const output = (event: Parameters<IndexingWorker.Hooks["log"]>[0]) => {
      if (disposed) return
      host.log(event.level, event.message, { source: "worker", workspacePath: dir })
    }
    const base: Entry = {
      current,
      warnings: () => [...warnings.values()],
      publish: () => report(),
      async dispose() {
        if (disposed) return
        disposed = true
        clear()
        base.initialized = false
        await base.engine?.dispose().catch((err) => {
          host.log("warn", "failed to dispose project indexing worker", { err, workspacePath: dir })
        })
      },
    }
    const failure = (err: unknown) => {
      if (disposed) return
      base.initialized = false
      host.log("error", "project indexing worker failed", { err, workspacePath: dir })
      status(failed(err))
    }
    this.track(hit, base)
    await report()

    if (hit.disposed) return base

    // Telemetry events are not forwarded yet: the v2 telemetry sink belongs to the usage and telemetry epic.
    const telemetry = () => {}
    const err = await host
      .lancedb(cfgInput.vectorStoreProvider)
      .then(async () => {
        if (hit.disposed) return
        const remint = host.remint
        // The managed Gateway embedder is the policy's own transport and stays exempt. Every third-party embedder
        // rechecks the live policy through the host before each dispatch. The check is bound to this engine
        // instance: a superseded worker that still holds a pending policy request answers false at once.
        const verify = cfgInput.kiloRemint === true ? undefined : host.verify
        // The check is bound to this engine instance and rechecked after it settles: a worker disposed or a
        // runtime closed while the policy read was in flight is answered false, never an authorization.
        const live =
          verify &&
          (async () => {
            const allowed = await verify()
            return !disposed && !this.closed && allowed
          })
        const engine = IndexingWorker.create(dir, host.root, {
          status,
          telemetry,
          warning,
          log: output,
          failure,
          // The worker remints its managed Gateway bearer at every embedding request through the identity the
          // engine started under, so a long scan never rides an expired mint or another account's bearer.
          ...(bound && remint ? { mint: () => remint(bound) } : {}),
          ...(live ? { verify: live } : {}),
        })
        base.engine = engine
        // A reminting worker starts on a placeholder, never on the live bearer: no captured token can leak out
        // of the worker, and a failed mint fails the embedding request instead of using that placeholder.
        box.status = await engine.init(
          cfgInput.kiloRemint === true
            ? { ...cfgInput, kiloApiKey: "managed-account" }
            : { ...cfgInput, ...(live ? { policyCheck: true } : {}) },
          baseline,
        )
        base.initialized = true
      })
      .then(
        () => undefined,
        (err) => err,
      )
    if (hit.disposed) return base

    if (err) {
      await base.engine?.dispose().catch((disposeErr) => {
        host.log("warn", "failed to dispose failed project indexing worker", { err: disposeErr, workspacePath: dir })
      })
      base.engine = undefined
      const next = failed(err)
      status(next)
      host.log("error", "project indexing initialization failed", { err, workspacePath: dir })
      await report(next)
      return base
    }

    host.log("info", "project indexing initialized", { workspacePath: dir, state: current().state })
    await report()

    return base
  }

  /** Start indexing in the background; `current` and the status events report progress. */
  async init() {
    // A closed runtime never starts another worker, even from a caller that raced the close.
    if (this.closed) return
    const current = this.hit()
    void current.promise.catch((err) => {
      this.host.log("error", "failed to initialize indexing", { err })
    })
    await current.ready
  }

  /** Stop the engine and start again from the current settings and consent. */
  async restart() {
    // A queued policy restart can outlive the Location; a disposed runtime never starts another worker.
    if (this.closed) return
    const previous = this.boot
    this.boot = undefined
    if (previous) {
      previous.disposed = true
      await previous.entry?.dispose()
    }
    // Disposal can land while the previous engine is being awaited above.
    if (this.closed) return
    await this.init()
    // ...or while the replacement boot initializes. Its reads then answer from the halted entry, and no
    // publish runs against a boot that dispose() already emptied.
    const next = this.replacement
    if (this.closed || !next) return
    await (await next.ready).publish()
  }

  async current(): Promise<Status> {
    const entry = await this.hit().ready
    return entry.current()
  }

  async warnings(): Promise<IndexingWarning[]> {
    const entry = await this.hit().ready
    return entry.warnings()
  }

  /** True when the engine started and indexing is not disabled. */
  ready(): boolean {
    const entry = this.boot?.entry
    if (!entry?.initialized) return false
    return entry.current().state !== "Disabled"
  }

  async search(query: string, directoryPrefix?: string): Promise<VectorStoreSearchResult[]> {
    const entry = await this.hit().promise
    if (!entry.initialized || entry.current().state === "Disabled" || !entry.engine) return []
    return entry.engine.search(query, directoryPrefix)
  }

  /** VS Code supplies machine-local project consent before indexing can start. */
  async consent(enabled: boolean) {
    if (this.env["KILO_PLATFORM"] !== "vscode") return
    const project = await this.resolveProject()
    if (consent.get(project) === enabled) return
    consent.set(project, enabled)
    await Promise.all(
      [...live]
        .filter((runtime) => (runtime.project ?? runtime.host.directory) === project || runtime === this)
        .map((runtime) => runtime.restart()),
    )
  }

  /** The primary checkout that keys VS Code consent: a linked worktree shares the consent of its main checkout. */
  async resolveProject() {
    if (this.project) return this.project
    // Only a successful lookup is remembered: a transient Git failure must not pin consent to the fallback directory.
    const primary = await this.host.primary(this.host.directory).catch(() => undefined)
    if (primary) this.project = primary
    return primary ?? this.host.directory
  }

  /** True when VS Code has supplied consent for the project of this Location. */
  consented() {
    return consent.get(this.project ?? this.host.directory) === true
  }

  async dispose() {
    this.closed = true
    live.delete(this)
    const previous = this.boot
    this.boot = undefined
    if (!previous) return
    previous.disposed = true
    await previous.entry?.dispose()
  }
}

/** Test seam: forget consent between tests. */
export function resetConsent() {
  consent.clear()
}
