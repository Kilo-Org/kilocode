// The host's watch of the move to Kilo v2 (src/migration-watch.ts): it follows the status through the restart onto
// `kilo.db`, waits for the migration plugin, and opens only once the server serves everything.
import { afterEach, expect, test } from "bun:test"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createMigrationWatch, readMigrationStatus } from "../src/migration-watch"
import type { MigrationSnapshot } from "../src/shared/migration-state"

type Status = KiloMigrationRpc.Status

const servers: { stop: (force?: boolean) => unknown }[] = []
afterEach(() => servers.splice(0).forEach((server) => server.stop(true)))

/** A status read that answers each scripted step once, then repeats the last. */
function script(steps: (Status | "absent" | Error)[]) {
  const calls = { count: 0 }
  const read = async () => {
    const step = steps[Math.min(calls.count, steps.length - 1)]!
    calls.count++
    if (step instanceof Error) throw step
    return step
  }
  return { read, calls }
}

test("follows a move through the server's restart and opens at done", async () => {
  const lost = new Error("socket closed")
  const steps = script([
    lost,
    { state: "pending" },
    { state: "backing_up", progress: { unit: "bytes", done: 1, total: 2 } },
    lost,
    lost,
    { state: "converting", progress: { unit: "sessions", done: 1, total: 3 } },
    { state: "done" },
  ])
  const logged: string[] = []
  const watch = createMigrationWatch({ status: steps.read, log: (text) => logged.push(text), interval: 1 })
  const seen: MigrationSnapshot[] = []
  watch.onChange((next) => seen.push(next))
  const first = watch.settled()
  watch.start()
  watch.start()
  expect(await first).toEqual({ phase: "gated", status: { state: "pending" } })
  await watch.ready()
  expect(watch.snapshot()).toEqual({ phase: "open", status: { state: "done" } })
  expect(seen.map((item) => item.status?.state)).toEqual(["pending", "backing_up", "converting", "done"])
  // Each new failure is logged once; the second "socket closed" in a row is not.
  expect(logged).toEqual(["Migration status: socket closed"])
  expect(steps.calls.count).toBe(7)
  // Once open, it stops asking.
  watch.start()
  await Bun.sleep(10)
  expect(steps.calls.count).toBe(7)
})

test("a machine without v1 data, or a server without the migration plugin, opens at once", async () => {
  for (const answer of [{ state: "no_v1_data" } as Status, "absent" as const]) {
    const watch = createMigrationWatch({ status: script([answer]).read, log: () => {}, interval: 1 })
    expect((await watch.settled()).phase).toBe("open")
    await watch.ready()
  }
})

test("persistent failures settle commands but do not open the state hold", async () => {
  const steps = script([new Error("offline"), new Error("offline"), new Error("offline"), { state: "done", elsewhere: { store: "other.db" } }, { state: "done" }])
  const watch = createMigrationWatch({ status: steps.read, log: () => {}, interval: 1 })
  const seen: MigrationSnapshot[] = []
  watch.onChange((next) => seen.push(next))
  expect(await watch.settled()).toEqual({ phase: "gated", unavailable: true })
  await watch.ready()
  expect(seen.map((item) => item.phase)).toEqual(["gated", "gated", "open"])
  watch.dispose()
})

test("a failed move stays gated until it is resumed and done", async () => {
  const failed: Status = {
    state: "failed",
    error: { code: "x", message: "disk", during: "converting", resumable: true },
  }
  const steps = script([failed, failed, { state: "converting" }, { state: "done" }])
  const watch = createMigrationWatch({ status: steps.read, log: () => {}, interval: 1 })
  expect(await watch.settled()).toEqual({ phase: "gated", status: failed })
  await watch.ready()
  expect(watch.snapshot().phase).toBe("open")
})

/** A server that answers the migration status as the real one does over HTTP. */
function server(answer: (count: number) => Response, plugins: () => { id?: string }[]) {
  const calls = { status: 0, plugins: 0 }
  const instance = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/rpc/kilocode.migration/status") return answer(++calls.status)
      if (url.pathname === "/api/plugin") {
        calls.plugins++
        return Response.json({ data: plugins(), location: { directory: "/w" } })
      }
      return new Response("not found", { status: 404 })
    },
  })
  servers.push(instance)
  const target = { url: `http://127.0.0.1:${instance.port}`, authorization: "Basic test" }
  return { calls, read: readMigrationStatus({ server: async () => target, directory: "/w" }) }
}

const unavailable = () =>
  Response.json({ _tag: "RpcError", type: "rpc.unavailable", message: "not loaded" }, { status: 404 })

test("reads the status through the RPC, and tells a loading plugin from a missing one", async () => {
  const ready = server(() => Response.json({ output: { state: "pending" } }), () => [])
  expect(await ready.read()).toEqual({ state: "pending" })

  // Still loading: the Location lists no plugin yet, so the read fails and the watch asks again.
  const loading = server(unavailable, () => [])
  expect(await loading.read().catch((error: { type?: string }) => error.type)).toBe("rpc.unavailable")
  expect(loading.calls.plugins).toBe(1)

  // Loaded without the migration plugin: this server has no gate.
  const missing = server(unavailable, () => [{ id: "kilocode.gateway" }])
  expect(await missing.read()).toBe("absent")

  // Loaded with it (a race with the first answer): not absent, asked again.
  const raced = server(unavailable, () => [{ id: "kilocode.migration" }])
  expect(await raced.read().catch((error: { type?: string }) => error.type)).toBe("rpc.unavailable")
})
