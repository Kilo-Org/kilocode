import { expect, test } from "bun:test"
import * as Log from "@opencode-ai/core/util/log"
import { Server, type Listener } from "../../../src/server/server"

void Log.init({ print: false })

function fake(name: string, stopped: string[]): Listener {
  return {
    hostname: "127.0.0.1",
    port: 3210,
    url: new URL("http://127.0.0.1:3210"),
    urls: { local: "http://127.0.0.1:3210", bind: "127.0.0.1:3210" },
    stop: async () => {
      stopped.push(name)
    },
  }
}

test("managed listener binds an OS-assigned loopback port without the legacy fixed-port probe", async () => {
  const start = Server.listenEphemeralLoopback
  expect(typeof start).toBe("function")
  const listener = await start()
  try {
    expect(listener.hostname).toBe("127.0.0.1")
    expect(listener.port).toBeGreaterThan(0)
    // The legacy port-0 preference probes 4096 first; the private managed listener must never take it.
    expect(listener.port).not.toBe(4096)
    expect(listener.url.hostname).toBe("127.0.0.1")
  } finally {
    await listener.stop(true)
  }
})

test("a failed managed bind replaces the old listener with nothing and a retry starts clean", async () => {
  // Loaded dynamically so the suite still runs against the pre-fix tree, where the module is absent.
  const { createManagedListener } = await import("../../../src/cli/tui/managed-listener")
  const stopped: string[] = []
  let binds = 0
  const managed = createManagedListener(async () => {
    binds++
    if (binds === 2) throw new Error("listen EADDRINUSE: address already in use 127.0.0.1:0")
    return fake(`listener-${binds}`, stopped)
  })

  expect(await managed.start()).toEqual({ url: "http://127.0.0.1:3210/" })
  await expect(managed.start()).rejects.toThrow("EADDRINUSE")
  // The previous listener was stopped, the failed bind left nothing current, and stop stays a no-op.
  expect(stopped).toEqual(["listener-1"])
  await managed.stop()
  expect(stopped).toEqual(["listener-1"])
  // A retry is a clean start, not a second listener next to half state.
  expect(await managed.start()).toEqual({ url: "http://127.0.0.1:3210/" })
  await managed.stop()
  expect(stopped).toEqual(["listener-1", "listener-3"])
})

test("a first managed bind failure leaves nothing listening and the next start succeeds", async () => {
  const { createManagedListener } = await import("../../../src/cli/tui/managed-listener")
  const stopped: string[] = []
  let binds = 0
  const managed = createManagedListener(async () => {
    binds++
    if (binds === 1) throw new Error("listen EACCES: permission denied 127.0.0.1:0")
    return fake("retry", stopped)
  })

  await expect(managed.start()).rejects.toThrow("EACCES")
  await managed.stop()
  expect(stopped).toEqual([])
  expect(await managed.start()).toEqual({ url: "http://127.0.0.1:3210/" })
  await managed.stop()
  expect(stopped).toEqual(["retry"])
})
