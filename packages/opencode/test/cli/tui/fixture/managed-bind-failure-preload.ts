// Runs before the CLI entry so the TUI command targets a worker that fails the managed
// sign-in listener bind. The compiled CLI sets this global itself; the fixture only supplies
// the same seam without touching production code.
Object.defineProperty(globalThis, "KILO_WORKER_PATH", {
  value: new URL("./managed-bind-failure-worker.ts", import.meta.url).pathname,
  configurable: true,
})
