// kilocode_change - new file
import { expect, test } from "bun:test"
import http from "node:http"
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

function requestedPort(value: unknown) {
  if (typeof value === "number") return value
  if (typeof value === "object" && value !== null && "port" in value) return value.port
  return undefined
}

// Records every `http.Server.listen` request, so the test sees the bind the listener actually
// asks for rather than only the port the OS assigned afterwards.
function captureBinds() {
  const proto = http.Server.prototype
  const original = proto.listen
  const requests: unknown[] = []
  const patched = function (this: http.Server, ...args: unknown[]) {
    requests.push(args[0])
    return Reflect.apply(original, this, args)
  }
  Object.defineProperty(proto, "listen", { configurable: true, writable: true, value: patched })
  return {
    requests,
    restore() {
      Object.defineProperty(proto, "listen", { configurable: true, writable: true, value: original })
    },
  }
}

test("managed listener's first bind requests an OS-assigned loopback port", async () => {
  const bind = captureBinds()
  try {
    const start = Server.listenEphemeralLoopback
    expect(typeof start).toBe("function")
    const listener = await start()
    try {
      // A regression to the legacy fixed-port preference asks for 4096 before falling back.
      expect(bind.requests.length).toBeGreaterThan(0)
      expect(requestedPort(bind.requests[0])).toBe(0)
      expect(listener.hostname).toBe("127.0.0.1")
      expect(listener.port).toBeGreaterThan(0)
      expect(listener.url.hostname).toBe("127.0.0.1")
    } finally {
      await listener.stop(true)
    }
  } finally {
    bind.restore()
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
