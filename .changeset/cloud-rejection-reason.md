---
"@kilocode/cli": patch
---

Show the HTTP status and a bounded, redacted server reason when a Cloud Agent transport request is rejected, instead of only a generic message. Long bodies are bounded, cookie header values and token-like values are redacted, and a stalled body falls back to the status.

This changes the transport error text only. In this build `kilo cloud` still stops at the managed-account gate before any request, so the command itself remains unavailable.
