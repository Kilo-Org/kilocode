# session/interrupt

## POST /api/session/{sessionID}/interrupt

Stop the session's agent if it is running in this server process; interrupted=false means nothing was running. With resume=true it continues with pending steer items, compaction and moves, while queued messages keep waiting. With steer=true a running compaction finishes before the prompt is delivered.

Parameters:
- `resume?: "true" | "false"` Set to true to resume pending steering input and next-in-line control items after interrupting.
- `steer?: "true" | "false"`

Returns: `SessionInterruptResponse`

## Types

- `SessionInterruptResponse`: `{ interrupted: boolean }`
