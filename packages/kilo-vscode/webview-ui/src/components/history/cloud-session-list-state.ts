import type {
  CloudSessionFailure,
  CloudSessionsFailedMessage,
  CloudSessionsLoadedMessage,
} from "../../types/messages/extension-messages"
import type { CloudSessionInfo } from "../../types/messages/sessions"

type Page = { rows: CloudSessionInfo[]; cursor: string | null }

export type CloudSessionListState = Page & (
  | { kind: "loading"; requestID: string }
  | { kind: "ready" }
  | { kind: "failed"; failure: CloudSessionFailure }
)

export function settleCloudSessionPage(
  state: CloudSessionListState,
  message: CloudSessionsLoadedMessage | CloudSessionsFailedMessage,
): CloudSessionListState {
  if (state.kind !== "loading" || state.requestID !== message.requestID) return state
  if (message.type === "cloudSessionsFailed")
    return { kind: "failed", rows: state.rows, cursor: state.cursor, failure: message.failure }

  const rows = new Map(state.rows.map((row) => [row.session_id, row]))
  for (const row of message.sessions) rows.set(row.session_id, row)
  return { kind: "ready", rows: [...rows.values()], cursor: message.nextCursor }
}
