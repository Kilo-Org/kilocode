import type { CodeIndexManager } from "@kilocode/kilo-indexing/engine"
import { AsyncLocalStorage } from "node:async_hooks"
import { format } from "node:util"
import {
  decodeError,
  encodeError,
  type Request,
  type Message,
  type EmbeddingInput,
  type EmbeddingReply,
  type EmbeddingResponse,
  type Log,
} from "./indexing-worker-protocol"
import { parseQdrantWarning } from "./indexing-warning"

type Entry = {
  manager: CodeIndexManager
  progress: { dispose(): void }
  telemetry: { dispose(): void }
}

type Gate = PromiseWithResolvers<EmbeddingResponse | undefined>

const managers = new Map<string, Entry>()
const context = new AsyncLocalStorage<string>()
const queues = new Map<string, Promise<void>>()
const pending = new Map<number, Gate>()
let next = 0

function send(message: Message) {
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

function dispatch(request: Extract<Request, { method: "init" }>, input: EmbeddingInput) {
  const id = next++
  const gate = Promise.withResolvers<EmbeddingResponse | undefined>()
  pending.set(id, gate)
  send({ type: "embedding", id, key: request.key, generation: request.input.generation, ...input })
  return gate.promise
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
    request.input.managed
      ? {
          async managed(body, validationTimeoutMs) {
            const response = await dispatch(request, { body, validationTimeoutMs })
            if (!response) throw new Error("Managed indexing transport did not return a response.")
            return new Response(response.body, { status: response.status })
          },
        }
      : {
          async beforeEmbedding() {
            await dispatch(request, {})
          },
        },
  )
  const progress = manager.onProgressUpdate.on(() => {
    send({ type: "event", key: request.key, event: "status", data: status.normalizeIndexingStatus(manager) })
  })
  const telemetry = manager.onTelemetry.on((data) => {
    send({ type: "event", key: request.key, event: "telemetry", data })
  })
  managers.set(request.key, { manager, progress, telemetry })
  await manager.initialize(request.input.config)
  send({ type: "result", id: request.id, method: "init", ok: true, value: status.normalizeIndexingStatus(manager) })
}

async function handle(request: Request) {
  try {
    if (request.method === "clear") {
      await dispose(request.key)
      const { CodeIndexManager } = await import("@kilocode/kilo-indexing/engine")
      const manager = new CodeIndexManager(request.input.directory, request.input.root)
      await manager.clearIndexData(request.input.config)
      send({ type: "result", id: request.id, method: "clear", ok: true, value: undefined })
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
    send({ type: "result", id: request.id, method: request.method, ok: false, error: encodeError(err) })
  }
}

onmessage = (event: MessageEvent<Request | EmbeddingReply>) => {
  const request = event.data
  if (request.type === "embedding-reply") {
    const gate = pending.get(request.id)
    pending.delete(request.id)
    if (request.ok) gate?.resolve(request.response)
    else gate?.reject(decodeError(request.error))
    return
  }
  const prior = queues.get(request.key) ?? Promise.resolve()
  const task = prior.then(() => context.run(request.key, () => handle(request)))
  const queued = task.finally(() => {
    if (queues.get(request.key) === queued) queues.delete(request.key)
  })
  queues.set(request.key, queued)
}
