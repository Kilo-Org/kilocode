import { createContext, useContext, createSignal, type Accessor, type ParentComponent } from "solid-js"

export const HISTORY_SEARCH_PAGE_BATCH = 3

export type SearchEmptyState = "searching" | "content-limited" | "history-limited" | "no-results" | undefined

export function searchEmptyState(input: {
  invalid: boolean
  searching: boolean
  contentLimited: boolean
  historyLimited: boolean
  query: string
  count: number
}): SearchEmptyState {
  if (input.invalid || !input.query || input.count > 0) return undefined
  if (input.searching) return "searching"
  if (input.contentLimited) return "content-limited"
  if (input.historyLimited) return "history-limited"
  return "no-results"
}

export function historyQueryReset(input: { requested: number; loading: boolean }) {
  const requested = input.loading ? input.requested : 0
  return { requested, limit: Math.max(HISTORY_SEARCH_PAGE_BATCH, requested) }
}

export function historySearch(input: {
  active: boolean
  query: string
  hasMore: boolean
  loading: boolean
  requested: number
  limit: number
}) {
  const pending = input.active && !!input.query && input.hasMore
  const exhausted = input.requested >= input.limit
  const searching = pending && (!exhausted || input.loading)
  const limited = pending && exhausted && !input.loading
  return { searching, limited, load: pending && !exhausted && !input.loading }
}

export interface SearchMatch {
  key: string
  /** Index (0-based) of this occurrence among all matches within the same row. */
  occurrence: number
  /** id of the message part this occurrence falls within, if it could be
   * attributed to one — lets highlighting scan just that part's DOM subtree
   * instead of every element in the row. */
  partId?: string
}

interface TranscriptSearchContextValue {
  query: Accessor<string>
  setQuery: (value: string) => void
  matchCase: Accessor<boolean>
  setMatchCase: (value: boolean) => void
  wholeWord: Accessor<boolean>
  setWholeWord: (value: boolean) => void
  regex: Accessor<boolean>
  setRegex: (value: boolean) => void
  active: Accessor<boolean>
  setActive: (value: boolean) => void
  /** Bumped only when search closes via an explicit user action (the header
   * toggle button, the Command Palette toggle, or the search bar's own "X"/
   * Escape) — never when `setActive(false)` is called to silently reset the
   * widget because the current session changed. TaskHeader watches this
   * instead of `active()` transitions so a session/tab switch can't trigger
   * the same aggressive focus-restore sequence as a real close. */
  closeSignal: Accessor<number>
  /** Closes search and bumps `closeSignal` — use this for explicit
   * user-initiated closes; use `setActive(false)` for a silent reset. */
  closeSearch: () => void
  index: Accessor<number>
  setIndex: (value: number) => void
  count: Accessor<number>
  setCount: (value: number) => void
  /** Bumped on every explicit next/prev/Enter navigation, even when the
   * resulting index is unchanged (e.g. a single match). MessageList scrolls
   * off this instead of `index` so navigation always jumps to the match. */
  jump: Accessor<number>
  requestJump: () => void
  /** True when "Use Regular Expression" is on and the current query fails to
   * compile — lets the widget show an explicit error instead of looking
   * indistinguishable from a plain "no matches". */
  invalid: Accessor<boolean>
  setInvalid: (value: boolean) => void
  /** True while MessageList is auto-loading older message pages to search
   * them too — the session only loads the most recent page by default, so
   * without this the widget would report "No results"/a final count while
   * older history hadn't been searched yet. */
  searchingHistory: Accessor<boolean>
  setSearchingHistory: (value: boolean) => void
  historyLimited: Accessor<boolean>
  setHistoryLimited: (value: boolean) => void
  historyPageLimit: Accessor<number>
  historyPagesRequested: Accessor<number>
  requestHistoryPage: () => void
  searchEarlierHistory: () => void
  contentLimited: Accessor<boolean>
  setContentLimited: (value: boolean) => void
}

const TranscriptSearchContext = createContext<TranscriptSearchContextValue>()

export const TranscriptSearchProvider: ParentComponent = (props) => {
  const [query, setQuerySignal] = createSignal("")
  const [historyPageLimit, setHistoryPageLimit] = createSignal(HISTORY_SEARCH_PAGE_BATCH)
  const [historyPagesRequested, setHistoryPagesRequested] = createSignal(0)
  const [historyLimited, setHistoryLimited] = createSignal(false)
  const [searchingHistory, setSearchingHistory] = createSignal(false)
  const setQuery = (value: string) => {
    const reset = historyQueryReset({ requested: historyPagesRequested(), loading: searchingHistory() })
    setQuerySignal(value)
    setHistoryPageLimit(reset.limit)
    setHistoryPagesRequested(reset.requested)
    setHistoryLimited(false)
  }
  const [matchCase, setMatchCase] = createSignal(false)
  const [wholeWord, setWholeWord] = createSignal(false)
  const [regex, setRegex] = createSignal(false)
  const [active, setActive] = createSignal(false)
  const [closeSignal, setCloseSignal] = createSignal(0)
  const closeSearch = () => {
    setActive(false)
    setCloseSignal((n) => n + 1)
  }
  const [index, setIndex] = createSignal(0)
  const [count, setCount] = createSignal(0)
  const [jump, setJump] = createSignal(0)
  const [invalid, setInvalid] = createSignal(false)
  const [contentLimited, setContentLimited] = createSignal(false)

  return (
    <TranscriptSearchContext.Provider
      value={{
        query,
        setQuery,
        matchCase,
        setMatchCase,
        wholeWord,
        setWholeWord,
        regex,
        setRegex,
        active,
        setActive,
        closeSignal,
        closeSearch,
        index,
        setIndex,
        count,
        setCount,
        jump,
        requestJump: () => setJump((n) => n + 1),
        invalid,
        setInvalid,
        searchingHistory,
        setSearchingHistory,
        historyLimited,
        setHistoryLimited,
        historyPageLimit,
        historyPagesRequested,
        requestHistoryPage: () => setHistoryPagesRequested((count) => count + 1),
        searchEarlierHistory: () => setHistoryPageLimit((limit) => limit + HISTORY_SEARCH_PAGE_BATCH),
        contentLimited,
        setContentLimited,
      }}
    >
      {props.children}
    </TranscriptSearchContext.Provider>
  )
}

export function useTranscriptSearch(): TranscriptSearchContextValue {
  const ctx = useContext(TranscriptSearchContext)
  if (!ctx) throw new Error("useTranscriptSearch must be used within TranscriptSearchProvider")
  return ctx
}
