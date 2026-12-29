/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import type { GlobalEvent, PermissionManagedState, PermissionRequest, QuestionRequest, Session } from "@kilocode/sdk/v2"
import { tmpdir } from "../fixture/fixture"
import { json, mount, wait } from "../cli/cmd/tui/sync-fixture"

const directory = "/tmp/opencode/packages/tui"
const parentID = "ses_parent"
const childID = "ses_child"

const parent: Session = {
  id: parentID,
  slug: "parent",
  title: "parent",
  projectID: "proj_test",
  directory,
  version: "7.5.15",
  time: { created: 1, updated: 1 },
}

const child: Session = {
  id: childID,
  slug: "child",
  title: "child",
  projectID: "proj_test",
  directory,
  version: "7.5.15",
  parentID,
  time: { created: 2, updated: 2 },
}

function permission(id: string, sessionID = childID): PermissionRequest {
  return {
    id,
    sessionID,
    permission: "edit",
    patterns: ["src/**"],
    metadata: {},
    always: [],
  }
}

function protectedPermission(id: string, sessionID = childID): PermissionRequest {
  return {
    id,
    sessionID,
    permission: "bash",
    patterns: ["git push *"],
    metadata: { skillShell: true, skill: "deploy", commands: ["git push origin main"] },
    always: [],
  }
}

type Approval = NonNullable<PermissionRequest["approval"]>

const policyApproval: Approval = {
  provenance: "organization_policy",
  capabilities: { always: false, automatic: false },
  revalidation: { revision: 7 },
}

const manualApproval: Approval = {
  provenance: "organization_manual",
  capabilities: { always: true, automatic: false },
  revalidation: { revision: 7 },
}

const localApproval: Approval = {
  provenance: "local",
  capabilities: { always: true, automatic: true },
  revalidation: { revision: 7 },
}

function approved(id: string, approval: Approval, sessionID = childID): PermissionRequest {
  return { ...permission(id, sessionID), approval }
}

function question(id: string, sessionID = childID): QuestionRequest {
  return {
    id,
    sessionID,
    questions: [{ question: "Proceed?", header: "Proceed", options: [{ label: "Yes", description: "" }] }],
  }
}

function wrap(payload: GlobalEvent["payload"]): GlobalEvent {
  return { directory, project: "proj_test", payload }
}

function serveSessions(
  sessions: Session[],
  asks: () => { permission?: PermissionRequest[]; question?: QuestionRequest[] },
) {
  return (url: URL) => {
    if (url.pathname === "/session") return json(sessions)
    for (const session of sessions) {
      if (url.pathname === `/session/${session.id}`) return json(session)
      if (url.pathname === `/session/${session.id}/message`) return json([])
      if (url.pathname === `/session/${session.id}/todo` || url.pathname === `/session/${session.id}/diff`)
        return json([])
    }
    if (url.pathname === "/permission") return json(asks().permission ?? [])
    if (url.pathname === "/question") return json(asks().question ?? [])
    return undefined
  }
}

test("evicting a parent session keeps pending child permission and question asks", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const { app, emit, sync } = await mount(
    serveSessions([parent, child], () => ({})),
    tmp.path,
  )

  try {
    emit(wrap({ id: "evt_ask", type: "permission.asked", properties: permission("per_1") }))
    emit(wrap({ id: "evt_question", type: "question.asked", properties: question("que_1") }))
    await wait(() => (sync.data.permission[childID] ?? []).length === 1)
    await wait(() => (sync.data.question[childID] ?? []).length === 1)

    sync.session.evict(parentID)

    expect(sync.data.permission[childID]).toHaveLength(1)
    expect(sync.data.question[childID]).toHaveLength(1)

    sync.session.evict(childID)

    expect(sync.data.permission[childID]).toHaveLength(1)
    expect(sync.data.question[childID]).toHaveLength(1)

    emit(
      wrap({
        id: "evt_replied",
        type: "permission.replied",
        properties: { sessionID: childID, requestID: "per_1", reply: "once" },
      }),
    )
    emit(
      wrap({
        id: "evt_qreplied",
        type: "question.replied",
        properties: { sessionID: childID, requestID: "que_1", answers: [] },
      }),
    )
    await wait(() => (sync.data.permission[childID] ?? []).length === 0)
    await wait(() => (sync.data.question[childID] ?? []).length === 0)
  } finally {
    app.renderer.destroy()
  }
})

