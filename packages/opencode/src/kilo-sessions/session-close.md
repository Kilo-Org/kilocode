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
| `turnId` | Client-reported hint: starting user message ID observed by this prompt loop. Stable across ingest retries. |
| `requestedModel` | Client-reported hint: starting user's provider/model selection, including `variant` when present; captured before model resolution or routing. |
| `isAuto` | Client-reported hint: whether that selection uses provider `kilo` and a `kilo-auto/` model, including named custom pools. A concrete manual model is false. |
| `continuationIds` | Client-reported hint: unique later user message IDs observed within this loop, in observation order, excluding `turnId`. Includes compaction and command-subtask continuations. |

The four attribution fields are hints the client reports about its own loop; the receiver cannot verify them. Each is omitted independently when absent or invalid, so a consumer must treat any of them as possibly missing. Billing, quota or authorization consumers must use server-verified data, not these fields.

Before publishing, the producer applies the receiver's limits and drops only the offending field; the close and its `reason` are always kept. A message ID must start with `msg`, contain no `/` or U+0000, and fit 64 UTF-8 bytes once JSON-escaped. `providerID`, `modelID` and `variant` must be 1 to 256 UTF-16 code units with no C0, DEL or C1 control characters and no lone surrogates; a missing or invalid `providerID` or `modelID` drops both `requestedModel` and `isAuto`, because the tracker derives `isAuto` only from a valid model, while a missing or invalid `variant` does not affect the other hints (an invalid `variant` alone is removed). The tracker stores the starting model as it was read and checks it only when the close is built: stored messages are not decoded on read, so a model with a missing or non-string field is handled by the same rule, and the close is still published with its `reason` and `turnId`. The tracker stops collecting continuation IDs after 64; a 65th distinct ID, or any invalid ID, drops the whole `continuationIds` list, matching the receiver. The sync watcher applies the same limits again to every close it forwards.

Closes relayed from a connected remote workspace (Experimental Workspaces) arrive as decoded JSON, so neither the relay nor the watcher trusts their shape. `KiloSessionClose.bound` treats its input as unknown: a close whose `sessionID` is missing or fails the `SessionID` schema (a string starting with `ses`, the same rule as the legacy event and session import), or whose `reason` is not one of the four outcomes, is dropped; `parentID` is kept only when it passes the same schema; each optional field is type-checked and bounded on its own and omitted when wrong (`isAuto` is kept only as a boolean, `continuationIds` only as an array of at most 64 valid IDs, with the count checked before any item is read; items are copied by index so a hole in a sparse array counts as an invalid ID and drops the list instead of emitting `null`); message IDs longer than 64 UTF-16 code units are rejected before JSON escaping. For decoded JSON and plain internal event objects it never throws. The workspace relay skips a frame whose `payload` is not a non-null object before reading any of its properties, so such a frame never stops later events on the stream. It normalizes `session.turn.close` payloads this way before they reach the local bus and `/global/event` SSE, and rebuilds each close from the legacy envelope fields only: `type`, the normalized `properties`, and `id`; other top-level keys and keys inside `properties` are not forwarded. A string `id` is kept unchanged, since the legacy SSE contract allows any string event ID and clients deduplicate closes by it. A close whose `id` is missing or not a string already breaks that contract and is dropped; no ID is generated for it, because a local ID could sort above a later remote ID and make a client's completion cache skip that later close. The watcher applies the normalization again, then uploads only when the session ID matches the session ingest route: it starts with `ses_` and is exactly 30 UTF-16 code units long, the prefix included. Otherwise it skips the upload, and the local event is unchanged. A locally generated ID always matches.

`KILO_SESSION_INGEST_URL` does not redirect authenticated uploads to an arbitrary receiver: the session ingest writer disables session sync, with a notice, whenever the variable is set to anything other than the managed account's session ingest URL, so the override is limited to that allowed managed URL. A receiver reached that way gets the same session ID check: a close is uploaded only for an ID that starts with `ses_` and is exactly 30 UTF-16 code units long, the prefix included.

