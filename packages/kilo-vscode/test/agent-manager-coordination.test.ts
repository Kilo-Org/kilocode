import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { setImmediate } from "node:timers/promises"
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client"
import { AgentUpdates, type Child } from "../src/agent-manager/coordination/updates"
import type { PRStatus } from "../src/agent-manager/types"
import { epicMessages } from "../src/shared/epic-messages"

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

// Let async message reads and worktree cleanup settle before advancing to the next batch.
async function advance(ms: number) {
  jest.advanceTimersByTime(ms)
  await setImmediate()
}

function setup(failures = 0) {
  const children: Child[] = ["api", "web"].map((name) => ({
    projectId: "app", name, sessionId: `ses_${name}`, parentSessionId: "ses_parent", worktreeId: name,
  }))
  const prompts: { sessionID: string; text: string; metadata: unknown }[] = []
  const attempts: string[] = []
  const prs = new Map<string, PRStatus>()
  const other = new Map<string, PRStatus>()
  const refreshed: string[] = []
  const freed: string[] = []
  const hidden = new Set<string>()
  const nested = new Set<string>()
  const grandchildren = new Set<string>()
  const active = new Set<string>()
  const parents = new Map<string, string>()
  const reads: string[] = []
  const directories: string[] = []
  const answers = new Map<string, string>()
  const project = {
    loading: false, jobsOffline: false, jobs: 0, activeReads: 0, status: Promise.resolve(), locations: new Map<string, string>(),
  }
  let dispatch: (event: OpenCodeEvent) => void
  let client: OpenCodeClient | undefined
  const updates = new AgentUpdates({
    inventory: () => ({
      children: children.filter((item) => !hidden.has(item.sessionId)),
      retained: project.loading ? undefined : new Set(children.flatMap((item) =>
        hidden.has(item.sessionId) ? [item.sessionId] : [item.sessionId, item.parentSessionId],
      )),
    }),
    prs: (id) => id === "app" ? prs : other,
    refresh: async (project, id) => { refreshed.push(`${project}:${id}`) },
    onEvent: (listener) => {
      dispatch = listener
      return () => undefined
    },
    client: async () => (client ??= {
      experimental: { job: { list: async (input: { sessionID: string; kind: string; status: string; descendants?: boolean }) => {
        project.jobs++
        if (project.jobsOffline) throw new Error("offline")
        if (input.kind !== "subagent" || input.status !== "running") return []
        if (input.descendants && grandchildren.has(input.sessionID)) return [{ id: "ses_grandchild", sessionID: "ses_native" }]
        return nested.has(input.sessionID) ? [{ id: "ses_native" }] : []
      } } },
      session: {
        active: async () => {
          project.activeReads++
          await project.status
          return Object.fromEntries([...active].map((id) => [id, { type: "running" }]))
        },
        get: async ({ sessionID }: { sessionID: string }) => {
          reads.push(sessionID)
          const directory = project.locations.get(sessionID) ?? `/work/${sessionID}`
          return { parentID: parents.get(sessionID), location: { directory } }
        },
        list: async ({ directory }: { directory: string }) => {
          directories.push(directory)
          return { data: [...parents].map(([id, parentID]) => ({ id, parentID })) }
        },
        synthetic: async (input: (typeof prompts)[number] & { id: string }) => {
          attempts.push(input.id)
          if (attempts.length <= failures) throw new Error("offline")
          prompts.push(input)
        },
      },
      message: { list: async ({ sessionID }: { sessionID: string }) => ({
        data: [{ type: "assistant", content: [{ type: "text", text: answers.get(sessionID) ?? `**Done** ${sessionID}` }] }],
      }) },
    } as never),
    free: async (child) => {
      freed.push(child.sessionId)
      child.worktreeId = undefined
      return undefined
    },
    timing: { settle: 10, wait: 50, poll: 100, wake: 300, batch: 500, review: 2_000, retry: 500 },
    log: () => undefined,
  })
  const emit = (type: string, sessionID: string, data = {}) =>
    dispatch({ type, data: { sessionID, ...data } } as OpenCodeEvent)
  return { updates, prompts, attempts, children, hidden, nested, grandchildren, active, parents, reads, directories, answers, project, prs, other, refreshed, freed, emit, [Symbol.dispose]: () => updates.dispose() }
}

