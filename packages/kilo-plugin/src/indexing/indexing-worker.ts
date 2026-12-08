import type { CodeIndexManager } from "@kilocode/kilo-indexing/engine"
import { AsyncLocalStorage } from "node:async_hooks"
import { format } from "node:util"
import type { Request, Result, Event, Log } from "./indexing-worker-protocol"
import { parseQdrantWarning } from "./indexing-warning"

type Entry = {
  manager: CodeIndexManager
  progress: { dispose(): void }
  telemetry: { dispose(): void }
}

const managers = new Map<string, Entry>()
const context = new AsyncLocalStorage<string>()
const queues = new Map<string, Promise<void>>()
// Fresh managed Gateway bearers the host mints for this worker, by mint-request id. A mint never blocks
// an embedding request for long: past the timeout the embedder falls back to its starting bearer.
const mints = new Map<number, (token: string | undefined) => void>()
let mintID = 0

function requestMint(key: string): Promise<string | undefined> {
  const id = ++mintID
  const { promise, resolve } = Promise.withResolvers<string | undefined>()
  const timer = setTimeout(() => {
    mints.delete(id)
    resolve(undefined)
  }, 10_000)
  mints.set(id, (token) => {
    clearTimeout(timer)
    resolve(token)
  })
  postMessage({ type: "mint-request", id, key })
  return promise
}

// Live organization-policy answers from the host, by check id. An unanswered check fails closed: past the
// timeout no embedding leaves the worker, so a stalled host cannot send source text under an unverified policy.
const policies = new Map<number, (allowed: boolean) => void>()
let policyID = 0

function requestPolicy(key: string): Promise<void> {
  const id = ++policyID
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const timer = setTimeout(() => {
    policies.delete(id)
    resolve(false)
  }, 10_000)
  policies.set(id, (allowed) => {
    clearTimeout(timer)
    resolve(allowed)
  })
  postMessage({ type: "policy-request", id, key })
  return promise.then((allowed) => {
    if (!allowed) throw new Error("Codebase indexing is disabled by your organization's policy.")
  })
}

function send(message: Result | Event) {
  postMessage(message)
}

function write(level: Log["level"], args: unknown[]) {
  const key = context.getStore()
  const message = format(...args)
  send({ type: "event", key, event: "log", data: { level, message } })
  if (level !== "warn") return
  const warning = parseQdrantWarning(message)
  if (warning) send({ type: "event", key, event: "warning", data: warning })
}

console.debug = (...args) => write("debug", args)
console.info = (...args) => write("info", args)
console.log = (...args) => write("info", args)
console.warn = (...args) => write("warn", args)
console.error = (...args) => write("error", args)

async function dispose(key: string) {
  const entry = managers.get(key)
  if (!entry) return
  managers.delete(key)
  entry.progress.dispose()
  entry.telemetry.dispose()
  await entry.manager.dispose()
}

async function init(request: Extract<Request, { method: "init" }>) {
  await dispose(request.key)
  if (request.input.lancedbPath) process.env.KILO_LANCEDB_PATH = request.input.lancedbPath
  const [engine, status] = await Promise.all([
    import("@kilocode/kilo-indexing/engine"),
    import("@kilocode/kilo-indexing/status"),
  ])
  const manager = new engine.CodeIndexManager(
    request.input.directory,
    request.input.root,
    request.input.baselineDirectory,
  )
  const progress = manager.onProgressUpdate.on(() => {
    send({ type: "event", key: request.key, event: "status", data: status.normalizeIndexingStatus(manager) })
  })
  const telemetry = manager.onTelemetry.on((data) => {
    send({ type: "event", key: request.key, event: "telemetry", data })
  })
  managers.set(request.key, { manager, progress, telemetry })
  // A managed Gateway bearer expires minutes after the engine starts; remint it from the host at every
  // embedding request. Only an account-minted key remints — a user's own `kilo.apiKey` stays static.
  const config = request.input.config
  if (config.embedderProvider === "kilo" && config.kiloRemint) {
    config.kiloTokenProvider = () => requestMint(request.key)
  }
  // A host that can read the live policy answers one check per embedding dispatch, so an out-of-process account
  // switch stops a running embedder before it sends the next batch of source text.
  if (config.policyCheck) config.verifyByok = () => requestPolicy(request.key)
  await manager.initialize(config)
  send({ type: "result", id: request.id, method: "init", ok: true, value: status.normalizeIndexingStatus(manager) })
}

async function handle(request: Request) {
  try {
    if (request.method === "mint-result") {
      mints.get(request.input.mintID)?.(request.input.token)
      mints.delete(request.input.mintID)
      send({ type: "result", id: request.id, method: "mint-result", ok: true, value: undefined })
      return
    }
    if (request.method === "policy-result") {
      policies.get(request.input.policyID)?.(request.input.allowed)
      policies.delete(request.input.policyID)
      send({ type: "result", id: request.id, method: "policy-result", ok: true, value: undefined })
      return
    }
    if (request.method === "dispose") {
      await dispose(request.key)
      send({ type: "result", id: request.id, method: "dispose", ok: true, value: undefined })
      return
    }

    if (request.method === "search") {
      const value = await managers
        .get(request.key)
        ?.manager.searchIndex(request.input.query, request.input.directoryPrefix)
      send({ type: "result", id: request.id, method: "search", ok: true, value: value ?? [] })
      return
    }

    await init(request)
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    send({ type: "result", id: request.id, method: request.method, ok: false, error })
  }
}

onmessage = (event: MessageEvent<Request>) => {
  const request = event.data
  // A mint or policy answer must never queue behind the init or search whose embedding request waits on it.
  if (request.method === "mint-result" || request.method === "policy-result") {
    void context.run(request.key, () => handle(request))
    return
  }
  const prior = queues.get(request.key) ?? Promise.resolve()
  const task = prior.then(() => context.run(request.key, () => handle(request)))
  const queued = task.finally(() => {
    if (queues.get(request.key) === queued) queues.delete(request.key)
  })
  queues.set(request.key, queued)
}
