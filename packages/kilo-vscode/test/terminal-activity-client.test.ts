import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import type { KiloTerminalActivityRpc } from "@opencode/schema/kilocode/terminal-activity"
import { terminalActivity } from "../src/agent-manager/terminal-activity"

type Snapshot = Record<string, KiloTerminalActivityRpc.State>

function fixture(snapshot: (directory: string, input: unknown) => Promise<Snapshot>) {
  const requests: string[] = []
  const states: Snapshot[] = []
  const logs: string[] = []
  const targets = new Map([
    ["term-a", { ptyID: "pty_a", directory: "/worktree-a" }],
    ["term-b", { ptyID: "pty_b", directory: "/worktree-b" }],
    ["term-c", { ptyID: "pty_c", directory: "/worktree-a" }],
  ])
  const client = OpenCode.make({
    baseUrl: "http://terminal.test",
    fetch: Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init)
        const url = new URL(request.url)
        expect(url.pathname).toBe("/api/rpc/kilocode.terminal-activity/snapshot")
        const directory = url.searchParams.get("location[directory]")
        if (!directory) throw new Error("Missing RPC directory")
        requests.push(directory)
        return Response.json({ output: await snapshot(directory, await request.json()) })
      },
      { preconnect: fetch.preconnect },
    ),
  })
  const read = terminalActivity({
    connection: { client: async () => client },
    ptyFor: (id) => targets.get(id),
    post: (value) => states.push(value),
    log: (message) => logs.push(message),
  })
  return { read, requests, states, logs, targets }
}

test("groups by owning directory, limits overlap, and ignores a replaced PTY", async () => {
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<void>()
  const activity = fixture(async (directory, input): Promise<Snapshot> => {
    if (directory === "/worktree-b") {
      expect(input).toEqual({ input: { ids: ["pty_b"] } })
      return { pty_b: "busy", unrelated: "waiting" }
    }
    expect(input).toEqual({ input: { ids: ["pty_a", "pty_c"] } })
    started.resolve()
    await response.promise
    return { pty_a: "busy", pty_c: "waiting" }
  })
  const first = activity.read(["term-a", "term-b", "term-c", "unknown"])
  await Promise.race([
    started.promise,
    first.then(() => {
      throw new Error("Snapshot completed before the fixture request")
    }),
  ])
  try {
    await activity.read(["term-a"])
    expect(activity.states).toEqual([])
    activity.targets.set("term-a", { ptyID: "pty_replacement", directory: "/worktree-a" })
  } finally {
    response.resolve()
    await first
  }
  expect(activity.requests.toSorted()).toEqual(["/worktree-a", "/worktree-b"])
  expect(activity.states).toEqual([{ "term-b": "busy", "term-c": "waiting" }])
})

test("a failed directory clears its activity without clearing healthy worktrees", async () => {
  let fail = false
  const activity = fixture(async (directory): Promise<Snapshot> => {
    if (fail && directory === "/worktree-a") throw new Error("Snapshot failed")
    return directory === "/worktree-a" ? { pty_a: "waiting" } : { pty_b: "busy" }
  })
  await activity.read(["term-a", "term-b"])
  expect(activity.states.at(-1)).toEqual({ "term-a": "waiting", "term-b": "busy" })
  fail = true
  await activity.read(["term-a", "term-b"])
  expect(activity.states.at(-1)).toEqual({ "term-b": "busy" })
  await activity.read(["term-a"])
  expect(activity.states.at(-1)).toEqual({})
  expect(activity.logs).toEqual(["Terminal activity snapshot unavailable: Transport: Snapshot failed"])
})

test("requests every attached PTY in bounded batches after skipping pending tabs", async () => {
  const sizes: number[] = []
  const activity = fixture(async (_, input) => {
    const { ids } = (input as { input: { ids: string[] } }).input
    sizes.push(ids.length)
    return Object.fromEntries(ids.map((id) => [id, "busy"]))
  })
  const ids = Array.from({ length: 205 }, (_, i) => `tab-${i}`)
  for (const id of ids) activity.targets.set(id, { ptyID: `pty-${id}`, directory: "/many" })
  await activity.read([...Array<string>(120).fill("pending"), ...ids])
  expect(sizes.toSorted((a, b) => a - b)).toEqual([5, 100, 100])
  expect(activity.states).toEqual([Object.fromEntries(ids.map((id) => [id, "busy"]))])
})