test("30 workers share overlapping status checks and skip ancestry when only their coordinator stays active", async () => {
  using t = setup()
  const gate = Promise.withResolvers<void>()
  t.project.status = gate.promise
  while (t.children.length < 30) {
    const name = `task${t.children.length}`
    t.children.push({ ...t.children[0], name, worktreeId: name, sessionId: `ses_${name}` })
  }
  const counts = () => ({
    jobs: t.project.jobs, active: t.project.activeReads, get: t.reads.length, list: t.directories.length,
  })
  for (const child of t.children) {
    t.updates.delegated(child.sessionId)
    t.active.add(child.sessionId)
    t.emit("session.execution.succeeded", child.sessionId)
  }
  await advance(10)
  gate.resolve()
  await setImmediate()
  const settling = counts()
  expect(t.refreshed).toEqual([])
  t.active.clear()
  t.active.add("ses_parent")
  await advance(90)
  await advance(300)
  expect(t.refreshed).toEqual(t.children.map((child) => `app:${child.worktreeId}`))
  expect(t.prompts).toHaveLength(1)
  expect(epicMessages(t.prompts[0].metadata)).toMatchObject(
    t.children.map((child) => ({ from: child.sessionId, body: `**Done** ${child.sessionId}` })),
  )
  expect({ settling, total: counts() }).toEqual({
    settling: { jobs: 30, active: 1, get: 0, list: 0 },
    total: { jobs: 60, active: 2, get: 0, list: 0 },
  })
})

test("a failed shared status read retries with one ancestry check per directory and independent results", async () => {
  using t = setup()
  t.children.push({ ...t.children[0], name: "docs", sessionId: "ses_docs", worktreeId: "docs" })
  const gate = Promise.withResolvers<void>()
  t.project.status = gate.promise
  for (const child of t.children) {
    t.updates.delegated(child.sessionId)
    t.emit("session.execution.succeeded", child.sessionId)
  }
  await advance(10)
  gate.reject(new Error("offline"))
  await setImmediate()
  expect(t.project.activeReads).toBe(1)
  expect(t.refreshed).toEqual([])
  t.project.status = Promise.resolve()
  t.project.locations.set("ses_web", "/work/ses_api")
  t.active.add("ses_native")
  t.parents.set("ses_native", "ses_api")
  await advance(90)
  expect(t.project.activeReads).toBe(2)
  expect(t.directories).toEqual(["/work/ses_api", "/work/ses_docs"])
  expect(t.refreshed).toEqual(["app:web", "app:docs"])
  t.updates.userPrompted("ses_api")
  t.active.clear()
  await advance(300)
  expect(t.prompts[0].text).toContain("Done** ses_web")
  expect(t.prompts[0].text).not.toContain("ses_api")
})

test("a descendant stopping without waking the worker releases its result once", async () => {
  using t = setup()
  t.parents.set("ses_quiet", "ses_api")
  t.active.add("ses_quiet")
  t.updates.delegated("ses_api")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(400)
  expect(t.prompts).toEqual([])
  t.active.clear()
  await advance(100)
  await advance(600)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("Done** ses_api")
  expect(t.refreshed).toEqual(["app:api"])
})

test("unrelated active sessions cost one directory listing and no lookups outside the worker", async () => {
  using t = setup()
  for (let i = 0; i < 100; i++) t.active.add(`ses_other_${i}`)
  t.parents.set("ses_other_0", "ses_other_tab")
  t.updates.delegated("ses_api")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(300)
  expect(t.prompts).toHaveLength(1)
  expect(t.reads.filter((id) => id !== "ses_api")).toHaveLength(0)
  expect(t.reads.length).toBeLessThanOrEqual(1)
  expect(t.directories).toEqual(["/work/ses_api"])
})

for (const stage of ["grandchild job", "resumed child", "resumed grandchild"]) {
  test(`reports only the final worker answer with a ${stage}`, async () => {
    using t = setup()
    t.updates.delegated("ses_api")
    t.answers.set("ses_api", "Waiting for native results")
    t.parents.set("ses_unrelated", "ses_web")
    t.parents.set("ses_native", "ses_api")
    t.parents.set("ses_grandchild", "ses_native")
    t.active.add("ses_unrelated")
    if (stage === "grandchild job") t.grandchildren.add("ses_api")
    if (stage === "resumed child") t.active.add("ses_native")
    if (stage === "resumed grandchild") t.active.add("ses_grandchild")
    t.emit("session.execution.succeeded", "ses_api")
    await advance(10)
    await advance(300)
    expect(t.prompts).toEqual([])
    t.grandchildren.clear()
    t.active.delete("ses_native")
    t.active.delete("ses_grandchild")
    t.emit("session.execution.started", "ses_api")
    await advance(100)
    await advance(300)
    expect(t.prompts).toEqual([])
    t.answers.set("ses_api", "Verified nested outcome")
    t.emit("session.execution.succeeded", "ses_api")
    await advance(10)
    await advance(600)
    expect(t.prompts).toHaveLength(1)
    expect(t.prompts[0].sessionID).toBe("ses_parent")
    expect(t.prompts[0].text).toContain("Verified nested outcome")
    expect(t.prompts[0].text).not.toContain("Waiting")
    expect(t.refreshed).toEqual(["app:api"])
  })
}

test("a worker waiting on native subagents reports only its final result, without holding back its sibling", async () => {
  using t = setup()
  t.nested.add("ses_api")
  for (const id of ["ses_api", "ses_web"]) {
    t.updates.delegated(id)
    t.emit("session.execution.succeeded", id)
  }
  await advance(10)
  await advance(300)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("Done** ses_web")
  expect(t.prompts[0].text).not.toContain("ses_api")
  t.nested.clear()
  t.emit("session.execution.started", "ses_api")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(300)
  expect(t.prompts).toHaveLength(2)
  expect(t.prompts[1].text).toContain("Done** ses_api")
  expect(t.refreshed).toEqual(["app:web", "app:api"])
})

