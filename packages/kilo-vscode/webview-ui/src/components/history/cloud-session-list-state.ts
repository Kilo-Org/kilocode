import type {
  CloudSessionFailure,
  CloudSessionsFailedMessage,
  CloudSessionsLoadedMessage,
} from "../../types/messages/extension-messages"
import type { CloudSessionInfo } from "../../types/messages/sessions"

type Page = { rows: CloudSessionInfo[]; cursor: string | null }
type Loading = Page & { kind: "loading"; requestID: string }

export type CloudSessionListState = Page & (
  | Loading
  | { kind: "ready" }
  | { kind: "failed"; failure: CloudSessionFailure }
)

export function startCloudSessionPage(
  state: CloudSessionListState,
  requestID: string,
  intent: "reset" | "continue",
): Loading | undefined {
  if (intent === "reset") return { kind: "loading", requestID, rows: [], cursor: null }
  if (
    (state.kind === "ready" && state.cursor !== null) ||
    (state.kind === "failed" && state.failure === "retryable")
  ) return { kind: "loading", requestID, rows: state.rows, cursor: state.cursor }
}

export function settleCloudSessionPage(
  state: CloudSessionListState,
  message: CloudSessionsLoadedMessage | CloudSessionsFailedMessage,
): CloudSessionListState {
  if (state.kind !== "loading" || state.requestID !== message.requestID) return state
  if (message.type === "cloudSessionsFailed")
    return {
      kind: "failed",
      rows: message.reset ? [] : state.rows,
      cursor: message.reset ? null : state.cursor,
      failure: message.failure,
    }

  const rows = new Map(state.rows.map((row) => [row.session_id, row]))
  for (const row of message.sessions) rows.set(row.session_id, row)
  return { kind: "ready", rows: [...rows.values()], cursor: message.nextCursor }
}
