// kilocode_change - new file
// Runs before the CLI entry so the TUI command targets a worker that fails the managed
// sign-in listener bind. The compiled CLI sets this global itself; the fixture only supplies
// the same seam without touching production code. fileURLToPath keeps the Windows drive path
// valid (URL pathname is `/C:/...`, which is not a path a worker can load).
import { fileURLToPath } from "node:url"

Object.defineProperty(globalThis, "KILO_WORKER_PATH", {
  value: fileURLToPath(new URL("./managed-bind-failure-worker.ts", import.meta.url)),
  configurable: true,
})
