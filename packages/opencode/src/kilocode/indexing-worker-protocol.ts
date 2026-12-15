import { EmbeddingProblem } from "@kilocode/kilo-indexing/embedding-problem"
import type {
  IndexingConfigInput,
  IndexingTelemetryEvent,
  VectorStoreSearchResult,
} from "@kilocode/kilo-indexing/engine"
import type { IndexingStatus } from "@kilocode/kilo-indexing/status"
import type { IndexingWarning } from "./indexing-warning"

export type InitInput = {
  directory: string
  root: string
  config: IndexingConfigInput
  baselineDirectory?: string
  lancedbPath?: string
  generation: string
  managed: boolean
}

export type Request =
  | { type: "request"; id: number; key: string; method: "init"; input: InitInput }
  | {
      type: "request"
      id: number
      key: string
      method: "search"
      input: { query: string; directoryPrefix?: string }
    }
  | { type: "request"; id: number; key: string; method: "clear"; input: Omit<InitInput, "generation" | "managed"> }
  | { type: "request"; id: number; key: string; method: "dispose"; input: undefined }

export type Result =
  | { type: "result"; id: number; method: "init"; ok: true; value: IndexingStatus }
  | { type: "result"; id: number; method: "search"; ok: true; value: VectorStoreSearchResult[] }
  | { type: "result"; id: number; method: "clear"; ok: true; value: undefined }
  | { type: "result"; id: number; method: "dispose"; ok: true; value: undefined }
  | { type: "result"; id: number; method: Request["method"]; ok: false; error: WorkerError }

export type Log = {
  level: "debug" | "info" | "warn" | "error"
  message: string
}

export type Event =
  | { type: "event"; key?: string; event: "status"; data: IndexingStatus }
  | { type: "event"; key?: string; event: "telemetry"; data: IndexingTelemetryEvent }
  | { type: "event"; key?: string; event: "warning"; data: IndexingWarning }
  | { type: "event"; key?: string; event: "log"; data: Log }

export type EmbeddingInput = { body?: undefined } | { body: string; validationTimeoutMs?: number }
export type Embedding = { type: "embedding"; id: number; key: string; generation: string } & EmbeddingInput
export type EmbeddingResponse = { status: number; body: ArrayBuffer | null }
export type EmbeddingOutcome = { ok: true; response?: EmbeddingResponse } | { ok: false; error: WorkerError }
export type EmbeddingReply = { type: "embedding-reply"; id: number } & EmbeddingOutcome
export type Message = Result | Event | Embedding

type WorkerError =
  | { kind: "error"; message: string }
  | { kind: "retry"; message: string; retryAfterSeconds: number }
  | { kind: "refused"; message: string }

export function encodeError(error: unknown): WorkerError {
  if (!(error instanceof EmbeddingProblem))
    return { kind: "error", message: error instanceof Error ? error.message : String(error) }
  const { message, retryAfterSeconds } = error
  return retryAfterSeconds === undefined ? { kind: "refused", message } : { kind: "retry", message, retryAfterSeconds }
}

export function decodeError(error: WorkerError): Error {
  if (error.kind === "error") return new Error(error.message)
  return new EmbeddingProblem(error.message, error.kind === "retry" ? error.retryAfterSeconds : undefined)
}