test("a failed job lookup retries a success without hiding an execution failure", async () => {
  using t = setup()
  t.project.jobsOffline = true
  t.updates.delegated("ses_api")
  t.updates.delegated("ses_web")
  t.emit("session.execution.succeeded", "ses_api")
  t.emit("session.execution.failed", "ses_web")
  await advance(10)
  await advance(300)
  expect(t.prompts[0].text).toContain("stopped with an error")
  expect(t.prompts[0].text).not.toContain("ses_api")
  t.project.jobsOffline = false
  await advance(100)
  await advance(300)
  expect(t.prompts[1].text).toContain("Done** ses_api")
})

test("two workers finishing together wake only their parent, once, with separate messages", async () => {
  using t = setup()
  for (const id of ["ses_api", "ses_web"]) {
    t.updates.delegated(id)
    t.emit("session.execution.succeeded", id)
  }
  await advance(10)
  await advance(300)
  expect(t.prompts).toMatchObject([{ sessionID: "ses_parent", text: expect.stringContaining('<background-result kind="agent-manager" event="update">') }])
  const messages = epicMessages(t.prompts[0]!.metadata)
  expect(messages).toMatchObject([
    { from: "ses_api", body: "**Done** ses_api", event: false },
    { from: "ses_web", body: "**Done** ses_web", event: false },
  ])
  // If any row is unreadable, display the original prompt rather than dropping part of the update.
  expect(epicMessages({ "kilo.epicMessages": [messages![0], null] })).toBeUndefined()
})

test("a reply to the parent replaces the completion, but not a subsequent execution error", async () => {
  using t = setup()
  for (const result of ["succeeded", "failed"]) {
    t.updates.prompted("ses_parent", "ses_api")
    t.updates.prompted("ses_api", "ses_parent", true)
    t.emit(`session.execution.${result}`, "ses_api")
    await advance(10)
    await advance(300)
  }
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("stopped with an error")
})

test("user takeover silences a worker until its parent delegates again", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  t.emit("permission.asked", "ses_api", { id: "per_1" })
  await advance(50)
  t.updates.userPrompted("ses_api")
  t.updates.prompted("ses_other", "ses_api")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(300)
  expect(t.prompts).toEqual([])

  t.updates.prompted("ses_parent", "ses_api")
  t.emit("session.execution.failed", "ses_api")
  await advance(10)
  await advance(300)
  expect(t.prompts[0]?.text).toContain("stopped with an error")
})

test("reports sustained waits once and ignores quickly answered requests", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  t.emit("permission.asked", "ses_api", { id: "per_1" })
  t.emit("permission.replied", "ses_api", { requestID: "per_1" })
  t.emit("form.created", "ses_api", { form: { id: "frm_1", sessionID: "ses_api" } })
  t.emit("form.replied", "ses_api", { id: "frm_1" })
  await advance(400)
  expect(t.prompts).toEqual([])
  t.emit("permission.asked", "ses_api", { id: "per_2" })
  t.emit("permission.asked", "ses_api", { id: "per_3" })
  await advance(400)
  expect(epicMessages(t.prompts[0]!.metadata)).toMatchObject([{ from: "ses_api", event: true }])
  expect(t.prompts[0]!.text).toContain("waits for the user")
  t.emit("permission.replied", "ses_api", { requestID: "per_2" })
  t.emit("permission.replied", "ses_api", { requestID: "per_3" })
  t.emit("form.created", "ses_api", { form: { id: "frm_2", sessionID: "ses_api" } })
  t.emit("form.cancelled", "ses_api", { id: "frm_2" })
  t.emit("form.created", "ses_api", { form: { id: "frm_3", sessionID: "ses_api" } })
  await advance(400)
  expect(t.prompts).toHaveLength(2)
  expect(t.prompts[1]!.text).toContain("answer a question")
})

test("retries queued completions without repeating a wait that was answered while offline", async () => {
  using t = setup(1)
  t.updates.delegated("ses_api")
  t.updates.delegated("ses_web")
  t.emit("session.execution.succeeded", "ses_api")
  t.emit("permission.asked", "ses_web", { id: "per_1" })
  await advance(50)
  await advance(300)
  t.emit("permission.replied", "ses_web", { requestID: "per_1" })
  await advance(500)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("Done")
  expect(t.prompts[0].text).not.toContain("waits for the user")
})

