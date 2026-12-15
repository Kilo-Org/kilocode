import { afterEach, describe, expect, mock, test } from "bun:test"
import * as SDK from "@kilocode/sdk/v2"
import { RunCommand } from "@/cli/cmd/run"

const actual = { ...SDK }

type Event = {
  type: string
  properties: Record<string, unknown>
}

function feed<T>() {
  const list: T[] = []
  let next = Promise.withResolvers<void>()
  const wake = () => {
    next.resolve()
    next = Promise.withResolvers<void>()
  }

  return {
    push(item: T) {
      list.push(item)
      wake()
    },
    async *stream(signal: AbortSignal) {
      signal.addEventListener("abort", wake, { once: true })
      try {
        while (!signal.aborted) {
          const item = list.shift()
          if (item === undefined) {
            await next.promise
            continue
          }
          yield item
        }
      } finally {
        signal.removeEventListener("abort", wake)
      }
    },
  }
}

function task(child: string): Event {
  return {
    type: "message.part.updated",
    properties: {
      part: {
        id: "prt_task",
        type: "tool",
        tool: "task",
        sessionID: "ses_root",
        state: {
          status: "running",
          input: {
            description: "inspect bug",
            prompt: "check child permissions",
            subagent_type: "general",
          },
          metadata: {
            sessionId: child,
          },
          time: { start: 0 },
        },
      },
    },
  }
}

function request(id: string, sessionID: string, managed?: SDK.PermissionRequest["managed"]): SDK.PermissionRequest {
  return {
    id,
    sessionID,
    permission: "bash",
    patterns: ["npm test"],
    metadata: { command: "npm test" },
    always: managed ? [] : ["npm *"],
    ...(managed && { managed }),
  }
}

function idle(): Event {
  return {
    type: "session.status",
    properties: {
      sessionID: "ses_root",
      status: { type: "idle" },
    },
  }
}

function args() {
  return {
    _: [],
    $0: "kilo",
    message: ["hi"],
    command: undefined,
    continue: false,
    session: "ses_root",
    fork: false,
    "cloud-fork": false,
    cloudFork: false,
    share: false,
    model: undefined,
    agent: undefined,
    format: "json",
    file: undefined,
    title: undefined,
    attach: "http://127.0.0.1:4096",
    password: undefined,
    dir: undefined,
    port: undefined,
    variant: undefined,
    thinking: false,
    auto: true,
    "dangerously-skip-permissions": false,
    dangerouslySkipPermissions: false,
    "--": [],
  }
}

const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY")
const exitCode = process.exitCode

afterEach(async () => {
  await mock.module("@kilocode/sdk/v2", () => actual)
  process.exitCode = exitCode ?? 0
  if (tty) {
    Object.defineProperty(process.stdin, "isTTY", tty)
    return
  }
  delete (process.stdin as { isTTY?: boolean }).isTTY
})

type Transport = { signal?: AbortSignal | null }

async function run(
  q: ReturnType<typeof feed<Event>>,
  sdk: Record<string, unknown> & { permission?: object },
  transport: Transport = {},
) {
  const client = {
    config: { get: async () => ({ data: { share: "manual" } }) },
    event: {
      subscribe: async (_input: unknown, opts: { signal: AbortSignal }) => {
        q.push({ type: "server.connected", properties: {} })
        return { stream: q.stream(opts.signal) }
      },
    },
    kilocode: {
      drainSession: async (input: { sessionID: string; token: string }) => {
        q.push({ type: "session.drained", properties: input })
        return { data: true }
      },
    },
    ...sdk,
    permission: { list: async () => ({ data: [] }), ...sdk.permission },
  }
  await mock.module("@kilocode/sdk/v2", () => ({
    createKiloClient: (config: Transport & { fetch?: () => Promise<Response> }) => {
      transport.signal = config.signal
      config.fetch = async () =>
        Response.json({
          paths: {
            "/kilocode/session/{sessionID}/drain": { post: { operationId: "kilocode.drainSession" } },
          },
        })
      return client
    },
  }))

  Object.defineProperty(process.stdin, "isTTY", {
    configurable: true,
    value: true,
  })

  return RunCommand.handler(args() as never)
}

