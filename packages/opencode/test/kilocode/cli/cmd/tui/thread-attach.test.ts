import { expect, spyOn, test } from "bun:test"
import { DaemonClient } from "@/kilocode/daemon/client"
import { KiloTuiThreadDaemon } from "@/kilocode/cli/cmd/tui/thread"

test("a resolved absent daemon attaches nothing and probes nothing", async () => {
  const maybe = spyOn(DaemonClient, "maybe")
  let started = false
  try {
    const attached = await KiloTuiThreadDaemon.attach(
      {
        args: { port: 0, hostname: "127.0.0.1", mdns: false, "mdns-domain": "kilo.local", cors: [] },
        cwd: process.cwd(),
        input: async () => undefined,
        start: async () => {
          started = true
        },
      } as Parameters<typeof KiloTuiThreadDaemon.attach>[0],
      { daemon: undefined },
    )
    // The CLI resolves attachment once, so an absent daemon can never be re-probed after a
    // worktree exists: attach takes the resolved value and starts nothing.
    expect(attached).toBe(false)
    expect(started).toBe(false)
    expect(maybe).not.toHaveBeenCalled()
  } finally {
    maybe.mockRestore()
  }
})