const pr: PRStatus = {
  number: 12, title: "API", url: "https://github.com/acme/app/pull/12", state: "open",
  checks: { status: "pending", total: 1, passed: 0, failed: 0, pending: 1, checks: [] },
  review: null, reviewers: [], additions: 1, deletions: 0, files: 1,
}
const failed: PRStatus["checks"] = {
  status: "failure", total: 1, passed: 0, failed: 1, pending: 0, checks: [{ name: "unit", status: "failure" }],
}
const green: PRStatus = {
  ...pr, unresolvedThreads: 0,
  checks: { status: "success", total: 1, passed: 1, failed: 0, pending: 0, checks: [{ name: "unit", status: "success" }] },
}
const clean: NonNullable<PRStatus["merge"]> = {
  mergeable: "mergeable", state: "clean", auto: null, methods: ["merge"], method: "merge", canWrite: true, autoAllowed: false,
}

test("user-added workers finish quietly and do not hold up delegated PR updates", async () => {
  using t = setup()
  t.children[0]!.addedByUser = true
  t.prs.set("api", pr)
  t.prs.set("web", { ...pr, number: 13 })
  t.emit("session.execution.succeeded", "ses_api")
  await advance(100)
  t.prs.set("api", { ...pr, checks: failed })
  t.prs.set("web", { ...green, number: 13 })
  await advance(100)
  await advance(600)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0]!.text).toContain("#13")
  expect(t.prompts[0]!.text).not.toContain("#12")
  expect(t.prompts[0]!.text).not.toContain("ses_api")
})

test("matching branch, worktree and PR numbers stay isolated across two concurrent parents", async () => {
  using t = setup()
  for (const child of [...t.children]) {
    t.children.push({ ...child, sessionId: `other_${child.name}`, parentSessionId: "other_parent", projectId: "other" })
  }
  for (const child of t.children) {
    t.updates.delegated(child.sessionId)
    t.emit("session.execution.succeeded", child.sessionId)
  }
  for (const statuses of [t.prs, t.other]) {
    statuses.set("api", pr)
    statuses.set("web", { ...pr, number: 13 })
  }
  await advance(100)
  expect(t.refreshed.sort()).toEqual(["app:api", "app:web", "other:api", "other:web"])
  t.prs.set("api", { ...pr, checks: failed })
  t.other.set("api", { ...pr, state: "merged" })
  await advance(100)
  await advance(600)
  expect(t.freed).toEqual(["other_api"])
  expect(t.prompts).toHaveLength(2)
  expect(t.prompts.find((p) => p.sessionID === "ses_parent")?.text).toContain("CI failed")
  expect(t.prompts.find((p) => p.sessionID === "other_parent")?.text).toContain("worktree was freed")
})

test("a hidden link keeps user takeover, but removing the checkout ends its supervision", async () => {
  using t = setup()
  t.prs.set("api", pr)
  t.updates.userPrompted("ses_api")
  await advance(100)
  t.hidden.add("ses_api")
  await advance(100)
  t.hidden.clear()
  await advance(100)
  t.prs.set("api", { ...pr, checks: failed })
  await advance(700)
  expect(t.prompts).toEqual([])

  const previous = t.children.shift()!
  await advance(100)
  t.children.push({ ...previous, worktreeId: "new" })
  t.prs.set("new", pr)
  await advance(100)
  t.prs.set("new", { ...pr, checks: failed })
  await advance(700)
  expect(t.prompts[0]?.text).toContain("CI failed: unit")
})

test("a freed worker's merge notice survives a temporarily hidden link with its retry ID", async () => {
  using t = setup(1)
  t.updates.delegated("ses_api")
  t.prs.set("api", { ...pr, state: "merged" })
  await advance(100)
  await advance(300)
  expect(t.freed).toEqual(["ses_api"])
  expect(t.attempts).toHaveLength(1)
  t.hidden.add("ses_api")
  await advance(500)
  expect(t.prompts).toEqual([])
  t.hidden.clear()
  await advance(500)
  expect(t.prompts[0]?.text).toContain("worktree was freed")
  expect(t.attempts[1]).toBe(t.attempts[0])
})

test("a reopened worker batches with its siblings instead of inheriting the freed checkout's retry", async () => {
  using t = setup(1)
  t.prs.set("api", pr)
  t.prs.set("web", { ...pr, number: 13 })
  await advance(100)
  t.prs.set("api", green)
  await advance(600)
  expect(t.attempts).toHaveLength(1)
  t.children[0]!.worktreeId = undefined
  await advance(600)
  t.children[0]!.worktreeId = "reopened"
  t.prs.set("reopened", { ...green, number: 14 })
  t.prs.set("web", { ...green, number: 13 })
  await advance(100)
  expect(t.prompts).toEqual([])
  await advance(600)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("PR #14")
  expect(t.prompts[0].text).toContain("PR #13")
  expect(t.prompts[0].text).not.toContain("PR #12")
})

test("a sibling snapshot cannot replace an alert's retry ID while its worker or PR is missing", async () => {
  using t = setup(1)
  t.updates.delegated("ses_api")
  t.prs.set("api", { ...pr, checks: failed })
  await advance(600)
  t.prs.set("web", { ...pr, number: 13 })
  t.prs.delete("api")
  await advance(500)
  expect(t.attempts).toHaveLength(1)
  t.prs.set("api", { ...pr, checks: failed })
  t.hidden.add("ses_api")
  t.prs.set("web", { ...pr, number: 13, state: "merged" })
  await advance(500)
  expect(t.freed).toEqual(["ses_web"])
  t.children.pop()
  await advance(100)
  t.hidden.clear()
  await advance(100)
  expect(t.prompts[0]?.text).toContain("CI failed: unit")
  expect(t.attempts[1]).toBe(t.attempts[0])
})

