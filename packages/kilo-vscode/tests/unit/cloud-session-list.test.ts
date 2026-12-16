import { expect, test } from "bun:test"
import {
  settleCloudSessionPage,
  type CloudSessionListState,
} from "../../webview-ui/src/components/history/cloud-session-list-state"

const now = "2026-01-01T00:00:00.000Z"
const existing = { session_id: "old", title: "First page", created_at: now, updated_at: now, version: 1 }
const next = { ...existing, session_id: "new", title: "Second page" }

test("a delayed result from an earlier repository filter cannot replace the active page", () => {
  const active = { kind: "loading", requestID: "current", rows: [], cursor: null } satisfies CloudSessionListState
  expect(settleCloudSessionPage(active, {
    type: "cloudSessionsLoaded", requestID: "previous", sessions: [existing], nextCursor: now,
  })).toBe(active)
  expect(settleCloudSessionPage(active, {
    type: "cloudSessionsLoaded", requestID: "current", sessions: [], nextCursor: null,
  })).toEqual({ kind: "ready", rows: [], cursor: null })
})

test("a failed page retains the rows and cursor; its retry merges unique results", () => {
  const loading = { kind: "loading", requestID: "page", rows: [existing], cursor: now } satisfies CloudSessionListState
  const failed = settleCloudSessionPage(loading, { type: "cloudSessionsFailed", requestID: "page", failure: "retryable" })
  expect(failed).toEqual({ kind: "failed", failure: "retryable", rows: [existing], cursor: now })
  const retry = { kind: "loading", requestID: "retry", rows: failed.rows, cursor: failed.cursor } satisfies CloudSessionListState
  expect(settleCloudSessionPage(retry, {
    type: "cloudSessionsLoaded", requestID: "retry", sessions: [existing, next], nextCursor: null,
  })).toEqual({ kind: "ready", rows: [existing, next], cursor: null })
})