test("session sync refetches pending permission and question asks and drops stale ones", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  let pending = { permission: [approved("per_1", manualApproval)], question: [question("que_1")] }
  const { app, sync } = await mount(
    serveSessions([parent, child], () => pending),
    tmp.path,
  )

  try {
    // Eviction no longer wipes the asks; simulate losing them anyway (e.g. the
    // ask arrived while the SSE stream was briefly down) and resync.
    sync.set("permission", { [childID]: [] })
    sync.set("question", { [childID]: [] })
    await sync.session.sync(childID)

    expect(sync.data.permission[childID]).toHaveLength(1)
    expect(sync.data.permission[childID]?.[0]?.approval).toEqual(manualApproval)
    expect(sync.data.question[childID]).toHaveLength(1)

    // A later sync with no pending asks drops the stale entries.
    pending = { permission: [], question: [] }
    await sync.session.sync(parentID)

    expect(sync.data.permission[childID]).toBeUndefined()
    expect(sync.data.question[childID]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("an ask arriving while the pending refetch is in flight survives it", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const held = Promise.withResolvers<PermissionRequest[]>()
  let seen = 0
  const { app, emit, sync } = await mount((url) => {
    if (url.pathname === "/permission") {
      seen += 1
      // bootstrap consumes the first list call; the session sync holds the second
      return seen === 1 ? json([]) : held.promise.then((data) => json(data))
    }
    return serveSessions([parent, child], () => ({}))(url)
  }, tmp.path)

  try {
    // The store starts empty (e.g. the ask raced the SSE stream).
    sync.set("permission", { [childID]: [] })
    const hydrate = sync.session.sync(childID)
    await wait(() => seen === 2)
    // The server list resolves with no pending asks, but the live ask event
    // lands while the refetch is still settling.
    held.resolve([])
    emit(wrap({ id: "evt_ask", type: "permission.asked", properties: permission("per_1") }))
    await hydrate

    expect(sync.data.permission[childID]).toHaveLength(1)
  } finally {
    app.renderer.destroy()
  }
})

test("an ask answered while the pending refetch is in flight is not resurrected", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const held = Promise.withResolvers<PermissionRequest[]>()
  let seen = 0
  const { app, emit, sync } = await mount((url) => {
    if (url.pathname === "/permission") {
      seen += 1
      // bootstrap consumes the first list call; the session sync holds the second
      return seen === 1 ? json([]) : held.promise.then((data) => json(data))
    }
    return serveSessions([parent, child], () => ({}))(url)
  }, tmp.path)

  try {
    // The store holds a pending ask; the refetch starts while it is still live.
    sync.set("permission", { [childID]: [permission("per_1")] })
    const hydrate = sync.session.sync(childID)
    await wait(() => seen === 2)
    // The ask is answered while the (stale) server list is still in flight.
    emit(
      wrap({
        id: "evt_replied",
        type: "permission.replied",
        properties: { sessionID: childID, requestID: "per_1", reply: "once" },
      }),
    )
    held.resolve([permission("per_1")])
    await hydrate

    // The stale list must not resurrect the answered ask.
    expect(sync.data.permission[childID]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("a failed pending list fetch keeps existing asks", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  let seen = 0
  const { app, sync } = await mount((url) => {
    if (url.pathname === "/permission") {
      seen += 1
      // bootstrap consumes the first list call; the session sync gets a 500
      return seen === 1 ? json([]) : json({ message: "boom" }, { status: 500 })
    }
    return serveSessions([parent, child], () => ({}))(url)
  }, tmp.path)

  try {
    // A live ask is in the store; the refetch then fails.
    sync.set("permission", { [childID]: [permission("per_1")] })
    const hydrate = sync.session.sync(childID)
    await wait(() => seen === 2)
    await hydrate

    // The failed fetch must not merge an empty list over the live ask.
    expect(sync.data.permission[childID]).toHaveLength(1)
  } finally {
    app.renderer.destroy()
  }
})

test("an ask created and answered during the refetch is not resurrected", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const held = Promise.withResolvers<PermissionRequest[]>()
  let seen = 0
  const { app, emit, sync } = await mount((url) => {
    if (url.pathname === "/permission") {
      seen += 1
      // bootstrap consumes the first list call; the session sync holds the second
      return seen === 1 ? json([]) : held.promise.then((data) => json(data))
    }
    return serveSessions([parent, child], () => ({}))(url)
  }, tmp.path)

  try {
    // The store is empty when the refetch snapshots, so the new ask's ID is
    // absent from the pre-fetch list.
    const hydrate = sync.session.sync(childID)
    await wait(() => seen === 2)
    // The ask is created and answered while the stale list (which still
    // contains it) is in flight. Wait for each event to land in the store so
    // the merge below runs after the reply was processed.
    emit(wrap({ id: "evt_ask", type: "permission.asked", properties: permission("per_1") }))
    await wait(() => (sync.data.permission[childID] ?? []).length === 1)
    emit(
      wrap({
        id: "evt_replied",
        type: "permission.replied",
        properties: { sessionID: childID, requestID: "per_1", reply: "once" },
      }),
    )
    await wait(() => (sync.data.permission[childID] ?? []).length === 0)
    held.resolve([permission("per_1")])
    await hydrate

    // The stale list must not resurrect the answered ask.
    expect(sync.data.permission[childID]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("auto mode settles recovered asks but keeps protected ones visible", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const replies: string[] = []
  const { app, sync } = await mount(
    (url) => {
      const match = url.pathname.match(/^\/permission\/([^/]+)\/reply$/)
      if (match) {
        replies.push(match.at(1) ?? "")
        return json(true)
      }
      if (url.pathname === "/permission") {
        return json([
          permission("per_normal"),
          protectedPermission("per_protected"),
          { ...permission("per_managed"), managed: { revision: 7 } },
        ])
      }
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    await wait(() => replies.includes("per_normal"))

    // The normal ask was settled: replied once and cleared from the store.
    expect(sync.data.permission[childID]?.some((item) => item.id === "per_normal")).toBe(false)

    // Protected asks require a human decision, so they stay visible.
    expect(sync.data.permission[childID]?.some((item) => item.id === "per_protected")).toBe(true)
    expect(sync.data.permission[childID]?.some((item) => item.id === "per_managed")).toBe(true)
    expect(replies).toEqual(["per_normal"])
  } finally {
    app.renderer.destroy()
  }
})

test("auto mode stores a protected ask delivered by SSE instead of replying", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const replies: string[] = []
  const { app, emit, sync } = await mount(
    (url) => {
      const match = url.pathname.match(/^\/permission\/([^/]+)\/reply$/)
      if (match) {
        replies.push(match.at(1) ?? "")
        return json(true)
      }
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    emit(wrap({ id: "evt_ask", type: "permission.asked", properties: protectedPermission("per_protected") }))
    emit(
      wrap({
        id: "evt_managed",
        type: "permission.asked",
        properties: { ...permission("per_managed"), managed: { revision: 7 } },
      }),
    )
    emit(
      wrap({
        id: "evt_policy",
        type: "permission.asked",
        properties: approved("per_policy", policyApproval),
      }),
    )
    emit(
      wrap({
        id: "evt_manual",
        type: "permission.asked",
        properties: { ...approved("per_manual", manualApproval), managed: { revision: 7 } },
      }),
    )
    await wait(() => (sync.data.permission[childID] ?? []).length === 4)

    // All requests require a human decision.
    expect(replies).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("auto mode uses approval provenance for recovered asks and leaves automatic replies non-interactive", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const replies: Array<{ id: string; body: Record<string, unknown> }> = []
  const { app, sync } = await mount(
    async (url, request) => {
      const match = url.pathname.match(/^\/permission\/([^/]+)\/reply$/)
      if (match) {
        const text = await request.clone().text()
        replies.push({ id: match.at(1) ?? "", body: text ? JSON.parse(text) : {} })
        return json(true)
      }
      if (url.pathname === "/permission") {
        return json([
          permission("per_local"),
          approved("per_local_revalidation", localApproval),
          approved("per_policy", policyApproval),
          { ...approved("per_manual", manualApproval), managed: { revision: 7 } },
          { ...permission("per_managed"), managed: { revision: 7 } },
        ])
      }
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    await wait(() => replies.length === 2)

    expect(replies.map((item) => item.id).sort()).toEqual(["per_local", "per_local_revalidation"])
    for (const item of replies) {
      expect(item.body).toEqual({ reply: "once" })
      expect("interactive" in item.body).toBe(false)
    }

    const stored = sync.data.permission[childID] ?? []
    expect(stored.map((item) => item.id).sort()).toEqual(["per_managed", "per_manual", "per_policy"])
    expect(stored.find((item) => item.id === "per_policy")?.approval).toEqual(policyApproval)
    expect(stored.find((item) => item.id === "per_manual")?.approval).toEqual(manualApproval)
  } finally {
    app.renderer.destroy()
  }
})

test("reload recovery keeps manual approval asks visible without replying or changing preferences", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, JSON.stringify({ animations_enabled: false }))
  let lists = 0
  const replies: string[] = []
  const pending = { ...approved("per_manual", manualApproval), managed: { revision: 7 } }
  const { app, emit, kv, sync } = await mount(
    (url) => {
      const match = url.pathname.match(/^\/permission\/([^/]+)\/reply$/)
      if (match) {
        replies.push(match.at(1) ?? "")
        return json(true)
      }
      if (url.pathname === "/permission") {
        lists += 1
        return json([pending])
      }
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    await wait(() => (sync.data.permission[childID] ?? []).length === 1)
    expect(replies).toEqual([])
    expect(kv.get("animations_enabled", true)).toBe(false)

    emit(
      wrap({
        id: "evt_dispose",
        type: "server.instance.disposed",
        properties: { directory },
      }),
    )
    await wait(() => lists >= 2)
    await wait(() => sync.status === "complete")

    const stored = sync.data.permission[childID] ?? []
    expect(stored).toHaveLength(1)
    expect(stored[0]?.approval).toEqual(manualApproval)
    expect(replies).toEqual([])
    expect(kv.get("animations_enabled", true)).toBe(false)
  } finally {
    app.renderer.destroy()
  }
})

test("a republished live ask updates its approval provenance without auto replies", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const replies: string[] = []
  const { app, emit, sync } = await mount(
    (url) => {
      const match = url.pathname.match(/^\/permission\/([^/]+)\/reply$/)
      if (match) {
        replies.push(match.at(1) ?? "")
        return json(true)
      }
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    const id = "per_republished"
    emit(
      wrap({
        id: "evt_ask",
        type: "permission.asked",
        properties: approved(id, manualApproval),
      }),
    )
    await wait(() => (sync.data.permission[childID] ?? []).length === 1)

    emit(
      wrap({
        id: "evt_update",
        type: "permission.asked",
        properties: { ...approved(id, policyApproval), managed: { revision: 7 } },
      }),
    )
    await wait(() => sync.data.permission[childID]?.[0]?.approval?.provenance === "organization_policy")

    expect(sync.data.permission[childID]).toHaveLength(1)
    expect(sync.data.permission[childID]?.[0]?.approval).toEqual(policyApproval)
    expect(replies).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("auto mode does not resurrect a protected ask answered during refetch", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const held = Promise.withResolvers<PermissionRequest[]>()
  let seen = 0
  const replies: string[] = []
  const { app, emit, sync } = await mount(
    (url) => {
      const match = url.pathname.match(/^\/permission\/([^/]+)\/reply$/)
      if (match) {
        replies.push(match.at(1) ?? "")
        return json(true)
      }
      if (url.pathname === "/permission") {
        seen += 1
        return seen === 1 ? json([]) : held.promise.then((data) => json(data))
      }
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    sync.set("permission", { [childID]: [protectedPermission("per_protected")] })
    const hydrate = sync.session.sync(childID)
    await wait(() => seen === 2)
    emit(
      wrap({
        id: "evt_replied",
        type: "permission.replied",
        properties: { sessionID: childID, requestID: "per_protected", reply: "once" },
      }),
    )
    await wait(() => (sync.data.permission[childID] ?? []).length === 0)
    held.resolve([protectedPermission("per_protected")])
    await hydrate

    expect(sync.data.permission[childID]).toBeUndefined()
    expect(replies).not.toContain("per_protected")
  } finally {
    app.renderer.destroy()
  }
})

test("auto mode retries a failed reply on the next recovery", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const replies: string[] = []
  const { app, sync } = await mount(
    (url) => {
      const match = url.pathname.match(/^\/permission\/([^/]+)\/reply$/)
      if (match) {
        replies.push(match.at(1) ?? "")
        return replies.length === 1 ? json({ message: "boom" }, { status: 500 }) : json(true)
      }
      if (url.pathname === "/permission") return json([permission("per_1")])
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    // bootstrap's recovery fires the first reply, which fails.
    await wait(() => replies.length === 1)

    // The ask is still pending server-side, so the next recovery must retry
    // the reply instead of treating the failed one as settled.
    await sync.session.sync(childID)
    await wait(() => replies.length === 2)

    expect(replies).toEqual(["per_1", "per_1"])
  } finally {
    app.renderer.destroy()
  }
})

test("auto mode drops a protected ask answered while the SSE stream was down", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const { app, sync } = await mount(
    (url) => {
      if (url.pathname === "/permission") return json([])
      return serveSessions([parent, child], () => ({}))(url)
    },
    tmp.path,
    { auto: true },
  )

  try {
    // The protected ask is in the store, but it was answered elsewhere while
    // the SSE stream was down: the replied event was missed (so the ask was
    // never removed or terminal-marked) and the server no longer holds it.
    sync.set("permission", { [childID]: [protectedPermission("per_protected")] })
    await sync.session.sync(childID)

    // The recovery must drop it instead of resurrecting an unanswerable prompt.
    expect(sync.data.permission[childID]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("syncs the permission policy and clears resolved policy errors on refresh", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const bag: { policy: PermissionManagedState } = {
    policy: { status: "unavailable", organization: "org", reason: "update-required" },
  }
  const { app, sync } = await mount((url) => {
    if (url.pathname === "/permission/policy") return json(bag.policy)
    return serveSessions([parent, child], () => ({}))(url)
  }, tmp.path)

  try {
    expect(sync.data.permission_policy).toEqual(bag.policy)
    sync.policy.setError(childID, {
      reason: "policy_update_required",
      stateReason: "update-required",
      message: "Update Kilo to use this organization's permission policy.",
    })
    expect(sync.policy.error(childID)?.message).toContain("Update Kilo to use this organization's permission policy.")

    bag.policy = { status: "active", organization: "org", revision: 2, unrestricted: true }
    await sync.bootstrap()

    expect(sync.policy.error(childID)).toBeUndefined()
    expect(sync.data.permission_policy).toEqual(bag.policy)
  } finally {
    app.renderer.destroy()
  }
})
