import { expect, test } from "bun:test"
import {
  settleCloudSessionPage,
  startCloudSessionPage,
  type CloudSessionListState,
} from "../../webview-ui/src/components/history/cloud-session-list-state"

const now = "2026-01-01T00:00:00.000Z"
const existing = { session_id: "old", title: "First page", created_at: now, updated_at: now, version: 1 }
const next = { ...existing, session_id: "new", title: "Second page" }

test("a delayed result from an earlier repository filter cannot replace the active page", () => {
  const active = startCloudSessionPage({ kind: "ready", rows: [existing], cursor: now }, "current", "reset")
  if (!active) throw new Error("Changing the filter did not start a fresh page")
  expect(
    settleCloudSessionPage(active, {
      type: "cloudSessionsLoaded",
      requestID: "previous",
      sessions: [existing],
      nextCursor: now,
    }),
  ).toBe(active)
  expect(
    settleCloudSessionPage(active, {
      type: "cloudSessionsLoaded",
      requestID: "current",
      sessions: [],
      nextCursor: null,
    }),
  ).toEqual({ kind: "ready", rows: [], cursor: null })
})

test("a failed page retains the rows and cursor; its retry merges unique results", () => {
  const loading = { kind: "loading", requestID: "page", rows: [existing], cursor: now } satisfies CloudSessionListState
  const failed = settleCloudSessionPage(loading, {
    type: "cloudSessionsFailed",
    requestID: "page",
    failure: "retryable",
  })
  expect(failed).toEqual({ kind: "failed", failure: "retryable", rows: [existing], cursor: now })
  const retry = startCloudSessionPage(failed, "retry", "continue")
  if (!retry) throw new Error("The retryable page did not start another request")
  expect(retry.cursor).toBe(now)
  expect(
    settleCloudSessionPage(retry, {
      type: "cloudSessionsLoaded",
      requestID: "retry",
      sessions: [existing, next],
      nextCursor: null,
    }),
  ).toEqual({ kind: "ready", rows: [existing, next], cursor: null })
})

test("a request from a previous connection clears old rows and allows retry from the first page", () => {
  const page = { kind: "loading", requestID: "page", rows: [existing], cursor: now } satisfies CloudSessionListState
  const failed = settleCloudSessionPage(page, {
    type: "cloudSessionsFailed",
    requestID: "page",
    failure: "retryable",
    reset: true,
  })
  expect(failed).toEqual({ kind: "failed", failure: "retryable", rows: [], cursor: null })
  expect(startCloudSessionPage(failed, "retry", "continue")).toEqual({
    kind: "loading",
    requestID: "retry",
    rows: [],
    cursor: null,
  })
})

test("a permission failure cannot automatically start another request", () => {
  const page = { kind: "loading", requestID: "page", rows: [existing], cursor: now } satisfies CloudSessionListState
  const denied = settleCloudSessionPage(page, { type: "cloudSessionsFailed", requestID: "page", failure: "denied" })
  expect(startCloudSessionPage(denied, "retry", "continue")).toBeUndefined()
  expect(startCloudSessionPage(denied, "different-filter", "reset")?.rows).toEqual([])
})
