# Synced turn close contract

Local producer for Auto Model Visibility T11. **Release only after T13 session ingest accepts and persists these fields.** The ingest consumer on current main keeps only `reason`; this producer alone does not enable cost reporting.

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

Metadata is optional for compatibility with older events and a loop that exits before observing a user message. Such closes remain reason-only, with unknown attribution rather than a fabricated ID or selection. No historical reconstruction or backfill is attempted.

The queue coalesces a repeated close by session and `turnId`, preserves distinct turns during debounce/backoff, and retries the captured payload without regenerating IDs. Legacy reason-only closes retain their previous per-session coalescing. This is transport retry stability, not durable delivery across a client crash. T13 must deduplicate persisted rows by authenticated user, session and `turnId` and accept optional metadata. Coordinate these exact field names and the model object with that consumer before release.

Local fixture QA from `packages/opencode`:

```sh
bun test --timeout 120000 ./test/kilocode/session/close.test.ts ./test/kilocode/sessions/ingest-queue.test.ts
bun test --timeout 120000 ./test/kilocode/session-prompt-compaction-safety.test.ts --test-name-pattern 'prunes a single-turn|closes a subtask|compacts estimated outgoing'
```

These checks cover captured selections, ordinary follow-ups, real compaction, command-subtask continuations and child isolation, queue retries. The sync watcher mapping has no direct test since its harness was retired on main. No live gateway traffic is required.
