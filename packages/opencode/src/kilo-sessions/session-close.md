# Synced turn close contract

Client producer for closed-turn attribution. **Release only after the closed-turns receiver in session ingest accepts and persists these fields.** An older receiver keeps only `reason` and ignores the rest; this producer alone does not enable cost reporting.

Each `session.turn.close` bus event forwards the following data to the existing v2 session ingest envelope. Session identity remains the envelope's session ID; `parentID` stays on the bus event and does not move child costs into the parent.

```json
{
  "type": "session_close",
  "data": {
    "reason": "completed",
    "turnId": "msg_start",
    "requestedModel": { "providerID": "kilo", "modelID": "kilo-auto/free" },
    "isAuto": true,
    "continuationIds": ["msg_compaction", "msg_subtask_summary"]
  }
}
```

| Field | Meaning |
|---|---|
| `reason` | Existing completed, error, interrupted or superseded outcome. |
| `turnId` | Starting user message ID observed by this prompt loop. Stable across ingest retries. |
| `requestedModel` | Starting user's provider/model selection, including `variant` when present; captured before model resolution or routing. |
| `isAuto` | Whether that selection uses provider `kilo` and a `kilo-auto/` model, including named custom pools. A concrete manual model is false. |
| `continuationIds` | Unique later user message IDs observed within this loop, in observation order, excluding `turnId`. Includes compaction and command-subtask continuations. |

Ordinary tool steps using the same user message add no ID. New queued user turns have their own close. Each child loop owns its IDs and emits a separate close. No prompt content is added to the close.

A resume runs the same loop with no new user message and starts a new tracker from the latest user message, so it reuses a turn ID. This covers a bare `loop({ sessionID })` and the explicit interrupted-task resume in `kilocode/server/httpapi/handlers/kilocode.ts` (`loop({ sessionID, resume: messageID })`), where the first close is usually `interrupted`. After a turn with no continuation, the resumed close repeats `turnId` T. After a continuation, the latest continuation ID C becomes the resumed close's `turnId`, while T's earlier close already lists C in `continuationIds`. The receiver keeps the first close per turn and ignores a later one for the same `turnId`, so a resumed close for T does not replace T's row, and a resumed close for C adds a row for C. The kept row therefore holds the first close's `reason` and `closed_at`: after an interrupted-task resume it stays `interrupted`, and the final `completed` reason and any continuation IDs added during the resume are not recorded. If both closes for T reach the client queue in one debounce window, the shared `session_close:T` key keeps only the later one.

Metadata is optional for compatibility with older events and a loop that exits before observing a user message. Such closes remain reason-only, with unknown attribution rather than a fabricated ID or selection. No historical reconstruction or backfill is attempted.

The queue coalesces a repeated close by session and `turnId`, preserves distinct turns during debounce/backoff, and retries the captured payload without regenerating IDs. Legacy reason-only closes retain their previous per-session coalescing. This is transport retry stability, not durable delivery across a client crash. The receiver deduplicates persisted rows by authenticated user, session and `turnId`, and drops an invalid attribution field on its own without rejecting the close: model values must be 1 to 256 characters without control characters or lone surrogates, and more than 64 continuation IDs drops the list.

Local fixture QA from `packages/opencode`:

```sh
bun test --timeout 120000 ./test/kilocode/session/close.test.ts ./test/kilocode/sessions/ingest-queue.test.ts
bun test --timeout 120000 ./test/kilocode/session-prompt-compaction-safety.test.ts --test-name-pattern 'prunes a single-turn|closes a subtask|compacts estimated outgoing|resume'
```

These checks cover captured selections, ordinary follow-ups, real compaction, command-subtask continuations and child isolation, resumed closes, queue retries. The sync watcher mapping has no direct test since its harness was retired on main. No live gateway traffic is required.