The direct workspace event stream gets the same close normalizer. This is `GET /event` with a workspace selector, either proxied to a remote workspace by workspace routing or forwarded to the hosted session provider for an attachment selector (Cloud's `/kilo/event`). `KiloCloseStream.frames` reads the SSE byte stream frame by frame and forwards each frame as soon as its blank line arrives (LF, CRLF or CR line endings). When both bytes of a CRLF separator are in hand, they stay together with the frame that ends there. When the CR ends a read, the frame is forwarded at once, without waiting for a byte that might complete a CRLF; a following LF belongs to that frame and is never read as a line of its own or as the start of the next frame: it is forwarded only when that frame was forwarded unchanged, and dropped when that frame was rewritten (the rewrite already ends its own separator) or dropped. Each cut frame carries whether it starts the input stream, so no view of an upstream chunk is kept once the first frame is classified. It scans each chunk in place and holds only the current incomplete frame, in one buffer that grows by doubling, so the work stays linear in the stream length however the bytes are chunked.

### Frame size and reconnection

The limit is 1 MiB per frame. Count bytes through the CR of the final blank line or through its LF for an LF-only ending. The LF completing a CRLF separator never counts toward either frame. A frame with 1,048,576 counted bytes passes. At 1,048,577 counted bytes the checker stops immediately, even if the blank line has yet to arrive. It forwards no part of that frame or any later frame on the connection and logs `dropped SSE frame over the size limit` once. Earlier frames are delivered first. The stream ends with a read error so the SDK can reconnect using the last event ID it received. A clean EOF would stop its retry loop. Catch-up depends on the upstream service's replay support.

The checker recognizes `data:` lines and removes leading whitespace after the colon. Only the first bytes of the input stream can be a byte order mark. A later mark is ordinary content. If rejecting or rewriting a leading close would expose a later mark as the first output bytes, the checker prefixes one LF so clients keep that mark as content. Other in-budget frames pass through byte for byte.

The checker treats CRLF as one line ending even across reads. The generated SDK normalizes each read separately. For example, given `data: 1\r` followed by `\ndata: 2\n\n`, the checker sees one frame with two data lines. Reading those chunks directly, the SDK sees two events with values `1` and `2`. This known SDK difference requires a separate fix.

### Hosted and remote closes

The supported hosted format is Cloud's bounded, data-only JSON event with `type` and `properties`, either bare or inside an object-valued `payload`. No top-level event ID is required. An object-valued `payload` takes precedence over the outer object. Only the selected object's own nonblank string `type` identifies the event. A nested `type` inside properties has no effect. The checker and the JetBrains hosted reader also handle explicit event names defensively.

- A typed `session.turn.close` remains a close with the generic `event: message`.
- If the selected type is absent, blank or non-string, an exact `event: session.turn.close` identifies a close. Rewriting preserves the original presence and value of the JSON type. The last event field wins. One optional space after the colon is syntax. Empty names and names with additional leading or trailing whitespace are ignored.
- When a different specific SSE name conflicts with a JSON type and either identifies a close, the checker rejects the data. Arbitrary nested event formats are outside the hosted contract.

`KiloSessionClose.native` rejects a close with an invalid session ID or reason. Otherwise it preserves the event, including its directory, and removes invalid attribution fields, an invalid parent ID or a non-string event ID. An invalid model variant is removed independently. A model with extra keys is rebuilt from the allowed fields. A valid close keeps its exact bytes, including its original spacing and field order.

The legacy remote workspace route reads bare bus events from `kilo serve`. It ignores SSE event names and never selects a payload envelope. `KiloSessionClose.relay` rebuilds a close from its type, normalized properties and string ID. An invalid session ID or reason, or a missing or non-string ID, rejects the close.

A rewritten close has one data line. Rejection removes only the data lines, preserving `event`, `id`, `retry` and comment lines so clients can maintain reconnection state. A trailing incomplete close is discarded even when valid. Other in-budget trailing bytes pass through.

### Response handling

Only the direct workspace event route normalizes closes. Cloud's system feed and non-SSE responses bypass close normalization. The hosted router recognizes `text/event-stream` case-insensitively before parameters, including `Text/Event-Stream; charset=utf-8` and excluding `text/event-streamx`. A streaming 404 is forwarded immediately without inspecting its body for a deleted session.

The Cloud provider translates 401 and 403 responses into local attachment errors before forwarding. For forwarded hosted SSE responses, the router preserves the status and headers such as `Retry-After`, sets `Content-Type` to `text/event-stream`, and strips `Connection`, `Keep-Alive`, `Proxy-Authenticate`, `Proxy-Authorization`, `Proxy-Connection`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`, `Content-Encoding`, `Content-Length` and `Set-Cookie`.

### Turn lifecycle

Ordinary tool steps using the same user message add no ID. New queued user turns have their own close. Each child loop owns its IDs and emits a separate close. No prompt content is added to the close.

A resume runs the same loop with no new user message and starts a new tracker from the latest user message, so it reuses a turn ID. This covers a bare `loop({ sessionID })` and the explicit interrupted-task resume in `kilocode/server/httpapi/handlers/kilocode.ts` (`loop({ sessionID, resume: messageID })`), where the first close is usually `interrupted`. After a turn with no continuation, the resumed close repeats `turnId` T. After a continuation, the latest continuation ID C becomes the resumed close's `turnId`, while T's earlier close already lists C in `continuationIds`. The receiver keeps the first close per turn and ignores a later one for the same `turnId`, so a resumed close for T does not replace T's row, and a resumed close for C adds a row for C. The kept row therefore holds the first close's `reason` and `closed_at`: after an interrupted-task resume it stays `interrupted`, and the final `completed` reason and any continuation IDs added during the resume are not recorded. If both closes for T reach the client queue in one debounce window, the shared `session_close:T` key keeps only the later one.

Metadata is optional for compatibility with older events and a loop that exits before observing a user message. Such closes remain reason-only, with unknown attribution rather than a fabricated ID or selection. No historical reconstruction or backfill is attempted.

The queue coalesces a repeated close by session and `turnId`, preserves distinct turns during debounce/backoff, and retries the captured payload without regenerating IDs. Every close without a `turnId`, whatever other fields it keeps (including one whose `turnId` was dropped as invalid), uses the legacy per-session queue key `session_close`. This is transport retry stability, not durable delivery across a client crash. The receiver deduplicates persisted rows by authenticated user, session and `turnId`, and drops an invalid attribution field on its own without rejecting the close, using the limits above; it treats an invalid `variant` as an invalid `requestedModel`, which the producer avoids by dropping only `variant`.

Local fixture QA from `packages/opencode`:

```sh
bun test --timeout 120000 ./test/kilocode/session/close.test.ts ./test/kilocode/sessions/ingest-queue.test.ts ./test/kilocode/sessions/kilo-sessions-title.test.ts
bun test --timeout 120000 ./test/control-plane/workspace.test.ts --test-name-pattern 'relayed turn closes|null payload'
bun test --timeout 120000 ./test/kilocode/session/close-stream.test.ts ./test/kilocode/server/workspace-close-stream.test.ts
bun test --timeout 120000 ./test/kilocode/server/hosted-routing.test.ts
bun test --timeout 120000 ./test/kilocode/session-prompt-compaction-safety.test.ts --test-name-pattern 'prunes a single-turn|closes a subtask|compacts estimated outgoing|resume|malformed'
```

These checks cover captured selections, producer limits, ordinary follow-ups, real compaction, command-subtask continuations and child isolation, resumed closes, queue retries. `./test/kilocode/sessions/kilo-sessions-title.test.ts` covers the sync watcher mapping directly, including a close whose invalid fields are dropped and wrong-shaped closes. `./test/control-plane/workspace.test.ts` covers relayed remote closes, including a null payload frame and closes without a string event ID. `./test/kilocode/session/close-stream.test.ts`, `./test/kilocode/server/workspace-close-stream.test.ts` and the close test in `./test/kilocode/server/hosted-routing.test.ts` cover the direct event stream: frame splitting across chunks, CRLF separators split across reads and the exact budget, byte-for-byte pass-through, the frame budget and linear chunk handling, release of the first chunk, trailing closes, hosted event names, SDK split-CRLF behavior, last-ID reconnect, streaming 404 responses, parser agreement (byte order mark, read with the SDK's own SSE client after a dropped first frame, data whitespace, envelope by route and payload precedence, media type), control lines of rejected closes, the native hosted contract, and the proxied and hosted paths. No live gateway traffic is required.
