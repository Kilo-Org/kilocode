import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import type { AgentManagerConnection } from "../src/agent-manager/connection"
import { recoverLinks, recoverProject } from "../src/agent-manager/coordination/recovery"
import { ProjectContext } from "../src/agent-manager/project/context"
import { agentMessage } from "../src/agent-manager/prompt-attribution"
import { pruneManaged, sessionLookup } from "../src/agent-manager/prune-subagents"
import { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"

const rootID = "ses_lead"
const board = KiloAgentManagerRpc.SWARM_METADATA_KEY
const scratch = KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "kilo-swarm-"))
  const log = () => {}
  const ctx = new ProjectContext("project", root, true, { log })
  await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
  const state = ctx.stateManager()
  ctx.report = { entries: [], orphans: [], dropped: [], pruned: false, degraded: false }
  const sessions = new Map<string, SessionInfo>()
  const messages = new Map<string, { text: string; metadata: unknown; type: string }>()
  const reads: string[] = []
  const client = {
    session: {
      async get({ sessionID }: { sessionID: string }) {
        reads.push(sessionID)
        const info = sessions.get(sessionID)
        if (!info) throw Object.assign(new Error(), { _tag: "SessionNotFoundError" })
        return info
      },
    },
    message: {
      async list(input: { sessionID: string }) {
        expect(input).toMatchObject({ type: "synthetic", order: "asc", limit: 1 })
        return { data: [messages.get(input.sessionID)] }
      },
    },
  } as unknown as OpenCodeClient
  const tree = (branch: string) => {
    const wt = state.addWorktree({ path: join(root, branch), branch, parentBranch: "main" })
    ctx.report!.entries.push({ ...wt, health: "ok", sessions: 0 })
    return wt
  }
  const lead = tree("coordinator")
  const session = (id: string, directory: string) => {
    const info = { id, projectID: "atlas", location: { directory }, time: {} } as SessionInfo
    sessions.set(id, info)
    return info
  }
  const parent = session(rootID, lead.path)
  const worker = (id: string, from = rootID) => {
    const wt = tree(id)
    state.ownWorktree(wt.id, id)
    const info = session(id, wt.path)
    info.metadata = { [board]: rootID, [scratch]: rootID }
    messages.set(id, {
      type: "synthetic",
      text: `[Agent Manager assignment from ${from}]\n\nTask`,
      ...agentMessage({ from }, from, id, "Task"),
    })
    return { wt, info }
  }
  const reload = async () => {
    await state.flush()
    const copy = new WorktreeStateManager(root, log)
    await copy.load()
    return copy
  }
  return {
    ctx,
    state,
    lead,
    parent,
    client,
    sessions,
    messages,
    worker,
    tree,
    reads,
    reload,
    recover: () => recoverLinks(ctx, client, () => true, new Set()),
    async [Symbol.asyncDispose]() {
      await ctx.dispose()
      await rm(root, { force: true, recursive: true })
    },
  }
}

test("enabling on a hydrated project restores ten unfiled owners and their coordinator once", async () => {
  await using f = await fixture()
  const children = Array.from({ length: 10 }, (_, i) => f.worker(`ses_${i}`))
  let pushes = 0
  const push = () => pushes++
  const host = {
    panel: {},
    updates: undefined as object | undefined,
    removedSessions: new Set<string>(),
    contexts: { isActive: () => true },
    connection: { current: () => f.client, state: () => "connected" } as AgentManagerConnection,
    log: () => {},
  }
  await recoverProject(host, f.ctx, push)
  expect(f.reads).toEqual([])
  host.updates = {}
  await Promise.all([recoverProject(host, f.ctx, push), recoverProject(host, f.ctx, push)])
  expect(pushes).toBe(1)
  expect(f.reads).toHaveLength(11)
  expect(await f.recover()).toBe(false)
  const saved = await f.reload()
  expect(saved.getSessions()).toHaveLength(11)
  expect(saved.getSession(rootID)?.worktreeId).toBe(f.lead.id)
  for (const { wt, info } of children)
    expect(saved.getSession(info.id)).toMatchObject({ worktreeId: wt.id, parentSessionId: rootID })
})

test("a profile with none of the sessions hides tabs without persisting the loss", async () => {
  await using f = await fixture()
  const worker = f.worker("ses_api")
  f.state.addSession(rootID, f.lead.id)
  f.state.addSession(worker.info.id, worker.wt.id, rootID)
  f.state.setTabOrder(worker.wt.id, [worker.info.id])
  f.sessions.clear()
  expect(await pruneManaged(f.state, sessionLookup(f.client), () => {})).toBe(true)
  expect(f.state.getSessions()).toEqual([])
  expect(f.state.getTabOrder()[worker.wt.id]).toEqual([])
  f.state.addSession("ses_unrelated", null)
  const saved = await f.reload()
  expect(saved.getSession(rootID)?.worktreeId).toBe(f.lead.id)
  expect(saved.getSession(worker.info.id)?.parentSessionId).toBe(rootID)
  expect(saved.getTabOrder()[worker.wt.id]).toEqual([worker.info.id])
})