test("a missing retry member doesn't hold up an unrelated ready PR", async () => {
  using t = setup(1)
  t.prs.set("api", pr)
  t.prs.set("web", pr)
  await advance(100)
  t.prs.set("api", { ...pr, checks: failed })
  await advance(600)
  t.prs.delete("api")
  t.prs.set("web", { ...green, number: 13 })
  await advance(700)
  expect(t.prompts[0]?.text).toContain("PR #13")
  t.prs.set("api", { ...pr, checks: failed })
  await advance(700)
  expect(t.prompts[1]?.text).toContain("CI failed")
  expect(t.attempts[2]).toBe(t.attempts[0])
})

test("completions that settle before ownership loads are delivered once, preserving failures", async () => {
  using t = setup()
  t.project.loading = true
  for (const id of ["ses_api", "ses_web"]) {
    t.updates.delegated(id)
    t.hidden.add(id)
    t.emit(id === "ses_api" ? "session.execution.succeeded" : "session.execution.failed", id)
  }
  await advance(500)
  expect(t.attempts).toEqual([])
  t.project.loading = false
  t.hidden.clear()
  await advance(100)
  await advance(1_000)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("Done** ses_api")
  expect(t.prompts[0].text).toContain("stopped with an error")
  expect(t.refreshed).toEqual(["app:api"])
})

for (const reason of ["removed", "takeover", "reassigned", "running"]) {
  test(`drops a deferred completion when the worker is ${reason}`, async () => {
    using t = setup()
    const id = "ses_api"
    t.updates.delegated(id)
    t.hidden.add(id)
    t.emit("session.execution.failed", id)
    await advance(100)
    if (reason === "removed") {
      const child = t.children.shift()!
      await advance(100)
      t.children.push(child)
    }
    if (reason === "takeover") t.updates.userPrompted(id)
    if (reason === "reassigned") t.updates.delegated(id)
    if (reason === "running") t.emit("session.execution.started", id)
    t.hidden.clear()
    await advance(100)
    await advance(500)
    expect(t.prompts).toEqual([])
    if (reason === "reassigned" || reason === "running") {
      t.emit("session.execution.succeeded", id)
      await advance(10)
      await advance(300)
      expect(t.prompts).toHaveLength(1)
      expect(t.prompts[0].text).not.toContain("stopped with an error")
    }
  })
}

test("a completion hidden during reload backs off and survives an incomplete inventory", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  t.project.loading = true
  t.hidden.add("ses_api")
  await advance(300)
  t.project.loading = false
  t.hidden.clear()
  await advance(300)
  expect(t.attempts).toEqual([])
  await advance(200)
  expect(t.prompts[0]?.text).toContain("Done")
})

test("retries undelivered readiness once with the same inbox ID and drops recovered failures", async () => {
  using t = setup(2)
  t.updates.delegated("ses_api")
  t.prs.set("api", { ...pr, checks: failed })
  await advance(600)
  t.prs.set("api", green)
  t.emit("session.execution.succeeded", "ses_api")
  await advance(100)
  await advance(500)
  expect(t.prompts).toEqual([])
  await advance(500)
  await advance(1200)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("ready for final review")
  expect(t.attempts).toHaveLength(3)
  expect(t.attempts[2]).toMatch(/^msg_/)
  expect(t.attempts[2]).toBe(t.attempts[1])
})

test("retargeting at identical SHAs rechecks readiness, but ordinary base pushes stay quiet", async () => {
  using t = setup()
  const stacked = { ...green, baseRefName: "api", baseRefOid: "base", headRefOid: "cli", merge: clean }
  t.prs.set("web", stacked)
  await advance(100) // existing green PR on startup
  const retargeted = { ...stacked, baseRefName: "main" }
  t.prs.set("web", { ...retargeted, checks: pr.checks })
  await advance(800)
  expect(t.prompts).toEqual([])
  t.prs.set("web", retargeted)
  await advance(800)
  expect(t.prompts[0]?.text).toContain("merge checks satisfied")
  t.prs.set("web", { ...retargeted, baseRefOid: "next" })
  await advance(800)
  expect(t.prompts).toHaveLength(1)
})

test("a replacement head during retry gets a distinct inbox ID and the current revision", async () => {
  using t = setup(1)
  t.prs.set("api", pr)
  await advance(100)
  t.prs.set("api", { ...green, headRefOid: "old" })
  await advance(600)
  t.prs.set("api", { ...green, headRefOid: "new" })
  await advance(600)
  expect(t.attempts).toHaveLength(2)
  expect(t.attempts[1]).not.toBe(t.attempts[0])
  expect(t.prompts[0].text).toContain("Head: new")
})

