import { describe, expect, test, beforeEach } from "bun:test"
import { IngestQueue } from "../../../src/kilo-sessions/ingest-queue"
import { StatusSync } from "../../../src/kilo-sessions/status-sync"

function scheduler(now: () => number) {
  const tasks = new Map<number, { at: number; fn: () => void }>()
  let next = 1

  const setTimeout = (fn: () => void, ms: number) => {
    const id = next
    next += 1
    tasks.set(id, { at: now() + ms, fn })
    return id as unknown as ReturnType<typeof globalThis.setTimeout>
  }

  const clearTimeout = (timer: ReturnType<typeof globalThis.setTimeout>) => {
    tasks.delete(timer as unknown as number)
  }

  const run = () => {
    const due = Array.from(tasks.entries())
      .filter(([, t]) => t.at <= now())
      .map(([id]) => id)
    for (const id of due) {
      const task = tasks.get(id)
      tasks.delete(id)
      task?.fn()
    }
  }

  const size = () => tasks.size

  const nextAt = () => {
    const at = Array.from(tasks.values())
      .map((t) => t.at)
      .sort((a, b) => a - b)[0]
    return at
  }

  return {
    setTimeout,
    clearTimeout,
    run,
    size,
    nextAt,
  } as const
}

describe("share ingest queue", () => {
  const clock = {
    now: 0,
  }

  beforeEach(() => {
    clock.now = 0
  })

  test("checks the queued session before creating its cloud copy after an account switch", async () => {
    const sched = scheduler(() => clock.now)
    const bootstrapped: string[] = []
    const uploads: string[] = []
    let switched = false
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async (sessionId) => {
        bootstrapped.push(sessionId)
        return { ingestPath: `/api/session/${sessionId}/ingest` }
      },
      getClient: async (sessionId) => {
        if (sessionId === "first-account" && switched) return undefined
        return {
          url: "https://ingest.test",
          fetch: async (input) => {
            uploads.push(String(input))
            return new Response(null, { status: 200 })
          },
        }
      },
    })
    const event = { type: "session_status", data: { status: "idle" } } as const
    expect(await q.sync("first-account", [event])).toBe(true)
    switched = true
    expect(await q.sync("second-account", [event])).toBe(true)
    clock.now = 1000
    sched.run()
    await q.settle(["first-account", "second-account"])
    expect(bootstrapped).toEqual(["second-account"])
    expect(uploads).toEqual(["https://ingest.test/api/session/second-account/ingest?v=2"])
  })

  // A continuation's transcript merges into the session's batch; its retirement must not take background work along.
  const notice = (id: string) => ({ type: "agent_notification", data: { id, message: id } }) as const
  const idle = { type: "session_status", data: { status: "idle" } } as const
  const busy = { type: "session_status", data: { status: "busy" } } as const
  const link = { type: "session_pr_link", data: { platform: "github", prUrl: null, prNumber: null } } as const

  test("drops only a retired continuation's own items from a mixed queued batch", async () => {
    const sched = scheduler(() => clock.now)
    const sent: unknown[] = []
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse(String(init?.body)).data)
          return new Response("{}", { status: 200 })
        },
      }),
    })
    const lease = new AbortController()
    expect(await q.sync("s1", [notice("background"), idle])).toBe(true)
    // The continuation overwrites the background status and adds items only it wants.
    expect(await q.sync("s1", [busy, link, notice("continuation")], lease.signal)).toBe(true)
    lease.abort()
    clock.now = 1000
    sched.run()
    expect(await q.settle(["s1"])).toEqual({ ok: true })
    expect(sent).toEqual([[notice("background"), busy]])
  })

  test("requeues the background items of a mixed upload stopped by a retired continuation", async () => {
    const sched = scheduler(() => clock.now)
    const sent: unknown[] = []
    const started = Promise.withResolvers<void>()
    let attempts = 0
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          if (attempts++ > 0) {
            sent.push(JSON.parse(String(init?.body)).data)
            return new Response("{}", { status: 200 })
          }
          // The first upload is held until the continuation's lease stops it.
          started.resolve()
          const { promise, reject } = Promise.withResolvers<Response>()
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
          return promise
        },
      }),
    })
    const lease = new AbortController()
    expect(await q.sync("s1", [notice("background")])).toBe(true)
    expect(await q.sync("s1", [link], lease.signal)).toBe(true)
    clock.now = 1000
    sched.run()
    await started.promise
    lease.abort()
    expect(await q.settle(["s1"])).toEqual({ ok: true })
    expect(attempts).toBe(2)
    expect(sent).toEqual([[notice("background")]])
  })

  test("keeps a continuation's newer value when a failed background upload of the same key retries", async () => {
    const sched = scheduler(() => clock.now)
    const sent: unknown[] = []
    const started = Promise.withResolvers<void>()
    const held = Promise.withResolvers<Response>()
    let attempts = 0
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          if (attempts++ === 0) {
            started.resolve()
            return held.promise
          }
          sent.push(JSON.parse(String(init?.body)).data)
          return new Response("{}", { status: 200 })
        },
      }),
    })
    const lease = new AbortController()
    expect(await q.sync("s1", [idle])).toBe(true)
    clock.now = 1000
    sched.run()
    await started.promise
    // While the background status uploads, the continuation queues a newer status under the same key.
    expect(await q.sync("s1", [busy], lease.signal)).toBe(true)
    held.resolve(new Response(null, { status: 500 }))
    // Let the failed upload requeue its status before the lease retires and the retry is due.
    await Bun.sleep(0)
    lease.abort()
    clock.now = 10_000
    expect(await q.settle(["s1"])).toEqual({ ok: true })
    expect(sent).toEqual([[busy]])
  })

  test("throttles flush scheduling: later sync does not reschedule", async () => {
    const calls: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          calls.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s1", [{ type: "session", data: { id: "s1", v: 1 } as any }])
    expect(sched.size()).toBe(1)

    clock.now = 900
    await q.sync("s1", [{ type: "session", data: { id: "s1", v: 2 } as any }])
    expect(sched.size()).toBe(1)

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(calls.length).toBe(1)
    expect((calls[0] as any).data[0].data.v).toBe(2)
  })

  test("coalesces same-key updates and sends latest", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s2", [{ type: "session", data: { id: "s2", v: 1 } as any }])
    clock.now = 100
    await q.sync("s2", [{ type: "session", data: { id: "s2", v: 2 } as any }])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)
    expect((sent[0] as any).data.length).toBe(1)
    expect((sent[0] as any).data[0].data.v).toBe(2)
  })

  test("kilo_meta uses stable key and coalesces", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s7", [
      { type: "kilo_meta", data: { platform: "cli", gitUrl: "https://github.com/old/repo.git", gitBranch: "main" } },
    ])
    clock.now = 100
    await q.sync("s7", [
      {
        type: "kilo_meta",
        data: { platform: "vscode", orgId: "org-1", gitUrl: "https://github.com/new/repo.git", gitBranch: "feature" },
      },
    ])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)
    expect((sent[0] as any).data.length).toBe(1)
    expect((sent[0] as any).data[0].type).toBe("kilo_meta")
    expect((sent[0] as any).data[0].data.platform).toBe("vscode")
    expect((sent[0] as any).data[0].data.orgId).toBe("org-1")
    expect((sent[0] as any).data[0].data.gitUrl).toBe("https://github.com/new/repo.git")
    expect((sent[0] as any).data[0].data.gitBranch).toBe("feature")
  })

  test("network failure retries and fill preserves newer updates", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)
    let attempt = 0

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          attempt += 1
          if (attempt === 1) throw new Error("network")
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s3", [{ type: "session", data: { id: "s3", v: 1 } as any }])

    clock.now = 1000
    sched.run() // attempt 1 -> network fail -> requeue due at 2000
    await Bun.sleep(0)

    clock.now = 1500
    await q.sync("s3", [{ type: "session", data: { id: "s3", v: 2 } as any }])

    clock.now = 2000
    sched.run() // attempt 2 -> ok
    await Bun.sleep(0)
    expect(sent.length).toBe(1)
    expect((sent[0] as any).data[0].data.v).toBe(2)
  })

  test("404 does not requeue", async () => {
    const sched = scheduler(() => clock.now)
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => new Response("{}", { status: 404 }),
      }),
    })

    await q.sync("s4", [{ type: "session", data: { id: "s4" } as any }])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(sched.size()).toBe(0)
  })

  test("401 triggers auth error handler and does not requeue", async () => {
    const sched = scheduler(() => clock.now)
    let cleared = false

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      onAuthError: () => {
        cleared = true
      },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => new Response("{}", { status: 401 }),
      }),
    })

    await q.sync("s5", [{ type: "session", data: { id: "s5" } as any }])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(cleared).toBe(true)
    expect(sched.size()).toBe(0)
  })

  test("retry budget exceeded stops requeueing", async () => {
    const errors: Record<string, unknown>[] = []
    const sched = scheduler(() => clock.now)
    let attempts = 0

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: {
        error: (_message, data) => {
          errors.push(data)
        },
      },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => {
          attempts += 1
          throw new Error("network")
        },
      }),
    })

    await q.sync("s6", [{ type: "session", data: { id: "s6" } as any }])
    expect(sched.size()).toBe(1)

    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      const at = sched.nextAt()
      expect(typeof at).toBe("number")

      clock.now = at ?? 0
      sched.run()
      await Bun.sleep(0)

      expect(attempts).toBe(n)
      expect(sched.size()).toBe(n < 7 ? 1 : 0)
    }

    expect(errors.some((e) => e.error === "retry budget exceeded")).toBe(true)
  })

  test("session_open and session_close use stable keys and coalesce", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    // Two session_open events should coalesce to one (stable key)
    await q.sync("s8", [{ type: "session_open", data: {} }])
    clock.now = 100
    await q.sync("s8", [{ type: "session_open", data: {} }])

    // Two session_close events should coalesce, keeping the latest reason
    clock.now = 200
    await q.sync("s8", [{ type: "session_close", data: { reason: "completed" } }])
    clock.now = 300
    await q.sync("s8", [{ type: "session_close", data: { reason: "error" } }])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)

    const payload = sent[0] as { data: { type: string; data: unknown }[] }
    const types = payload.data.map((d) => d.type)
    expect(types).toContain("session_open")
    expect(types).toContain("session_close")
    // Only one of each due to stable keys
    expect(types.filter((t) => t === "session_open").length).toBe(1)
    expect(types.filter((t) => t === "session_close").length).toBe(1)
    // session_close should have the latest reason
    const close = payload.data.find((d) => d.type === "session_close")
    expect((close?.data as { reason: string }).reason).toBe("error")
  })

  test("close retries retain identity and do not overwrite a later turn", async () => {
    const sent: { data: IngestQueue.Data[] }[] = []
    const sched = scheduler(() => clock.now)
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          if (typeof init?.body !== "string") throw new Error("Expected JSON body")
          sent.push(JSON.parse(init.body))
          return new Response("{}", { status: sent.length === 1 ? 503 : 200 })
        },
      }),
    })
    const first: IngestQueue.Data = {
      type: "session_close",
      data: {
        reason: "completed",
        turnId: "msg_start",
        requestedModel: { providerID: "kilo", modelID: "kilo-auto/free" },
        isAuto: true,
        continuationIds: ["msg_compaction", "msg_subtask"],
      },
    }
    await q.sync("parent", [first])
    await q.flush("parent")
    expect(sent.at(0)?.data).toEqual([first])
    const second: IngestQueue.Data = { ...first, data: { ...first.data, turnId: "msg_next" } }
    await q.sync("parent", [second, second])
    clock.now = 1000
    await q.flush("parent")
    expect(sent.at(1)?.data).toEqual([first, second])
    await q.sync("child", [first])
    await q.flush("child")
    expect(sent.at(2)?.data).toEqual([first])
    await q.drain(1000)
  })

  test("session_status uses stable key and coalesces", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s10", [{ type: "session_status", data: { status: "busy" } }])
    clock.now = 100
    await q.sync("s10", [{ type: "session_status", data: { status: "question" } }])
    clock.now = 200
    await q.sync("s10", [{ type: "session_status", data: { status: "idle" } }])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)

    const payload = sent[0] as { data: { type: string; data: unknown }[] }
    const statuses = payload.data.filter((d) => d.type === "session_status")
    // Only one session_status due to stable key
    expect(statuses.length).toBe(1)
    // Should have the latest status
    expect((statuses[0]!.data as { status: string }).status).toBe("idle")
  })

  test("session_status accepts a scheduled item carrying scheduledAt", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-sched", [
      { type: "session_status", data: { status: "scheduled", scheduledAt: "2026-08-28T12:34:56.789Z" } },
    ])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)

    const payload = sent[0] as { data: { type: string; data: unknown }[] }
    const status = payload.data.find((d) => d.type === "session_status")
    expect(status?.data).toEqual({ status: "scheduled", scheduledAt: "2026-08-28T12:34:56.789Z" })
  })

  test("retains all timestamped transitions across the cutoff, same-ms changes, full sync, and retry", async () => {
    const sent: { data: IngestQueue.Data[] }[] = []
    const sched = scheduler(() => clock.now)
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse(String(init?.body)))
          return new Response("{}", { status: sent.length === 1 ? 503 : 200 })
        },
      }),
    })
    const statuses = StatusSync.create()
    const records = [
      statuses.record("cutoff", { status: "question" }, "2026-10-15T07:59:59.900Z"),
      statuses.record("cutoff", { status: "permission" }, "2026-10-15T07:59:59.900Z"),
      statuses.record("cutoff", { status: "idle" }, "2026-10-15T08:00:00.100Z"),
      statuses.record("cutoff", { status: "question" }, "2026-10-15T08:00:00.100Z"),
    ]
    for (const data of records) await q.sync("cutoff", [{ type: "session_status", data }])
    const snapshot = await statuses.snapshot("cutoff", async () => ({ status: "question" }))
    await q.sync("cutoff", [{ type: "session_status", data: snapshot }])
    await q.flush("cutoff")
    expect(sent[0]?.data).toEqual(records.map((data) => ({ type: "session_status", data })))

    clock.now = 2000
    await q.sync("cutoff", [{ type: "session_status", data: snapshot }])
    await q.flush("cutoff")
    expect(sent).toHaveLength(2)
    expect(sent[1]?.data).toHaveLength(4)
    expect(sent[1]?.data).toEqual(expect.arrayContaining(records.map((data) => ({ type: "session_status", data }))))
    expect(sched.size()).toBe(0)
  })

  test("repeated same-status transitions in one millisecond stay distinct while unknown snapshots coalesce", async () => {
    const sent: { data: IngestQueue.Data[] }[] = []
    const sched = scheduler(() => clock.now)
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse(String(init?.body)))
          return new Response("{}", { status: 200 })
        },
      }),
    })
    const statuses = StatusSync.create()
    const instant = "2026-10-15T07:59:59.900Z"
    const records = (["question", "idle", "question"] as const).map((status) =>
      statuses.record("same-ms", { status }, instant),
    )
    await q.sync("same-ms", [{ type: "session_status", data: { status: "busy" } }])
    for (const data of records) await q.sync("same-ms", [{ type: "session_status", data }])
    await q.sync("same-ms", [{ type: "session_status", data: { status: "idle" } }])
    await q.flush("same-ms")
    expect(sent[0]?.data).toEqual([
      { type: "session_status", data: { status: "idle" } },
      ...records.map((data) => ({ type: "session_status" as const, data })),
    ])
    expect(sched.size()).toBe(0)
  })

  test("session_pr_link uses stable key and coalesces", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-pr", [
      { type: "session_pr_link", data: { platform: "github", prUrl: "https://github.com/o/r/pull/1", prNumber: 1 } },
    ])
    clock.now = 100
    await q.sync("s-pr", [
      {
        type: "session_pr_link",
        data: { platform: "gitlab", prUrl: "https://gitlab.com/o/r/-/merge_requests/2", prNumber: 2 },
      },
    ])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)

    const payload = sent[0] as { data: { type: string; data: unknown }[] }
    const links = payload.data.filter((d) => d.type === "session_pr_link")
    expect(links.length).toBe(1)
    expect(links[0]!.data).toEqual({
      platform: "gitlab",
      prUrl: "https://gitlab.com/o/r/-/merge_requests/2",
      prNumber: 2,
    })
  })

  test("session_pr_link clear coalesces over a prior set", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-pr", [
      { type: "session_pr_link", data: { platform: "github", prUrl: "https://github.com/o/r/pull/1", prNumber: 1 } },
    ])
    clock.now = 100
    await q.sync("s-pr", [{ type: "session_pr_link", data: { platform: null, prUrl: null, prNumber: null } }])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)

    const payload = sent[0] as { data: { type: string; data: unknown }[] }
    const links = payload.data.filter((d) => d.type === "session_pr_link")
    expect(links.length).toBe(1)
    expect(links[0]!.data).toEqual({ platform: null, prUrl: null, prNumber: null })
  })

  test("flush sends request with ?v=2 query parameter", async () => {
    const urls: string[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (input, _init) => {
          urls.push(String(input))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s9", [{ type: "session", data: { id: "s9" } as any }])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(urls.length).toBe(1)
    expect(urls[0]).toBe("https://ingest.test/ingest?v=2")
  })

  test("agent_notification distinct ids survive one debounce batch", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-notify", [
      { type: "agent_notification", data: { id: "n1", message: "first" } },
      { type: "agent_notification", data: { id: "n2", message: "second" } },
    ])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)

    expect(sent.length).toBe(1)
    const payload = sent[0] as { data: { type: string; data: { id: string; message: string } }[] }
    expect(payload.data.length).toBe(2)
    const ids = payload.data.map((d) => d.data.id).sort()
    expect(ids).toEqual(["n1", "n2"])
  })

  test("agent_notification with the same id coalesces", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-notify", [{ type: "agent_notification", data: { id: "n1", message: "first" } }])
    clock.now = 100
    await q.sync("s-notify", [{ type: "agent_notification", data: { id: "n1", message: "second" } }])

    clock.now = 1000
    sched.run()
    await Bun.sleep(0)

    expect(sent.length).toBe(1)
    const payload = sent[0] as { data: { type: string; data: { id: string; message: string } }[] }
    expect(payload.data.length).toBe(1)
    expect(payload.data[0].data.message).toBe("second")
  })

  test("drain flushes every pending session and does not re-enqueue on failure", async () => {
    const sent: { sessionId: string; body: unknown }[] = []
    const sched = scheduler(() => clock.now)
    let fail = false

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async (sessionId) => ({ ingestPath: `/ingest/${sessionId}` }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (input, init) => {
          const url = String(input)
          const sessionId = url.includes("/s-a") ? "s-a" : "s-b"
          sent.push({ sessionId, body: JSON.parse((init?.body as string) ?? "{}") })
          if (fail) throw new Error("network")
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-a", [{ type: "session", data: { id: "s-a", v: 1 } as any }])
    await q.sync("s-b", [{ type: "session", data: { id: "s-b", v: 1 } as any }])
    expect(sched.size()).toBe(2)

    await q.drain()
    await Bun.sleep(0)

    expect(sent.length).toBe(2)
    expect(sent.map((s) => s.sessionId).sort()).toEqual(["s-a", "s-b"])
    expect(sched.size()).toBe(0)

    // Failure path: drain POSTs once and does not re-enqueue for retry.
    fail = true
    clock.now = 5000
    await q.sync("s-c", [{ type: "session", data: { id: "s-c", v: 1 } as any }])
    await q.sync("s-d", [{ type: "session", data: { id: "s-d", v: 1 } as any }])
    expect(sched.size()).toBe(2)

    const before = sent.length
    await q.drain()
    await Bun.sleep(0)

    expect(sent.length).toBe(before + 2)
    expect(sched.size()).toBe(0)
  })

  test("drain does not re-enqueue on retryable HTTP status under shutdown", async () => {
    const errors: Record<string, unknown>[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: {
        error: (_message, data) => {
          errors.push(data)
        },
      },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => new Response("", { status: 429 }),
      }),
    })

    await q.sync("s-429", [{ type: "session", data: { id: "s-429", v: 1 } as any }])
    expect(sched.size()).toBe(1)

    await q.drain()
    await Bun.sleep(0)

    // Shutdown path logs the retryable status and drops the item (no re-enqueue).
    expect(errors.some((e) => e.status === 429 && e.shutdown === true)).toBe(true)
    expect(sched.size()).toBe(0)
  })

  test("drain POSTs using cached client/share when resolution fails at teardown", async () => {
    const urls: string[] = []
    const sched = scheduler(() => clock.now)
    let live = true

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => {
        if (!live) return undefined
        return { ingestPath: "/ingest" }
      },
      getClient: async () => {
        if (!live) return undefined
        return {
          url: "https://ingest.test",
          fetch: async (input) => {
            urls.push(String(input))
            return new Response("{}", { status: 200 })
          },
        }
      },
    })

    // Prime cache with a successful flush.
    await q.sync("s-cache", [{ type: "session", data: { id: "s-cache", v: 1 } as any }])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(urls).toEqual(["https://ingest.test/ingest?v=2"])

    // Queue a new item, then break resolution so drain must use the cache.
    clock.now = 2000
    await q.sync("s-cache", [{ type: "session", data: { id: "s-cache", v: 2 } as any }])
    live = false

    await q.drain()
    await Bun.sleep(0)

    expect(urls.length).toBe(2)
    expect(urls[1]).toBe("https://ingest.test/ingest?v=2")
    expect(sched.size()).toBe(0)
  })

  test("drain uses each pending batch's client even after an older flush resolves", async () => {
    const sent: { client: string; url: string; body: unknown }[] = []
    const sched = scheduler(() => clock.now)
    const blocked = Promise.withResolvers<void>()
    const old = Promise.withResolvers<IngestQueue.Client>()
    let aLookups = 0
    let offline = false
    const client = (name: string, status = 200): IngestQueue.Client => ({
      url: "https://ingest.test",
      fetch: async (url, init) => {
        sent.push({ client: name, url: String(url), body: JSON.parse(String(init?.body)) })
        return new Response(null, { status })
      },
    })
    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async (id) => ({ ingestPath: `/ingest/${id}` }),
      getClient: async (id) => {
        if (offline) throw new Error("account lookup unavailable")
        if (id === "b") return client("b")
        const lookup = ++aLookups
        if (lookup === 1) return client("a-old")
        if (lookup === 2) {
          blocked.resolve()
          return old.promise
        }
        return client("a-new")
      },
    })
    const idle: IngestQueue.Data = { type: "session_status", data: { status: "idle" } }
    const busy: IngestQueue.Data = { type: "session_status", data: { status: "busy" } }

    await q.sync("a", [idle])
    const flush = q.flush("a")
    await blocked.promise
    await q.sync("a", [busy])
    await q.sync("b", [idle])
    old.resolve(client("a-old", 503))
    await flush

    offline = true
    await q.drain()
    expect(sent.sort((x, y) => x.client.localeCompare(y.client))).toEqual([
      { client: "a-new", url: "https://ingest.test/ingest/a?v=2", body: { data: [busy] } },
      { client: "a-old", url: "https://ingest.test/ingest/a?v=2", body: { data: [idle] } },
      { client: "b", url: "https://ingest.test/ingest/b?v=2", body: { data: [idle] } },
    ])
    expect(sched.size()).toBe(0)
  })

  test("drain waits for in-flight flush when queue map is empty", async () => {
    const sched = scheduler(() => clock.now)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = false
    let finished = false

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => {
          started = true
          await gate
          finished = true
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-inflight", [{ type: "session", data: { id: "s-inflight" } as any }])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(started).toBe(true)
    expect(finished).toBe(false)
    expect(sched.size()).toBe(0)

    const drained = q.drain()
    let drainDone = false
    void drained.then(() => {
      drainDone = true
    })

    await Bun.sleep(0)
    expect(drainDone).toBe(false)
    expect(finished).toBe(false)

    release()
    await drained
    await Bun.sleep(0)

    expect(finished).toBe(true)
    expect(drainDone).toBe(true)
  })

  test("drain suppresses re-enqueue when joined in-flight flush fails retryably", async () => {
    const sched = scheduler(() => clock.now)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = false

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => {
          started = true
          await gate
          throw new Error("network")
        },
      }),
    })

    await q.sync("s-join-fail", [{ type: "session", data: { id: "s-join-fail" } as any }])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    expect(started).toBe(true)
    expect(sched.size()).toBe(0)

    const drained = q.drain()
    await Bun.sleep(0)

    release()
    await drained
    await Bun.sleep(0)

    // Shutdown suppresses re-enqueue; queue and timers must be empty.
    expect(sched.size()).toBe(0)
  })

  test("drain resolves when the bound expires on a never-settling flush", async () => {
    const errors: { message: string; data: Record<string, unknown> }[] = []
    const sched = scheduler(() => clock.now)
    let started = false

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: {
        error: (message, data) => {
          errors.push({ message, data })
        },
      },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => {
          started = true
          // Never settles — drain must exit via its bound timeout, not the fetch.
          return new Promise<Response>(() => {})
        },
      }),
    })

    await q.sync("s-bound", [{ type: "session", data: { id: "s-bound" } as any }])
    expect(sched.size()).toBe(1)

    const drained = q.drain()
    let drainDone = false
    void drained.then(() => {
      drainDone = true
    })

    // Drain flushes immediately; fetch hangs and schedules the bound timer.
    await Bun.sleep(0)
    expect(started).toBe(true)
    expect(drainDone).toBe(false)
    expect(sched.size()).toBe(1)
    expect(sched.nextAt()).toBe(3000)

    // Advance past the 3s bound and fire the drain's internal timeout.
    clock.now = 3000
    sched.run()
    await drained
    await Bun.sleep(0)

    expect(drainDone).toBe(true)
    expect(errors.some((e) => e.message === "ingest drain timed out")).toBe(true)
    // Bound expiry must not re-enqueue or leave a retry timer.
    expect(sched.size()).toBe(0)
  })

  test("session_close into open debounce window reschedules flush earlier", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    // Open a normal ~1s debounce window with a part.
    await q.sync("s-term", [{ type: "part", data: { id: "p1" } as any }])
    expect(sched.nextAt()).toBe(1000)

    // session_close must pull the flush forward to now (0 wait).
    clock.now = 200
    await q.sync("s-term", [{ type: "session_close", data: { reason: "completed" } }])
    expect(sched.nextAt()).toBe(200)

    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)
    const payload = sent[0] as { data: { type: string }[] }
    expect(payload.data.map((d) => d.type).sort()).toEqual(["part", "session_close"])
  })

  test("part/message-only batch still schedules at now + 1000", async () => {
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => new Response("{}", { status: 200 }),
      }),
    })

    clock.now = 500
    await q.sync("s-coalesce", [{ type: "part", data: { id: "p1" } as any }])
    expect(sched.nextAt()).toBe(1500)

    clock.now = 800
    await q.sync("s-coalesce", [{ type: "message", data: { id: "m1" } as any }])
    // Later non-terminal sync must not move the flush earlier.
    expect(sched.nextAt()).toBe(1500)
  })

  test("terminal batch respects active retry backoff", async () => {
    const sent: unknown[] = []
    const sched = scheduler(() => clock.now)
    let attempt = 0

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          attempt += 1
          if (attempt === 1) throw new Error("network")
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-backoff", [{ type: "session", data: { id: "s-backoff", v: 1 } as any }])
    clock.now = 1000
    sched.run()
    await Bun.sleep(0)
    // Network fail → backoff 1000ms → due at 2000.
    expect(sched.nextAt()).toBe(2000)

    clock.now = 1200
    await q.sync("s-backoff", [{ type: "session_close", data: { reason: "completed" } }])
    // Terminal must still respect retry.until (2000), not fire at now (1200).
    expect(sched.nextAt()).toBe(2000)

    clock.now = 2000
    sched.run()
    await Bun.sleep(0)
    expect(sent.length).toBe(1)
    const payload = sent[0] as { data: { type: string }[] }
    expect(payload.data.map((d) => d.type).sort()).toEqual(["session", "session_close"])
  })

  // Advance the fake clock to the next scheduled timer and fire due timers until
  // the promise resolves. `settle` waits on the injected timer, so the fake
  // scheduler must be pumped for it to progress. Yield first so continuation
  // microtasks (fetch → requeue) register their timers before picking the next one.
  async function pumpUntil(sched: ReturnType<typeof scheduler>, settled: Promise<unknown>, isDone: () => boolean) {
    for (let guard = 0; guard < 500 && !isDone(); guard++) {
      await Bun.sleep(0)
      const at = sched.nextAt()
      if (typeof at === "number" && at > clock.now) clock.now = at
      sched.run()
    }
    await settled
  }

  test("settle waits out retry backoff instead of burning the retry budget", async () => {
    const sched = scheduler(() => clock.now)
    let attempts = 0

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => {
          attempts += 1
          return new Response("{}", { status: attempts < 4 ? 503 : 200 })
        },
      }),
    })

    await q.sync("s-settle", [{ type: "session", data: { id: "s-settle", v: 1 } as any }])

    let done = false
    const settled = q.settle(["s-settle"], 60000).then((result) => {
      done = true
      return result
    })
    await pumpUntil(sched, settled, () => done)

    // Each 503 must be waited out: three retries then success, never six rapid
    // attempts that would exhaust the budget inside the settle window.
    expect(attempts).toBe(4)
    expect(await settled).toEqual({ ok: true })
    expect(sched.size()).toBe(0)
  })

  test("settle joins an in-flight flush before judging its outcome", async () => {
    const sched = scheduler(() => clock.now)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = false
    let finished = false

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => {
          started = true
          await gate
          finished = true
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-join", [{ type: "session", data: { id: "s-join" } as any }])

    let done = false
    const settled = q.settle(["s-join"], 15000).then((result) => {
      done = true
      return result
    })
    await Bun.sleep(0)
    // The flush started, but settle must not resolve before the flush settles.
    expect(started).toBe(true)
    expect(done).toBe(false)

    release()
    await settled
    await Bun.sleep(0)

    expect(finished).toBe(true)
    expect(await settled).toEqual({ ok: true })
  })

  test("settle reports a permanent failure without waiting", async () => {
    const sched = scheduler(() => clock.now)

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async () => new Response("{}", { status: 404 }),
      }),
    })

    await q.sync("s-perm", [{ type: "session", data: { id: "s-perm" } as any }])

    const settled = await q.settle(["s-perm"], 15000)
    expect(settled).toEqual({ ok: false, reason: "failed" })
    expect(sched.size()).toBe(0)
  })

  test("settle backs off through a persistent 503, times out, and keeps the queue", async () => {
    const sched = scheduler(() => clock.now)
    const times: number[] = []
    const sent: unknown[] = []
    let healthy = false

    const q = IngestQueue.create({
      now: () => clock.now,
      setTimeout: sched.setTimeout,
      clearTimeout: sched.clearTimeout,
      log: { error: () => {} },
      getShare: async () => ({ ingestPath: "/ingest" }),
      getClient: async () => ({
        url: "https://ingest.test",
        fetch: async (_input, init) => {
          times.push(clock.now)
          if (!healthy) return new Response("{}", { status: 503 })
          sent.push(JSON.parse((init?.body as string) ?? "{}"))
          return new Response("{}", { status: 200 })
        },
      }),
    })

    await q.sync("s-503", [{ type: "session", data: { id: "s-503", v: 1 } as any }])

    let done = false
    const settled = q.settle(["s-503"], 15000).then((result) => {
      done = true
      return result
    })
    await pumpUntil(sched, settled, () => done)

    // Each 503 waits out its backoff: 0, 1000, 3000, 7000. A settle that flushed
    // a backed-off session would burn the retry budget within the window instead.
    expect(times.slice(0, 4)).toEqual([0, 1000, 3000, 7000])
    expect(times.length).toBeLessThanOrEqual(5)
    // The deadline is a timeout, not a permanent failure, and the timer is cleared.
    expect(await settled).toEqual({ ok: false, reason: "timeout" })

    // The queue was retained: once healthy, the same item is delivered.
    healthy = true
    await q.flush("s-503")
    await Bun.sleep(0)
    expect(sent.length).toBe(1)
    const payload = sent.at(0) as { data: { type: string }[] }
    expect(payload.data.map((item) => item.type)).toEqual(["session"])
  })
})

