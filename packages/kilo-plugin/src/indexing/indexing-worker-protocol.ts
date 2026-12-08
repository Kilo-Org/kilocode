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
  | { type: "request"; id: number; key: string; method: "dispose"; input: undefined }
  // The host's answer to a worker `mint-request`: a fresh managed Gateway bearer, or none.
  | { type: "request"; id: number; key: string; method: "mint-result"; input: { mintID: number; token?: string } }
  // The host's answer to a worker `policy-request`: whether the live organization policy still allows the embedder.
  | { type: "request"; id: number; key: string; method: "policy-result"; input: { policyID: number; allowed: boolean } }

export type Result =
  | { type: "result"; id: number; method: "init"; ok: true; value: IndexingStatus }
  | { type: "result"; id: number; method: "search"; ok: true; value: VectorStoreSearchResult[] }
  | { type: "result"; id: number; method: "dispose"; ok: true; value: undefined }
  | { type: "result"; id: number; method: "mint-result"; ok: true; value: undefined }
  | { type: "result"; id: number; method: "policy-result"; ok: true; value: undefined }
  | { type: "result"; id: number; method: Request["method"]; ok: false; error: string }

export type Log = {
  level: "debug" | "info" | "warn" | "error"
  message: string
}

export type Event =
  | { type: "event"; key?: string; event: "status"; data: IndexingStatus }
  | { type: "event"; key?: string; event: "telemetry"; data: IndexingTelemetryEvent }
  | { type: "event"; key?: string; event: "warning"; data: IndexingWarning }
  | { type: "event"; key?: string; event: "log"; data: Log }

/**
 * What the worker sends the host: results and events, plus a request for a fresh managed Gateway bearer.
 * A managed bearer lives minutes, so the worker remints at every embedding request instead of holding the
 * one its engine started with; the host answers with a `mint-result` request carrying the same `id`.
 */
export type MintRequest = { type: "mint-request"; id: number; key: string }

/** A worker asks the host whether the live organization policy still allows a third-party embedding dispatch. */
export type PolicyRequest = { type: "policy-request"; id: number; key: string }

export type Message = Result | Event | MintRequest | PolicyRequest