test("protected PRs batch review readiness, then report each approval independently", async () => {
  using t = setup()
  for (const name of ["api", "web"]) {
    t.updates.delegated(`ses_${name}`)
    t.prs.set(name, pr)
    t.emit("session.execution.succeeded", `ses_${name}`)
  }
  await advance(100)
  const waiting: PRStatus = { ...green, review: "pending", merge: { ...clean, state: "blocked" } }
  t.prs.set("api", waiting)
  t.prs.set("web", { ...waiting, number: 13 })
  await advance(800)
  expect(t.prompts[0]?.text.match(/approval required/g)).toHaveLength(2)
  expect(t.prompts[0]?.text).not.toContain("merge checks satisfied")
  expect(epicMessages(t.prompts[0].metadata)).toMatchObject([
    { from: "ses_api", body: expect.stringContaining("PR #12") },
    { from: "ses_web", body: expect.stringContaining("PR #13") },
  ])
  t.prs.set("api", { ...green, review: "approved", merge: clean, reviewers: [{ login: "reviewer", state: "commented" }] })
  await advance(800)
  expect(t.prompts[1]?.text).toContain('PR #12 of "api": merge checks satisfied')
  expect(t.prompts[1]?.text).toContain("New review feedback")
  expect(t.prompts[1]?.text).not.toContain("#13")
  t.prs.set("web", { ...green, number: 13, review: "approved", merge: clean })
  await advance(1400)
  expect(t.prompts).toHaveLength(3)
  expect(t.prompts[2]?.text).toContain('PR #13 of "web": merge checks satisfied')
  expect(t.prompts[2]?.text).not.toContain("#12")
})

test("a conflict shares a batch with a ready sibling, and recovery only announces the fixed PR", async () => {
  using t = setup()
  for (const id of ["api", "web"]) {
    t.updates.delegated(`ses_${id}`)
    t.emit("session.execution.succeeded", `ses_${id}`)
    t.prs.set(id, { ...green, number: id === "api" ? 12 : 13, merge: clean })
  }
  await advance(10)
  await advance(200)
  t.prs.set("api", { ...green, merge: { ...clean, mergeable: "conflicting", state: "dirty" } })
  await advance(1_500)
  expect(t.prompts).toMatchObject([
    { sessionID: "ses_parent", text: expect.stringContaining("PR #12: Merge conflicts with the base branch") },
  ])
  expect(epicMessages(t.prompts[0].metadata)).toMatchObject([
    { from: "ses_api", event: true },
    { from: "ses_web", body: expect.stringContaining("merge checks satisfied") },
  ])
  t.prs.set("api", { ...green, headRefOid: "fixed", merge: clean })
  await advance(800)
  expect(t.prompts).toHaveLength(2)
  expect(t.prompts[1].text).toContain('PR #12 of "api": merge checks satisfied')
  expect(t.prompts[1].text).not.toContain("#13")
})

test("batches actionable CI and review changes without waking for routine polls", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  t.prs.set("api", pr)
  await advance(500)
  expect(t.prompts).toEqual([])
  t.prs.set("api", { ...pr, checks: failed })
  await advance(100)
  t.prs.set("api", { ...pr, checks: failed, review: "changes_requested", unresolvedThreads: 2 })
  await advance(600)
  expect(t.prompts).toHaveLength(1)
  const message = t.prompts[0]!.text
  expect(message.match(/PR #12/g)).toHaveLength(1)
  expect(message).toContain("CI failed")
  expect(message).toContain("Changes were requested")
  expect(message).toContain("2 unresolved review threads")
})

test("rechecks idle workers, batches shared failures, and drops recoveries and unchanged reruns", async () => {
  using t = setup()
  for (const id of ["ses_api", "ses_web"]) {
    t.updates.delegated(id)
    t.emit("session.execution.started", id)
  }
  t.prs.set("api", { ...pr, checks: failed })
  t.prs.set("web", { ...pr, number: 13, checks: failed })
  await advance(800)
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10) // Let the native descendant check settle before the first PR poll.
  await advance(190)
  t.emit("session.execution.succeeded", "ses_web")
  await advance(10)
  await advance(340)
  expect(t.prompts).toEqual([])
  await advance(200)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text.match(/CI failed: unit/g)).toHaveLength(2)
  t.prs.set("api", pr)
  t.prs.set("web", { ...pr, number: 13, headRefOid: "next", checks: failed })
  await advance(200)
  t.prs.set("api", { ...pr, checks: failed })
  t.prs.set("web", { ...green, number: 13 })
  await advance(900)
  expect(t.prompts).toHaveLength(2)
  expect(t.prompts[1].text).toContain("PR #13")
  expect(t.prompts[1].text).not.toContain("CI failed")
})