describe("cli run auto permissions", () => {
  test("auto approves tracked subagent permissions and ignores unrelated sessions", async () => {
    const q = feed<Event>()
    const calls: Array<{ requestID: string; reply: string }> = []
    const done = Promise.withResolvers<void>()

    const sdk = {
      permission: {
        reply: async (input: { requestID: string; reply: string }) => {
          calls.push(input)
          if (input.requestID === "perm_child") done.resolve()
          return { data: true }
        },
      },
      session: {
        get: async (input: { sessionID: string }) => ({
          data: { id: input.sessionID, directory: "/tmp/project" },
        }),
        prompt: async () => {
          q.push(task("ses_child"))
          q.push({ type: "permission.asked", properties: request("perm_other", "ses_other") })
          q.push({ type: "permission.asked", properties: request("perm_child", "ses_child") })
          q.push(idle())
          await done.promise
          return { data: undefined }
        },
      },
    }

    await run(q, sdk)

    expect(calls).toEqual([{ requestID: "perm_child", reply: "once" }])
  })

  test("auto rejects live managed requests and refused approvals but still approves ordinary requests", async () => {
    const q = feed<Event>()
    const calls: Array<{ requestID: string; reply: string }> = []
    const managed = { revision: 1 }

    await run(q, {
      permission: {
        reply: async (input: { requestID: string; reply: string }) => {
          calls.push(input)
          return { data: !(input.requestID === "perm_changed" && input.reply === "once") }
        },
      },
      session: {
        get: async (input: { sessionID: string }) => ({ data: { id: input.sessionID, directory: "/tmp/project" } }),
        prompt: async () => {
          q.push(task("ses_child"))
          q.push({ type: "permission.asked", properties: request("perm_other", "ses_other", managed) })
          q.push({ type: "permission.asked", properties: request("perm_managed", "ses_child", managed) })
          q.push({ type: "permission.asked", properties: request("perm_changed", "ses_child") })
          q.push({ type: "permission.asked", properties: request("perm_local", "ses_child") })
          return { data: undefined }
        },
      },
    })

    expect(calls).toEqual([
      { requestID: "perm_managed", reply: "reject" },
      { requestID: "perm_changed", reply: "once" },
      { requestID: "perm_changed", reply: "reject" },
      { requestID: "perm_local", reply: "once" },
    ])
    expect(process.exitCode).toBe(1)
  })

  test("rejects only the resumed session's pending managed request before sending a prompt", async () => {
    const q = feed<Event>()
    const transport: Transport = {}
    const managed = { revision: 1 }
    const reply = mock(async (_input: { requestID: string; reply: string }) => ({ data: true }))
    const prompt = mock(async () => ({ data: undefined }))

    await run(
      q,
      {
        permission: {
          list: async (_input: unknown, opts: { signal: AbortSignal }) => {
            expect(transport.signal).toBe(opts.signal)
            return {
              data: [
                request("perm_other", "ses_other", managed),
                request("perm_local", "ses_root"),
                request("perm_managed", "ses_root", managed),
              ],
            }
          },
          reply,
        },
        session: {
          get: async (input: { sessionID: string }) => ({ data: { id: input.sessionID, directory: "/tmp/project" } }),
          prompt,
        },
      },
      transport,
    )

    expect(reply.mock.calls).toEqual([[{ requestID: "perm_managed", reply: "reject" }]])
    expect(prompt).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  test("a failed prompt aborts a blocked permission reply during cleanup", async () => {
    const q = feed<Event>()
    const transport: Transport = {}
    const started = Promise.withResolvers<void>()
    let aborted = false
    const sdk = {
      permission: {
        reply: async () => {
          const signal = transport.signal
          expect(signal).toBeInstanceOf(AbortSignal)
          if (!signal) throw new Error("Missing client cancellation signal")
          const result = Promise.withResolvers<never>()
          signal.addEventListener(
            "abort",
            () => {
              aborted = true
              result.reject(signal.reason)
            },
            { once: true },
          )
          started.resolve()
          return result.promise
        },
      },
      session: {
        get: async (input: { sessionID: string }) => ({ data: { id: input.sessionID, directory: "/tmp/project" } }),
        prompt: async () => {
          q.push(task("ses_child"))
          q.push({ type: "permission.asked", properties: request("perm_child", "ses_child") })
          await started.promise
          throw new Error("intentional prompt failure")
        },
      },
    }
    await run(q, sdk, transport)
    expect(aborted).toBe(true)
    expect(process.exitCode).toBe(1)
  })

  test("handles a tracked child's network retry without touching another session", async () => {
    const q = feed<Event>()
    const transport: Transport = {}
    const done = Promise.withResolvers<void>()
    const calls: string[] = []
    const sdk = {
      network: {
        reply: async (input: { requestID: string }) => {
          expect(transport.signal).toBeInstanceOf(AbortSignal)
          calls.push(input.requestID)
          done.resolve()
          return { data: true }
        },
      },
      session: {
        get: async (input: { sessionID: string }) => ({ data: { id: input.sessionID, directory: "/tmp/project" } }),
        prompt: async () => {
          q.push(task("ses_child"))
          q.push({ type: "session.network.asked", properties: { id: "net_other", sessionID: "ses_other" } })
          q.push({ type: "session.network.asked", properties: { id: "net_child", sessionID: "ses_child" } })
          await done.promise
          return { data: undefined }
        },
      },
    }
    await run(q, sdk, transport)
    expect(calls).toEqual(["net_child"])
  }, 15_000)
})