test("background supervision probes each linked session once and retries on reconnect", async () => {
  await using f = await fixture()
  const worker = f.worker("ses_api")
  f.state.addSession(rootID, f.lead.id)
  f.state.addSession(worker.info.id, worker.wt.id, rootID)
  f.state.addSession("ses_other", null)
  f.sessions.clear()
  const host = {
    panel: {},
    updates: {},
    removedSessions: new Set<string>(),
    contexts: { isActive: () => false },
    connection: { current: () => f.client, state: () => "connected" } as AgentManagerConnection,
    log: () => {},
  }
  await recoverProject(host, f.ctx, () => {})
  expect(f.state.getSessions().map((row) => row.id)).toEqual(["ses_other"])
  expect(f.reads.sort()).toEqual([worker.info.id, rootID])
  expect((await f.reload()).getSession(worker.info.id)?.parentSessionId).toBe(rootID)

  f.client = { ...f.client }
  f.sessions.set(rootID, f.parent)
  f.sessions.set(worker.info.id, worker.info)
  await recoverProject(host, f.ctx, () => {})
  expect(f.state.getSession(worker.info.id)?.parentSessionId).toBe(rootID)
  expect(f.state.getSession(rootID)?.worktreeId).toBe(f.lead.id)
})

test("recover direct senders through missing intermediate owners without flattening nested work", async () => {
  await using f = await fixture()
  f.worker("ses_nested", "ses_api")
  const api = f.worker("ses_api")
  const original = f.state.addSession(api.info.id, api.wt.id)
  expect(await f.recover()).toBe(true)
  expect(f.state.getSession("ses_nested")?.parentSessionId).toBe("ses_api")
  expect(f.state.getSession("ses_api")).toMatchObject({ parentSessionId: rootID, createdAt: original.createdAt })
  f.state.closeSession("ses_api", api.wt.id)
  expect(await f.recover()).toBe(false)
  const saved = await f.reload()
  expect(saved.getSession("ses_api")).toBeUndefined()
  expect(saved.addSession("ses_api", api.wt.id).parentSessionId).toBe(rootID)
  await saved.flush()
})

test("reject ambiguous, unrelated, moved, archived, missing and unverified assignments", async () => {
  await using f = await fixture()
  f.worker("ses_scratch").info.metadata = { [scratch]: rootID }
  f.worker("ses_missing")
  f.sessions.delete("ses_missing")
  f.worker("ses_unknown")
  f.messages.delete("ses_unknown")
  f.worker("ses_wrong").info.projectID = "another"
  f.worker("ses_archive").info.time.archived = 1
  f.worker("ses_moved").info.location.directory = f.ctx.root
  f.worker("ses_nested", "ses_unknown")
  f.worker("ses_cycle", "ses_cycle")
  f.worker("ses_duplicated")
  f.state.ownWorktree(f.tree("second").id, "ses_duplicated")
  f.worker("ses_subagent").info.parentID = rootID
  const local = f.worker("ses_local")
  f.state.addSession(local.info.id, null)
  const closed = f.worker("ses_closed")
  f.state.closeSession(closed.info.id, closed.wt.id)
  const released = f.worker("ses_released")
  f.state.addSession(released.info.id, released.wt.id, rootID)
  f.state.freeWorktree(released.wt.id)
  expect(await f.recover()).toBe(false)
  expect(f.state.getSessions().map((row) => row.id)).toEqual(["ses_local"])
  expect(f.state.getFreedChild(released.info.id)).toBeDefined()
})

test("a closed Local coordinator, stale lookup or removed checkout cannot be revived", async () => {
  await using f = await fixture()
  f.parent.location.directory = f.ctx.root
  const child = f.worker("ses_api")
  f.state.closeSession(rootID, null)
  expect(await f.recover()).toBe(false)
  f.state.addSession(rootID, null)
  const pending = f.recover()
  f.state.removeWorktree(child.wt.id)
  expect(await pending).toBe(false)
  expect(f.state.getSession(child.info.id)).toBeUndefined()
})

test("cancel a recovery when disabled during lookup, then repair only the missing Local parent", async () => {
  await using f = await fixture()
  f.parent.location.directory = f.ctx.root
  const child = f.worker("ses_api")
  f.state.addSession(child.info.id, child.wt.id, rootID)
  f.messages.clear()
  let enabled = true
  const pending = recoverLinks(f.ctx, f.client, () => enabled, new Set())
  enabled = false
  expect(await pending).toBe(false)
  expect(f.state.getSession(rootID)).toBeUndefined()
  expect(await f.recover()).toBe(true)
  expect(f.state.getSession(rootID)?.worktreeId).toBeNull()
  expect(f.state.getSessions()).toHaveLength(2)
})