test("delivers a draft without waiting for CI and supervises it once opened", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  t.prs.set("api", { ...pr, state: "draft" })
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(350)
  expect(t.prompts[0].text).toContain("Done")
  t.prs.set("api", { ...pr, state: "draft", checks: failed })
  await advance(700)
  expect(t.prompts).toHaveLength(1)
  t.prs.set("api", { ...pr, checks: failed })
  await advance(700)
  expect(t.prompts[1].text).toContain("CI failed: unit")
})

test("a pending sibling cannot hold back readiness, and resolving its review only announces that sibling", async () => {
  using t = setup()
  t.prs.set("api", pr)
  t.prs.set("web", { ...pr, number: 13 })
  for (const id of ["ses_api", "ses_web"]) {
    t.updates.delegated(id)
    t.emit("session.execution.succeeded", id)
  }
  await advance(10)
  await advance(800)
  t.prs.set("api", { ...green, review: "approved" })
  await advance(700)
  expect(t.prompts[0].text).toContain('PR #12 of "api": ready for final review')
  expect(t.prompts[0].text).not.toContain("#13")
  t.prs.set("web", { ...green, number: 13, unresolvedThreads: 1 })
  await advance(700)
  expect(t.prompts[1].text).toContain("1 unresolved review thread")
  t.prs.set("web", { ...green, number: 13 })
  await advance(1800)
  expect(t.prompts[2].text).toContain('PR #13 of "web": ready for final review')
  expect(t.prompts[2].text).not.toContain("#12")
  t.prs.set("api", pr)
  await advance(700)
  t.prs.set("api", green)
  await advance(700)
  expect(t.prompts).toHaveLength(3)
})

test("a worker waiting on a grandchild isn't idle for PR fixes and doesn't delay a ready sibling", async () => {
  using t = setup()
  t.grandchildren.add("ses_api")
  t.answers.set("ses_api", "Waiting for native results")
  t.prs.set("api", { ...pr, checks: failed })
  t.prs.set("web", { ...green, number: 13, merge: clean })
  for (const id of ["ses_api", "ses_web"]) {
    t.updates.delegated(id)
    t.emit("session.execution.succeeded", id)
  }
  await advance(10)
  await advance(800)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain('PR #13 of "web": merge checks satisfied')
  expect(t.prompts[0].text).not.toContain("PR #12")
  t.prs.set("api", green)
  await advance(800)
  expect(t.prompts).toHaveLength(1)
  t.grandchildren.clear()
  await advance(100)
  await advance(1000)
  expect(t.prompts).toHaveLength(2)
  expect(t.prompts[1].text).toContain('PR #12 of "api": ready for final review')
  expect(t.prompts[1].text).not.toMatch(/Waiting for native results|CI failed|#13/)
})

test("same-head evidence from a resumed native team reaches the coordinator only after the final result", async () => {
  using t = setup()
  t.prs.set("api", { ...green, merge: clean })
  await advance(100)
  t.updates.prompted("ses_parent", "ses_api")
  t.parents.set("ses_native", "ses_api")
  t.active.add("ses_native")
  t.answers.set("ses_api", "Waiting for native results")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(800)
  expect(t.prompts).toEqual([])
  t.active.clear()
  t.emit("session.execution.started", "ses_api")
  t.answers.set("ses_api", "Verified evidence on the same head")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(1000)
  expect(t.prompts).toHaveLength(1)
  expect(epicMessages(t.prompts[0].metadata)).toMatchObject([
    { from: "ses_api", to: "ses_parent", body: "Verified evidence on the same head", event: false },
  ])
})

test("an idle delegated worker defers readiness until its assignment finishes without blocking a sibling", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  t.prs.set("api", pr)
  t.prs.set("web", { ...pr, number: 13 })
  await advance(100)
  t.prs.set("api", green)
  t.prs.set("web", { ...green, number: 13 })
  await advance(800)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("PR #13")
  expect(t.prompts[0].text).not.toContain("PR #12")
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(800)
  expect(t.prompts).toHaveLength(2)
  expect(t.prompts[1].text).toContain('PR #12 of "api": ready for final review')
  expect(t.prompts[1].text).not.toContain("PR #13")
})

test("busy and user-owned workers stay quiet while siblings advance, including a new head", async () => {
  using t = setup()
  t.updates.delegated("ses_web")
  t.emit("session.execution.started", "ses_web")
  t.prs.set("web", { ...green, number: 13 })
  t.prs.set("api", green)
  await advance(700) // baseline after restart
  expect(t.prompts).toEqual([])
  for (const headRefOid of ["first", "second"]) {
    t.prs.set("api", { ...green, headRefOid })
    await advance(800)
    t.updates.userPrompted("ses_web")
    t.emit("session.execution.succeeded", "ses_web")
  }
  await advance(1000)
  expect(t.prompts).toHaveLength(2)
  for (const prompt of t.prompts) {
    expect(prompt.text).toContain("PR #12")
    expect(prompt.text).not.toContain("#13")
  }
})

