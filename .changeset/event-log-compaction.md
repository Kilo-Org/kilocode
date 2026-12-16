---
"@kilocode/cli": patch
"kilo-code": patch
---

Prune redundant `message.updated` and `message.part.updated` full-snapshot events from idle local sessions during the daily maintenance pass, keeping only the newest snapshot per entity, and vacuum the freed space so the append-only event log can no longer grow without bound. Bound large transcript pages sent to the VS Code webview, paginate child-session history, and avoid rebuilding the tool index for metadata-only message updates.