for (const missing of ["share", "client"] as const) {
  test(`settle fails when ${missing} disappears after a successful upload and recovers on retry`, async () => {
    let available = true
    const sent: unknown[] = []
    const q = IngestQueue.create({
      log: { error: () => {} },
      getShare: async () => (available || missing !== "share" ? { ingestPath: "/ingest" } : undefined),
      getClient: async () =>
        available || missing !== "client"
          ? {
              url: "https://ingest.test",
              fetch: async (_input, init) => {
                sent.push(JSON.parse(String(init?.body)))
                return new Response("{}", { status: 200 })
              },
            }
          : undefined,
    })
    const data = [{ type: "session_status" as const, data: { status: "idle" as const } }]
    await q.sync("s1", data)
    expect(await q.settle(["s1"])).toEqual({ ok: true })
    available = false
    await q.sync("s1", data)
    expect(await q.settle(["s1"])).toEqual({ ok: false, reason: "failed" })
    expect(sent).toHaveLength(1)
    available = true
    await q.sync("s1", data)
    expect(await q.settle(["s1"])).toEqual({ ok: true })
    expect(sent).toHaveLength(2)
  })
}

test("settle does not wait for another session's in-flight flush", async () => {
  const gate = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const q = IngestQueue.create({
    log: { error: () => {} },
    getShare: async (id) => ({ ingestPath: `/ingest/${id}` }),
    getClient: async () => ({
      url: "https://ingest.test",
      fetch: async (url) => {
        if (String(url).includes("unrelated")) {
          started.resolve()
          return gate.promise
        }
        return new Response("{}", { status: 200 })
      },
    }),
  })
  const data = [{ type: "session_status" as const, data: { status: "idle" as const } }]
  await q.sync("unrelated", data)
  const pending = q.flush("unrelated")
  await started.promise
  try {
    await q.sync("selected", data)
    expect(await q.settle(["selected"], 50)).toEqual({ ok: true })
  } finally {
    gate.resolve(new Response("{}", { status: 200 }))
    await pending
  }
})
