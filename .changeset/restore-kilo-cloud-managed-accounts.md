---
"@kilocode/cli": patch
---

Restore the `kilo cloud` commands for personal managed accounts. `start` and `send` use the signed-in
managed account, `status` and `result` accept the displayed web session ID, and `--stream` follows the
session event feed.
