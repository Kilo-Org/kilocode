import { describe, expect, it } from "bun:test"
import {
  HISTORY_SEARCH_PAGE_BATCH,
  historyQueryReset,
  historySearch,
  searchEmptyState,
} from "../../webview-ui/src/context/transcript-search"

const input = {
  active: true,
  query: "needle",
  hasMore: true,
  loading: false,
  requested: 0,
  limit: HISTORY_SEARCH_PAGE_BATCH,
}

describe("historySearch", () => {
  it("requests the first older page for an active query", () => {
    expect(historySearch(input)).toEqual({ searching: true, limited: false, load: true })
  })

  it("does not duplicate an in-flight page request", () => {
    expect(historySearch({ ...input, requested: 1, loading: true })).toEqual({
      searching: true,
      limited: false,
      load: false,
    })
  })

  it("pauses after the automatic page batch", () => {
    expect(historySearch({ ...input, requested: HISTORY_SEARCH_PAGE_BATCH })).toEqual({
      searching: false,
      limited: true,
      load: false,
    })
  })

  it("keeps searching visible until the final requested page settles", () => {
    expect(historySearch({ ...input, requested: HISTORY_SEARCH_PAGE_BATCH, loading: true })).toEqual({
      searching: true,
      limited: false,
      load: false,
    })
  })

  it("resumes when the user extends the history limit", () => {
    expect(
      historySearch({ ...input, requested: HISTORY_SEARCH_PAGE_BATCH, limit: HISTORY_SEARCH_PAGE_BATCH * 2 }),
    ).toEqual({ searching: true, limited: false, load: true })
  })

  it.each([{ active: false }, { query: "" }, { hasMore: false }])("does not load history for %j", (patch) => {
    expect(historySearch({ ...input, ...patch })).toEqual({ searching: false, limited: false, load: false })
  })
})

describe("historyQueryReset", () => {
  it("starts a new query at the automatic batch boundary", () => {
    expect(historyQueryReset({ requested: 2, loading: false })).toEqual({
      requested: 0,
      limit: HISTORY_SEARCH_PAGE_BATCH,
    })
  })

  it("keeps an in-flight page accounted for without preserving an expanded limit", () => {
    expect(historyQueryReset({ requested: 1, loading: true })).toEqual({
      requested: 1,
      limit: HISTORY_SEARCH_PAGE_BATCH,
    })
    expect(historyQueryReset({ requested: 5, loading: true })).toEqual({ requested: 5, limit: 5 })
  })
})

describe("searchEmptyState", () => {
  const empty = {
    invalid: false,
    searching: false,
    contentLimited: false,
    historyLimited: false,
    query: "needle",
    count: 0,
  }

  it.each([
    ["searching", { searching: true }],
    ["content-limited", { contentLimited: true, historyLimited: true }],
    ["history-limited", { historyLimited: true }],
    ["no-results", {}],
  ] as const)("returns %s when no matches are loaded", (expected, patch) => {
    expect(searchEmptyState({ ...empty, ...patch })).toBe(expected)
  })

  it.each([{ invalid: true }, { query: "" }, { count: 1 }])("suppresses the empty state for %j", (patch) => {
    expect(searchEmptyState({ ...empty, ...patch })).toBeUndefined()
  })
})
