---
"kilo-code": patch
---

Fix subagent-triggered webview renderer crashes without limiting subagent concurrency: auto-adopted child sessions are tracked without eagerly loading their transcripts, hidden child transcript events are dropped until a task card or inspector opens, and closing a task card releases its cached transcript so it can no longer accumulate across a long session.