test("a mixed batch retains readiness alongside a new failure, with no repeat on unchanged snapshots", async () => {
  using t = setup()
  t.prs.set("api", pr)
  t.prs.set("web", { ...pr, number: 13 })
  await advance(100)
  t.prs.set("api", { ...green, merge: clean })
  await advance(300)
  t.prs.set("web", { ...pr, number: 13, checks: failed })
  await advance(700)
  await advance(1500)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text).toContain("merge checks satisfied")
  expect(t.prompts[0].text).toContain("PR #13: CI failed: unit")
})

test("a request for evidence on the same green revision returns the worker's result once", async () => {
  using t = setup()
  t.prs.set("api", { ...green, headRefOid: "fixed", merge: clean })
  for (const turn of [1, 2]) {
    t.updates.prompted("ses_parent", "ses_api")
    t.emit("session.execution.started", "ses_api")
    t.emit("session.execution.succeeded", "ses_api")
    await advance(10)
    await advance(1200)
    expect(t.prompts).toHaveLength(turn)
  }
  expect(t.prompts[0].text).toContain("merge checks satisfied")
  expect(t.prompts[1].text).toContain("Done** ses_api")
  expect(t.prompts[1].text).not.toContain("merge checks satisfied")
})

test("one wake for a worker that resolved its review before finishing and then merged cleanly", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  const resolved = { ...green, headRefOid: "fixed", reviewers: [{ login: "reviewer", state: "commented" as const }] }
  t.prs.set("api", resolved)
  t.emit("session.execution.succeeded", "ses_api")
  await advance(10)
  await advance(1400)
  expect(t.prompts[0].text).toContain("ready for final review")
  t.prs.set("api", { ...resolved, state: "merged" })
  await advance(100)
  await advance(400)
  expect(t.freed).toEqual(["ses_api"])
  expect(t.prompts).toHaveLength(1)
})

test("a failure just before a readiness notice still collects sibling failures", async () => {
  using t = setup()
  for (const name of ["api", "web"]) {
    t.updates.delegated(`ses_${name}`)
    t.emit("session.execution.succeeded", `ses_${name}`)
    t.prs.set(name, { ...green, number: name === "api" ? 12 : 13 })
  }
  await advance(10)
  await advance(500)
  t.prs.set("api", { ...pr, checks: failed })
  await advance(200)
  t.prs.set("web", { ...pr, number: 13, checks: failed })
  await advance(600)
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0].text.match(/CI failed: unit/g)).toHaveLength(2)
})

test("waits for bot review, detects replies at the same count and respects user takeover", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  const pending: PRStatus = {
    ...pr, checks: { ...pr.checks, checks: [{ name: "Kilo Code Review", status: "pending" }] },
    reviewers: [{ login: "kilo-code-bot", state: "commented" }],
    unresolvedThreads: 1, reviewActivity: [{ id: "first", bot: true }],
  }
  t.prs.set("api", pending)
  await advance(1100)
  expect(t.prompts).toEqual([])
  t.prs.set("api", { ...pending, checks: green.checks })
  await advance(700)
  expect(t.prompts).toHaveLength(1)
  t.prs.set("api", { ...pending, reviewActivity: [{ id: "reply", bot: false }] })
  await advance(700)
  expect(t.prompts).toHaveLength(2)
  t.prs.set("api", { ...pending, reviewActivity: [{ id: "second", bot: true }] })
  await advance(2700)
  expect(t.prompts).toHaveLength(3)
  t.prs.set("api", { ...pr, checks: failed })
  await advance(100)
  t.updates.userPrompted("ses_api")
  await advance(900)
  expect(t.prompts).toHaveLength(3)
})

test("a merge supersedes pending CI and reports release of the right worktree", async () => {
  using t = setup()
  t.updates.delegated("ses_api")
  t.prs.set("api", { ...pr, checks: failed })
  await advance(100)
  t.prs.set("api", { ...pr, state: "merged" })
  await advance(100)
  await advance(400)
  expect(t.freed).toEqual(["ses_api"])
  expect(t.prompts).toHaveLength(1)
  expect(t.prompts[0]!.text).toContain("worktree was freed")
  expect(t.prompts[0]!.text).not.toContain("CI failed")
})

test("repairing a link does not reclaim an already merged checkout or wake the coordinator", async () => {
  using t = setup()
  t.children[0]!.recovered = true
  t.prs.set("api", { ...pr, state: "merged" })
  await advance(1200)
  expect(t.freed).toEqual([])
  expect(t.prompts).toEqual([])
})

test("restart cleans up existing merges silently and unlinked workers stop sending updates", async () => {
  using t = setup()
  t.prs.set("api", { ...pr, checks: failed })
  t.prs.set("web", { ...pr, number: 7, state: "merged" })
  await advance(100)
  await advance(400)
  expect(t.freed).toEqual(["ses_web"])
  expect(t.prompts).toEqual([])
  t.prs.set("api", { ...pr, review: "approved" })
  await advance(100)
  t.children.shift()
  t.prs.set("api", { ...pr, state: "merged" })
  await advance(400)
  expect(t.freed).toEqual(["ses_web"])
  expect(t.prompts).toEqual([])
})
