import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { OpenCode } from "@opencode/client"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { simpleGit } from "simple-git"
import { withDeleting } from "../src/agent-manager/coordination/cascade"
import { ownedLink } from "../src/agent-manager/coordination/links"
import { tabSwarm } from "../src/shared/worktree-ownership"
import { eligibleParent } from "../webview-ui/agent-manager/worker-parents"
import { createChildren, type ChildSource } from "../src/agent-manager/coordination/release"
import { GitOps } from "../src/agent-manager/GitOps"
import { ProjectContext } from "../src/agent-manager/project/context"
import type { ProjectContexts } from "../src/agent-manager/project/contexts"
import { pushProjectSessions } from "../src/agent-manager/project/init"
import { ProjectScope } from "../src/agent-manager/project/scope"
import {
  addSessionToLifecycleWorktree,
  closeLifecycleSession,
  promoteLifecycleSession,
  createLifecycleWorktree,
  deleteLifecycleWorktree,
  removeStaleLifecycleWorktree,
  type LifecycleHost,
} from "../src/agent-manager/provider-lifecycle"
import { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"
import { WorktreeManager } from "../src/agent-manager/WorktreeManager"
import { createMultiVersion } from "../src/agent-manager/provider-multi-version"
import type { AgentManagerOutMessage } from "../src/agent-manager/types"
import { fileSessionLocally } from "../src/agent-manager/route-session"
import { fileMovedSession } from "../src/agent-manager/session-move"
import { restoreWorktrees } from "../src/agent-manager/state-recovery"
import { launchWorktree, setWorktreeLaunch } from "../src/agent-manager/worktree-launch"
import type { WorktreeLaunch } from "../src/shared/worktree-launch"
import { command, start, stop } from "../src/server"

describe("Agent Manager worktree lifecycle", () => {
  let root: string
  let worktree: string
  let state: WorktreeStateManager
  let ctx: ProjectContext
  let calls: string[]
  let client: {
    session: {
      create: ReturnType<typeof mock>
      active: ReturnType<typeof mock>
      inbox: { list: ReturnType<typeof mock> }
      interrupt: ReturnType<typeof mock>
      get: ReturnType<typeof mock>
      list: ReturnType<typeof mock>
      move: ReturnType<typeof mock>
      synthetic: ReturnType<typeof mock>
      remove: ReturnType<typeof mock>
    }
    permission: { request: { list: ReturnType<typeof mock> } }
    form: { list: ReturnType<typeof mock> }
    rpc: () => { removeSnapshot: ReturnType<typeof mock> }
  }
  let host: LifecycleHost

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "am-delete-lifecycle-"))
    worktree = path.join(root, "worktree")
    fs.mkdirSync(path.join(root, ".kilo"), { recursive: true })
    fs.mkdirSync(worktree)
    calls = []
    state = new WorktreeStateManager(root, () => undefined)
    ctx = new ProjectContext("project", root, true, {
      log: () => undefined,
      state: () => state,
      worktrees: () =>
        ({
          reconcilePool: async () => {},
          warmPool: async () => {},
          detachWorktree: mock(async () => {
            calls.push("disk")
            return { done: Promise.resolve() }
          }),
        }) as never,
    })
    ctx.stateManager().addWorktree({ branch: "feature", path: worktree, parentBranch: "main" })
    client = {
      session: {
        create: mock(async () => ({ id: Session.ID.create() })),
        active: mock(async () => ({})),
        inbox: { list: mock(async () => []) },
        synthetic: mock(async () => ({})),
        interrupt: mock(async () => undefined),
        get: mock(async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          location: { directory: worktree },
        })),
        list: mock(async () => ({ data: [], location: { directory: worktree } })),
        move: mock(async ({ sessionID }: { sessionID: string }) => {
          calls.push(`move:${sessionID}`)
        }),
        remove: mock(async () => true),
      },
      permission: { request: { list: mock(async () => ({ data: [] })) } },
      form: { list: mock(async () => ({ data: [] })) },
      rpc: () => ({ removeSnapshot: mock(async () => ({ removed: true })) }),
    }
    host = {
      createOnDisk: async () => null,
      hasScript: () => true,
      runSetup: async () => undefined,
      createSession: async () => null,
      notifyReady: () => undefined,
      abort: async (ids) => {
        calls.push(`abort:${ids.join(",")}`)
      },
      push: () => calls.push("push"),
      register: () => undefined,
      skipStats: (_, projectId) => calls.push(projectId === ctx.id ? "stats:skip" : "wrong project"),
      unskipStats: (_, projectId) => calls.push(projectId === ctx.id ? "stats:unskip" : "wrong project"),
      removePR: () => calls.push("pr"),
      checkChild: async () => undefined,
      removeRun: async () => {
        calls.push("run:remove")
      },
      clearRun: async () => {
        calls.push("run:clear")
        return true
      },
      forgetName: () => calls.push("name"),
      stopDiffs: () => calls.push("diff"),
      autoName: () => ({ enabled: false }),
      client: () => Promise.resolve(client as never),
      acquirePtyCleanup: async () => {
        calls.push("pty")
        return () => calls.push("pty:release")
      },
      post: (message) => calls.push(`post:${message.type}`),
      notify: (message) => calls.push(`notify:${message}`),
      log: () => undefined,
    }
  })

  afterEach(async () => {
    await state.flush()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })

  const deleteWorktree = async () => deleteLifecycleWorktree(ctx, host, { worktreeId: state.getWorktrees()[0]!.id, scope: "family" })
  const checkout = () => {
    const worktree = state.getWorktrees()[0]!
    return {
      worktree,
      result: { branch: worktree.branch, path: worktree.path, parentBranch: worktree.parentBranch, startPointSource: "local-branch" as const },
    }
  }

  it("starts a user worker in the selected tab's Swarm without focusing it or prompting either parent", async () => {
    const parent = checkout().worktree
    state.addSession("first", parent.id)
    state.addSession("second", parent.id)
    const messages: AgentManagerOutMessage[] = []
    host.post = (message) => messages.push(message)
    host.createOnDisk = async () => {
      const result = { ...checkout().result, branch: "worker", path: path.join(root, "worker") }
      return { result, worktree: state.addWorktree(result) }
    }
    const metadata: unknown[] = []
    host.createSession = async (_dir, _branch, _id, _timing, _model, _request, _group, boot) => {
      metadata.push(await boot?.metadata())
      return { id: "worker" } as never
    }
    host.notifyReady = (id, _result, _wt, background) => calls.push(`${id}:${background}`)
    await createMultiVersion(ctx, { ...host, promptName: () => {}, error: (msg) => calls.push(msg) }, {
      type: "agentManager.createMultiVersion", projectId: ctx.id, parentSessionId: "second", versions: 1, text: "Audit",
    }, true)
    expect(metadata).toEqual([{
      [KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]: "second",
      [KiloAgentManagerRpc.SWARM_METADATA_KEY]: "second",
    }])
    expect(messages[0]).toMatchObject({ pending: [{ parentSessionId: "second" }] })
    expect(calls).toEqual(["worker:true"])
    expect(state.getSession("worker")?.parentSessionId).toBe("second")
    expect(state.getWorktree(state.getSession("worker")!.worktreeId!)).toMatchObject({
      ownerSessionId: "worker", addedByUser: true,
    })
    expect(messages.filter((m) => m.type === "agentManager.sendInitialMessage")).toMatchObject([
      { sessionId: "worker", text: "Audit" },
    ])
  })

  it("rejects disabled or stale worker launches before reserving a checkout", async () => {
    state.addSession("parent", null)
    const launch = { ...host, promptName: () => {}, error: () => calls.push("error") }
    const msg = {
      type: "agentManager.createMultiVersion" as const, projectId: ctx.id, parentSessionId: "parent", versions: 1, text: "Audit",
    }
    await createMultiVersion(ctx, launch, msg)
    await createMultiVersion(ctx, launch, { ...msg, parentSessionId: "gone" }, true)
    await createMultiVersion(ctx, launch, { ...msg, versions: 2 }, true)
    expect(calls).toEqual(["error", "error", "error"])
  })

  it("reserves all checkouts before touching Git and completes only after surviving versions settle", async () => {
    const requestId = "am:wave"
    const messages: AgentManagerOutMessage[] = []
    const checkouts: string[] = []
    const sessions: Array<[string, string | undefined, string | undefined]> = []
    const ready: Array<[string, boolean | undefined, string | undefined]> = []
    const firstReady = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    host.post = (message) => messages.push(message)
    host.createOnDisk = async (opts) => {
      expect(messages[0]).toMatchObject({ status: "creating", total: 4, completed: 0, requestId })
      expect(opts?.requestId).toBe(requestId)
      checkouts.push(opts!.checkoutId!)
      const branch = opts!.branchName!
      if (branch === "run") throw new Error("checkout failed")
      const result = { branch, path: path.join(root, branch), parentBranch: "main", startPointSource: "local-branch" as const }
      return { result, worktree: state.addWorktree({ ...result, groupId: opts!.groupId }) }
    }
    host.createSession = async (_dir, branch, _id, _timing, _model, request, group) => {
      sessions.push([branch, request, group])
      if (branch === "run_v2") throw new Error("session failed")
      if (branch === "run_v3") await release.promise
      return { id: branch } as never
    }
    host.notifyReady = (id, _result, _wt, background, request) => {
      ready.push([id, background, request])
      firstReady.resolve()
    }
    const run = createMultiVersion(ctx, { ...host, promptName: () => {}, error: () => {} },
      { type: "agentManager.createMultiVersion", branchName: "run", requestId, versions: 4 })
    try {
      await firstReady.promise
      expect(messages.some((msg) => msg.type === "agentManager.multiVersionProgress" && msg.status === "done")).toBe(false)
    } finally {
      release.resolve()
      await run
    }
    const start = messages[0]!
    if (start.type !== "agentManager.multiVersionProgress") throw new Error("missing reservations")
    expect(new Set(checkouts).size).toBe(4)
    expect(start.pending?.map((row) => row.checkoutId)).toEqual(checkouts)
    expect(start.groupId).toBeDefined()
    expect(sessions).toEqual(["run_v2", "run_v3", "run_v4"].map((branch) => [branch, requestId, start.groupId]))
    expect(ready).toEqual([["run_v4", false, requestId], ["run_v3", true, requestId]])
    const errors = messages.filter((msg) => msg.type === "agentManager.worktreeSetup" && msg.status === "error")
    expect(errors).toMatchObject(checkouts.slice(0, 2).map((checkoutId) => ({ checkoutId, requestId, groupId: start.groupId })))
    expect(messages.at(-1)).toMatchObject({ status: "done", completed: 2, total: 4, requestId, groupId: start.groupId })
  })

  it("does not create the session until the setup script finishes", async () => {
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const wt = state.getWorktrees().at(0)!
    host.createOnDisk = async () => ({ worktree: wt, result: { path: worktree, branch: wt.branch } }) as never
    host.runSetup = async () => {
      calls.push("setup:start")
      entered.resolve()
      await gate.promise
      calls.push("setup:end")
    }
    host.createSession = async () => {
      calls.push("session")
      return { id: "created" } as never
    }
    const pending = createLifecycleWorktree(ctx, host, {})
    await entered.promise
    expect(calls).toEqual(["setup:start"])
    gate.resolve()
    const result = await pending
    expect(calls).toEqual(["setup:start", "setup:end", "session"])
    expect(result?.session.id).toBe("created")
  })

  it("sets up the checkout before opening one main shell and uses the saved toggle for Quick Create", async () => {
    const wt = state.getWorktrees()[0]!
    const gate = Promise.withResolvers<string | undefined>()
    const opening = Promise.withResolvers<void>()
    let launch: WorktreeLaunch = "agent"
    const posted: unknown[] = []
    const storage = {
      getWorktreeLaunch: () => launch,
      saveWorktreeLaunch: mock(async (value: WorktreeLaunch) => {
        launch = value
      }),
    }
    await setWorktreeLaunch({ host: storage, post: (msg) => posted.push(msg), log: host.log }, "terminal", 1)
    expect(storage.getWorktreeLaunch()).toBe("terminal")
    expect(posted).toEqual([{ type: "agentManager.worktreeLaunch", launch: "terminal", seq: 1 }])

    host.createOnDisk = async (options) => {
      expect(options).toMatchObject({ branchName: "feature", baseBranch: "main", label: "Feature" })
      return checkout()
    }
    host.runSetup = async (dir, branch, id) => {
      expect([dir, branch, id]).toEqual([wt.path, wt.branch, wt.id])
      calls.push("setup")
    }
    host.createSession = async () => {
      throw new Error("Terminal launch must not create chat")
    }
    const create = mock(async (id, placement, worktreeId) => {
      expect([placement, worktreeId]).toEqual(["tab", wt.id])
      expect(id).toStartWith("terminal:")
      calls.push("shell")
      opening.resolve()
      return gate.promise
    })
    const pending = launchWorktree(
      ctx,
      host,
      storage,
      { create },
      { launch: "terminal", name: "Feature", baseBranch: "main" },
    )
    await opening.promise
    expect(calls).toEqual(["setup", "shell"])
    gate.resolve("terminal:one")
    await pending
    expect(calls.at(-1)).toBe("post:agentManager.worktreeSetup")
    expect(create).toHaveBeenCalledTimes(1)
    expect(state.getSessions()).toEqual([])

    // Quick Create (no explicit launch) reads the current saved toggle.
    host.createOnDisk = async () => checkout()
    await launchWorktree(ctx, host, storage, { create }, {})
    expect(create).toHaveBeenCalledTimes(2)

    // Toggling back to Agent session persists immediately and switches Quick Create back to chat.
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    await setWorktreeLaunch({ host: storage, post: (msg) => posted.push(msg), log: host.log }, "agent", 2)
    expect(storage.getWorktreeLaunch()).toBe("agent")
    expect(posted.at(-1)).toEqual({ type: "agentManager.worktreeLaunch", launch: "agent", seq: 2 })
    host.createSession = async () => ({ id: "ses_quick" }) as never
    await launchWorktree(ctx, host, storage, { create }, {})
    expect(create).toHaveBeenCalledTimes(2)
    expect(state.getSessions().map((session) => session.id)).toEqual(["ses_quick"])
  })

  it("does not overwrite a newer toggle when an in-flight terminal launch finishes", async () => {
    host.createOnDisk = async () => checkout()
    const opening = Promise.withResolvers<void>()
    const terminal = Promise.withResolvers<string>()
    let launch: WorktreeLaunch = "terminal"
    const storage = {
      getWorktreeLaunch: () => launch,
      saveWorktreeLaunch: mock(async (value: WorktreeLaunch) => {
        launch = value
      }),
    }
    const pending = launchWorktree(
      ctx,
      host,
      storage,
      {
        create: () => {
          opening.resolve()
          return terminal.promise
        },
      },
      { launch: "terminal" },
    )
    await opening.promise
    await setWorktreeLaunch({ host: storage, post: () => {}, log: host.log }, "agent", 1)
    terminal.resolve("terminal:late")
    await pending
    expect(storage.getWorktreeLaunch()).toBe("agent")
    expect(storage.saveWorktreeLaunch).toHaveBeenCalledTimes(1)
  })

  it("leaves the saved mode alone on Git, setup, and shell failure", async () => {
    const saveWorktreeLaunch = mock(async () => {})
    const create = mock(async () => undefined)
    const storage = { saveWorktreeLaunch }
    await launchWorktree(ctx, host, storage, { create }, { launch: "terminal" })
    expect(create).not.toHaveBeenCalled()

    host.createOnDisk = async () => checkout()
    host.runSetup = async () => {
      throw new Error("setup failed")
    }
    await launchWorktree(ctx, host, storage, { create }, { launch: "terminal" })
    expect(create).not.toHaveBeenCalled()

    host.runSetup = async () => undefined
    await launchWorktree(ctx, host, storage, { create }, { launch: "terminal" })
    expect(create).toHaveBeenCalledTimes(1)
    expect(saveWorktreeLaunch).not.toHaveBeenCalled()
  })

  it("removes and persists a missing stale entry even when backend terminal cleanup fails", async () => {
    const id = state.getWorktrees().at(0)!.id
    state.addSession("first", id)
    state.addSession("second", id)
    ctx.stale.add(id)
    fs.rmdirSync(worktree)
    host.acquirePtyCleanup = async () => {
      calls.push("pty")
      throw new Error("directory not found")
    }

    await removeStaleLifecycleWorktree(ctx, host, id)
    await state.flush()

    expect(state.getWorktrees()).toEqual([])
    expect(state.getSessions()).toEqual([])
    expect(ctx.stale.has(id)).toBe(false)
    expect(calls).toEqual(["run:remove", "run:clear", "pty", "name", "diff", "push"])
    const saved = new WorktreeStateManager(root, () => undefined)
    await saved.load()
    expect(saved.getWorktrees()).toEqual([])
    expect(saved.getSessions()).toEqual([])
  })

  it("moves kept sessions of a removed stale worktree to the project root on the server", async () => {
    const id = state.getWorktrees().at(0)!.id
    state.addSession("first", id)
    state.addSession("second", id)
    ctx.stale.add(id)
    fs.rmdirSync(worktree)

    await removeStaleLifecycleWorktree(ctx, host, id, true)

    expect(client.session.move).toHaveBeenCalledWith({ sessionID: "first", directory: ctx.root })
    expect(client.session.move).toHaveBeenCalledWith({ sessionID: "second", directory: ctx.root })
    expect(state.getSessions().map((session) => [session.id, session.worktreeId])).toEqual([
      ["first", null],
      ["second", null],
    ])
    expect(calls).toContain("abort:first,second")
    expect(calls.indexOf("abort:first,second")).toBeLessThan(calls.indexOf("move:first"))
    expect(calls.indexOf("move:first")).toBeLessThan(calls.indexOf("push"))
  })

  it("does not move sessions when a stale worktree is removed without keeping them", async () => {
    const id = state.getWorktrees().at(0)!.id
    state.addSession("first", id)
    ctx.stale.add(id)

    await removeStaleLifecycleWorktree(ctx, host, id)

    expect(client.session.move).not.toHaveBeenCalled()
  })

  it("ignores stale removal for a worktree that is not marked stale", async () => {
    const id = state.getWorktrees().at(0)!.id

    await removeStaleLifecycleWorktree(ctx, host, id)

    expect(state.getWorktree(id)).toBeDefined()
    expect(calls).toEqual([])
  })

  it("acknowledges completion only after disk deletion, before pushing the removed state", async () => {
    const disk = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const id = state.getWorktrees().at(0)!.id
    const post = mock(host.post)
    host.post = post
    ctx.worktreeManager().detachWorktree = async () => {
      entered.resolve()
      await disk.promise
      return { done: Promise.resolve() }
    }
    const pending = deleteWorktree()
    await entered.promise
    expect(post).not.toHaveBeenCalled()
    expect(state.getWorktree(id)).toBeDefined()
    disk.resolve()
    await pending
    expect(post).toHaveBeenCalledWith({
      type: "agentManager.worktreeDeleted",
      projectId: ctx.id,
      worktreeId: id,
    })
    expect(calls.indexOf("post:agentManager.worktreeDeleted")).toBeLessThan(calls.indexOf("push"))
    expect(state.getWorktree(id)).toBeUndefined()
  })

  it("refuses a running session before cleanup", async () => {
    const session = state.addSession("session", state.getWorktrees()[0]!.id)
    client.session.list.mockResolvedValue({ data: [session] })
    client.session.active.mockResolvedValue({ [session.id]: { type: "running" } })

    await deleteWorktree()

    expect(calls).toEqual(["post:error"])
    expect(state.getWorktree(session.worktreeId!)).toBeDefined()
    expect(client.session.active).toHaveBeenCalled()
    expect(client.permission.request.list).toHaveBeenCalledWith({ location: { directory: worktree } })
    expect(client.form.list).toHaveBeenCalledWith({ location: { directory: worktree } })
  })

  it("refuses deletion when an unfiled child in the worktree is running", async () => {
    const id = state.getWorktrees()[0]!.id
    client.session.list.mockResolvedValue({ data: [{ id: "child", parentID: "parent" }] })
    client.session.active.mockResolvedValue({ child: { type: "running" } })

    await deleteWorktree()

    expect(calls).toEqual(["post:error"])
    expect(state.getWorktree(id)).toBeDefined()
  })

  describe("delegated worktrees", () => {
    const api = { sessionId: "api", caller: "parent" }
    const self = { sessionId: "api", caller: "api" }
    const parent = () => checkout().worktree
    function worker(id: string, owner = "parent") {
      const dir = path.join(root, id)
      fs.mkdirSync(dir)
      const wt = state.addWorktree({ branch: id, path: dir, parentBranch: "main" })
      state.addSession(id, wt.id, owner)
      state.ownWorktree(wt.id, id)
      return wt
    }

    function children(work = { files: 0, commits: 0 }, overrides: Partial<ChildSource> = {}) {
      return createChildren({
        contexts: { values: () => [ctx].values(), active: () => ctx } as unknown as ProjectContexts,
        projectScope: new ProjectScope(),
        lifecycleHost: host,
        gitOps: { unsaved: async () => work, currentBranch: async () => "api", head: async () => "merged" },
        connection: { onEvent: () => () => {}, onState: () => () => {} },
        projectPollers: { prs: () => new Map(), refreshPRs: async () => new Map() },
        panel: { visible: true },
        syncWorktrees: async () => undefined,
        pushState: () => undefined,
        ...overrides,
      })
    }

    function merged(id: string, branch = "api") {
      const prs = new Map()
      prs.set(id, { state: "merged", headRefName: "api" })
      return children(undefined, {
        gitOps: { unsaved: async () => ({ files: 0, commits: 0 }), currentBranch: async () => branch, head: async () => "merged" },
        projectPollers: { prs: () => prs, refreshPRs: async () => new Map() },
      })
    }

    beforeEach(() => {
      state.addSession("parent", parent().id)
      client.session.list.mockImplementation(async ({ directory }: { directory: string }) => ({
        data: state.getSessions().filter((s) => state.directoryFor(s.id) === directory),
      }))
    })

    it("keeps the assigned worker linked on tab close but still closes a sibling and allows release", async () => {
      const wt = worker("api")
      state.addSession("side", wt.id)
      state.setTabOrder(wt.id, ["side", "api"])

      await closeLifecycleSession(ctx, host, "api")
      await closeLifecycleSession(ctx, host, "side")

      expect(calls).toEqual(["abort:side", "push"])
      expect(state.getTabOrder()[wt.id]).toEqual(["api"])
      expect(state.getSession("api")?.parentSessionId).toBe("parent")
      expect(state.isSessionClosed("api")).toBe(false)
      expect(await children().free(api)).toBeUndefined()
      expect(state.getFreedChild("api")?.parentSessionId).toBe("parent")
    })

    it("still prunes an assigned tab when its transcript no longer exists", async () => {
      worker("api")
      client.session.get.mockRejectedValueOnce({ _tag: "SessionNotFoundError" })
      await closeLifecycleSession(ctx, host, "api")
      expect(state.getSession("api")).toBeUndefined()
    })

    it("releases a merged worktree after the user leaves and reopens the same conversation", async () => {
      await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
      const wt = worker("api")
      state.updateWorktreePR(wt.id, 9, "https://github.com/o/r/pull/9", "merged")
      const agents = merged(wt.id)
      state.setActiveTarget({ projectId: ctx.id, kind: "worktree", worktreeId: wt.id })
      expect(await agents.free({ sessionId: "api" })).toContain("open")
      state.setActiveTarget({ projectId: ctx.id, kind: "worktree", worktreeId: parent().id })
      expect(await agents.free({ sessionId: "api" })).toBeUndefined()
      expect(client.session.move).toHaveBeenCalledWith({ sessionID: "api", directory: root })
      expect(state.getWorktree(wt.id)).toBeUndefined()
      expect(state.getFreed()).toMatchObject([{ id: "api", parentSessionId: "parent", prNumber: 9 }])
      expect(await agents.reopen({ ...api, caller: "other" })).toContain("not a session you started")

      client.session.active.mockResolvedValueOnce({ parent: { type: "running" } })
      const deleting = deleteWorktree()
      expect(await agents.reopen(api)).toContain("being deleted")
      await deleting

      const result = { path: path.join(root, "new"), branch: "new", parentBranch: "main", startPointSource: "local-branch" } as const
      fs.mkdirSync(result.path)
      host.createOnDisk = async () => ({ worktree: state.addWorktree(result), result })
      client.session.get.mockResolvedValue({ id: "api", location: { directory: result.path } })
      expect(await agents.reopen(api)).toMatchObject({ branch: "new" })
      expect(state.getSession("api")?.parentSessionId).toBe("parent")
      expect(state.findWorktreeByPath(result.path)?.ownerSessionId).toBe("api")
      expect(state.getFreed()).toEqual([])
    })

    function restartFixture() {
      const old = worker("api")
      old.label = "API"
      old.parentBranch = "release"
      old.remote = "origin"
      const prs = new Map()
      old.prNumber = 42
      prs.set(old.id, { number: 42, state: "merged", headRefName: "api", headRefOid: "merged" })
      const work = { files: 0, commits: 0 }
      const next = path.join(root, "next")
      const location = { directory: old.path }
      const listeners = new Set<Parameters<ChildSource["connection"]["onEvent"]>[0]>()
      const states = new Set<Parameters<ChildSource["connection"]["onState"]>[0]>()
      const disposed = Promise.withResolvers<void>()
      const agents = children(work, {
        gitOps: {
          unsaved: async (dir) => (dir === next ? { files: 0, commits: 0 } : work),
          currentBranch: async () => "api",
          head: async () => "merged",
        },
        projectPollers: {
          prs: (projectId) => (projectId === ctx.id ? prs : new Map()),
          refreshPRs: async (projectId, ids) => (projectId === ctx.id && ids.includes(old.id) ? prs : new Map()),
        },
        connection: {
          onEvent(listener) {
            listeners.add(listener)
            return () => void listeners.delete(listener)
          },
          onState(listener) {
            states.add(listener)
            return () => {
              states.delete(listener)
              disposed.resolve()
            }
          },
        },
      })
      const arrive = (directory: string) => {
        location.directory = directory
        fileMovedSession(state, "api", directory, ctx.root)
        listeners.forEach((listen) => listen({ type: "session.moved", data: { sessionID: "api", location } } as never))
      }
      client.session.get.mockImplementation(async () => ({ id: "api", location: { ...location }, time: {} }))
      client.session.move.mockImplementation(async ({ directory }) => arrive(directory))
      host.createOnDisk = mock(async (opts) => {
        const result = { path: next, branch: "next", parentBranch: "release", startPointSource: "remote" } as const
        return { worktree: state.addWorktree({ ...result, label: opts?.label }), result }
      })
      const reconnect = () => states.forEach((listen) => listen("connected"))
      const cancel = () =>
        listeners.forEach((listen) => listen({ type: "session.inbox.cancelled", data: { sessionID: "api" } } as never))
      const queue = async () => {
        client.session.move.mockImplementation(async () => {})
        expect(await agents.restart(self)).toMatchObject({ queued: true, branch: "next" })
      }
      return { old, agents, prs, work, arrive, next, queue, cancel, reconnect, listeners, states, disposed: disposed.promise }
    }

    it("joins user and parent restarts while the merged worker is selected, preserving the link", async () => {
      const { agents, old, next } = restartFixture()
      state.setActiveTarget({ projectId: ctx.id, kind: "worktree", worktreeId: old.id })
      const user = agents.restart({ sessionId: "api", projectId: ctx.id })
      const parent = agents.restart(api)
      expect(await agents.restart({ ...api, caller: "peer" })).toContain("direct parent")
      expect(await agents.free({ sessionId: "api", worktreeId: old.id })).toContain("changing")
      expect(await user).toEqual(await parent)
      expect(await user).toMatchObject({ queued: false, branch: "next" })
      expect(host.createOnDisk).toHaveBeenCalledTimes(1)
      expect(host.createOnDisk).toHaveBeenCalledWith({
        label: "API",
        baseBranch: "release",
        freshBase: { remote: "origin" },
      })
      expect(state.getSession("api")).toMatchObject({
        parentSessionId: "parent",
        worktreeId: state.findWorktreeByPath(next)?.id,
      })
      expect(state.findWorktreeByPath(next)).toMatchObject({
        label: "API",
        ownerSessionId: "api",
        ownerParentSessionId: "parent",
      })
      expect(state.getWorktree(old.id)).toBeUndefined()
      expect(await agents.free({ sessionId: "api", worktreeId: old.id })).toContain("already changed")
      expect(client.session.move).toHaveBeenCalledTimes(1)
      expect(client.session.synthetic).not.toHaveBeenCalled()
      expect(calls).not.toContain("abort:api")
    })

    it("waits for auto-release in flight, then restarts from the saved base without another PR", async () => {
      const { agents, old, next } = restartFixture()
      // Completing the release must not clear the reservation for the restart behind it.
      host.runSetup = async () => {
        expect(await agents.stop(api)).toContain("changing")
      }
      const release = agents.free({ sessionId: "api", worktreeId: old.id })
      const restart = agents.restart(api)
      expect(await release).toBeUndefined()
      expect(await restart).toMatchObject({ branch: "next" })
      expect(host.createOnDisk).toHaveBeenCalledWith({
        label: "API",
        baseBranch: "release",
        freshBase: { remote: "origin" },
      })
      expect(state.directoryFor("api")).toBe(next)
      expect(state.getFreed()).toEqual([])
      expect(client.session.synthetic).not.toHaveBeenCalled()
      expect(state.getSession("api")?.parentSessionId).toBe("parent")
    })

    it.each([true, false])("moves a running worker only on its own step boundary (released: %s)", async (released) => {
      const { agents, old, next, queue, arrive, listeners, disposed } = restartFixture()
      old.addedByUser = true
      if (released) await agents.free(api)
      calls.length = 0
      client.session.active.mockResolvedValue({ api: { type: "running" } })
      expect(await agents.restart(api)).toContain("still running")
      await queue()
      expect(await agents.restart(self)).toMatchObject({ branch: "next", queued: true })
      expect(host.createOnDisk).toHaveBeenCalledTimes(1)
      expect(state.directoryFor("api")).toBe(released ? undefined : old.path)
      expect(calls).not.toContain("disk")
      arrive(next)
      await disposed
      expect(state.directoryFor("api")).toBe(next)
      expect(state.findWorktreeByPath(next)).toMatchObject({ ownerSessionId: "api", addedByUser: true })
      expect(state.getSession("api")?.parentSessionId).toBe("parent")
      expect(state.getWorktree(old.id)).toBeUndefined()
      expect(client.session.interrupt).not.toHaveBeenCalled()
      expect(calls).not.toContain("abort:api")
      expect(listeners.size).toBe(0)
    })

    it("keeps a checkout with late edits without moving the restarted worker back to Local", async () => {
      const { old, work, arrive, next, queue, disposed } = restartFixture()
      await queue()
      work.files++
      arrive(next)
      await disposed
      expect(state.getWorktree(old.id)).toBe(old)
      expect(old.ownerSessionId).toBeUndefined()
      expect(state.directoryFor("api")).toBe(next)
      expect(calls.some((call) => call.includes("uncommitted"))).toBe(true)
      expect(calls).not.toContain("disk")
    })

    it("rejects another move and releases the reservation on cancellation of a queued self-move", async () => {
      const { agents, old, listeners, next, queue, cancel, disposed } = restartFixture()
      client.session.inbox.list.mockResolvedValueOnce([{ type: "move" }])
      expect(await agents.restart(api)).toContain("pending move")
      await queue()
      expect(await agents.reopen(api)).toContain("changing")
      cancel()
      await disposed
      expect(listeners.size).toBe(0)
      expect(state.directoryFor("api")).toBe(old.path)
      expect(state.findWorktreeByPath(next)).toBeUndefined()
      expect(await agents.reopen(api)).toContain("not freed")
    })

    it.each(["api", "parent"])("does not revive a queued assignment after %s was removed", async (id) => {
      const { queue, arrive, next, old, disposed } = restartFixture()
      await queue()
      state.removeSession(id)
      arrive(next)
      await disposed
      expect(state.getSession(id)).toBeUndefined()
      expect(state.findWorktreeByPath(next)?.ownerSessionId).toBeUndefined()
      expect(state.getWorktree(old.id)).toBe(old)
      // Only a genuinely empty destination can be removed.
      expect(!!state.findWorktreeByPath(next)).toBe(id === "parent")
    })

    it.each(["api", "parent"])("does not promote a released worker while %s is being deleted", async (id) => {
      const { agents, arrive, next, disposed, queue } = restartFixture()
      await agents.free(api)
      await queue()
      await withDeleting([id], [], async () => {
        arrive(next)
        await disposed
      })
      expect(state.getFreedChild("api")?.parentSessionId).toBe("parent")
      expect(state.getSession("api")).toBeUndefined()
      expect(state.findWorktreeByPath(next)).toBeUndefined()
    })

    it("defers unrelated cancellation checks until the restart is admitted", async () => {
      const { agents, arrive, next, cancel, disposed } = restartFixture()
      client.session.move.mockImplementation(async () => {
        cancel()
        await new Promise((resolve) => setImmediate(resolve))
        client.session.inbox.list.mockResolvedValue([{ type: "move", payload: { location: { directory: next } } }])
      })
      expect(await agents.restart(self)).toMatchObject({ queued: true })
      await new Promise((resolve) => setImmediate(resolve))
      expect(state.findWorktreeByPath(next)).toBeDefined()
      expect(await agents.reopen(api)).toContain("changing")
      arrive(next)
      await disposed
      expect(state.findWorktreeByPath(next)?.ownerSessionId).toBe("api")
    })

    it("releases a queued restart when reconnect confirms the session is gone", async () => {
      const test = restartFixture()
      await test.queue()
      client.session.get.mockRejectedValueOnce({ _tag: "SessionNotFoundError" })
      test.reconnect()
      await test.disposed
      expect(test.listeners.size).toBe(0)
      expect(test.states.size).toBe(0)
      expect(await test.agents.reopen(api)).toContain("not freed")
      expect(state.directoryFor("api")).toBe(test.old.path)
      expect(state.findWorktreeByPath(test.next)).toBeUndefined()
    })

    it.each(["client", "inbox", "session"])("promotes a late move after %s stayed offline during reconnect", async (failure) => {
      const test = restartFixture()
      await test.queue()
      const offline = Promise.withResolvers<void>()
      host.log = () => offline.resolve()
      const error = new Error("offline")
      if (failure === "client") host.client = mock(host.client).mockRejectedValueOnce(error).mockRejectedValueOnce(error)
      if (failure === "inbox") client.session.inbox.list.mockRejectedValueOnce(error).mockRejectedValueOnce(error)
      if (failure === "session") client.session.get.mockRejectedValueOnce(error).mockRejectedValueOnce(error)
      test.reconnect()
      await offline.promise
      expect(await test.agents.reopen(api)).toContain("changing")
      expect(state.directoryFor("api")).toBe(test.old.path)
      expect(state.findWorktreeByPath(test.next)?.ownerSessionId).toBeUndefined()
      test.arrive(test.next)
      await test.disposed
      expect(state.findWorktreeByPath(test.next)?.ownerSessionId).toBe("api")
      expect(state.getWorktree(test.old.id)).toBeUndefined()
      expect(await test.agents.free({ sessionId: "api", worktreeId: test.old.id })).toContain("already changed")
      expect(test.listeners.size).toBe(0)
      expect(test.states.size).toBe(0)
    })

    it("recovers a move missed while disconnected when the first reconciliation read fails", async () => {
      const { old, next, reconnect, queue, disposed } = restartFixture()
      await queue()
      client.session.inbox.list.mockRejectedValueOnce(new Error("connection reset"))
      client.session.get.mockResolvedValue({ id: "api", location: { directory: next }, time: {} })
      reconnect()
      await disposed
      expect(state.findWorktreeByPath(next)?.ownerSessionId).toBe("api")
      expect(state.getWorktree(old.id)).toBeUndefined()
    })

    it.each(["before", "setup", "verification"])("honors abort before move admission: %s", async (phase) => {
      const { agents, old, next } = restartFixture()
      const controller = new AbortController()
      if (phase === "before") controller.abort()
      host.runSetup = async () => {
        if (phase === "setup") controller.abort()
        if (phase === "verification") client.session.active.mockImplementationOnce(async () => {
          controller.abort()
          return {}
        })
      }
      expect(await agents.restart({ ...api, signal: controller.signal })).toContain("cancelled")
      expect(host.createOnDisk).toHaveBeenCalledTimes(phase === "before" ? 0 : 1)
      expect(client.session.move).not.toHaveBeenCalled()
      expect(state.findWorktreeByPath(next)).toBeUndefined()
      expect(state.directoryFor("api")).toBe(old.path)
      expect(await agents.reopen(api)).toContain("not freed")
    })

    it("keeps the previous checkout on unverified, mismatched, dirty, unpushed or shared work", async () => {
      const { agents, old, prs, work } = restartFixture()
      const pr = prs.get(old.id)
      prs.clear()
      expect(await agents.restart(api)).toContain("verified merged")
      prs.set(old.id, { ...pr, state: "open" })
      expect(await agents.restart(api)).toContain("verified merged")
      prs.set(old.id, { ...pr, number: 43 })
      expect(await agents.restart(api)).toContain("pull request changed")
      prs.set(old.id, { ...pr, headRefName: "other" })
      expect(await agents.restart(api)).toContain("matched")
      prs.set(old.id, { ...pr, headRefOid: "other" })
      expect(await agents.restart(api)).toContain("HEAD")
      prs.set(old.id, pr)
      work.files++
      expect(await agents.restart(api)).toContain("uncommitted")
      work.files--
      work.commits++
      expect(await agents.restart(api)).toContain("never pushed")
      work.commits--
      state.addSession("guest", old.id)
      expect(await agents.restart(api)).toContain("another session")
      expect(host.createOnDisk).not.toHaveBeenCalled()
      expect(client.session.move).not.toHaveBeenCalled()
      expect(state.directoryFor("api")).toBe(old.path)
    })

    it("keeps the original checkout and ownership if setup races with edits or a move fails", async () => {
      const { agents, old, work } = restartFixture()
      host.runSetup = async () => {
        work.files++
      }
      expect(await agents.restart(api)).toContain("uncommitted")
      host.runSetup = async () => {}
      work.files--
      client.session.move.mockRejectedValue(new Error("offline"))
      expect(await agents.restart(api)).toContain("offline")
      expect(state.getWorktrees()).toEqual([parent(), old])
      expect(old.ownerSessionId).toBe("api")
      expect(state.directoryFor("api")).toBe(old.path)
    })

    it("only discounts commits at the exact merged head, even after its remote branch disappears", async () => {
      const wt = worker("api")
      const git = simpleGit(wt.path)
      await git.init(["-b", "api"])
      const commit = () => git.raw([
        "-c", "user.name=Test", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
        "commit", "--allow-empty", "-m", "change",
      ])
      await commit()
      const headRefOid = await git.revparse(["HEAD"])
      state.updateWorktreePR(wt.id, 9, "https://github.com/o/r/pull/9", "merged")
      const gitOps = new GitOps({ log: host.log })
      const prs = new Map()
      const agents = children(undefined, {
        gitOps,
        projectPollers: { prs: (id) => id === ctx.id ? prs : new Map(), refreshPRs: async () => new Map() },
      })
      expect(await agents.free(api)).toContain("never pushed")
      prs.set(wt.id, { state: "merged", headRefName: "api", headRefOid })
      await commit()
      expect(await agents.free({ sessionId: "api" })).toContain("never pushed")
      expect(await agents.stop(api)).toContain("never pushed")
      expect(calls).not.toContain("disk")
      prs.set(wt.id, { state: "merged", headRefName: "api", headRefOid: await git.revparse(["HEAD"]) })
      fs.writeFileSync(path.join(wt.path, "new.txt"), "keep")
      expect(await agents.free(api)).toContain("uncommitted")
      fs.unlinkSync(path.join(wt.path, "new.txt"))
      expect(await agents.free(api)).toBeUndefined()
      gitOps.dispose()
    })

    it("protects changes made during interruption and fails closed if interruption fails", async () => {
      const wt = worker("api")
      const work = { files: 0, commits: 0 }
      const agents = children(work)
      const active = { api: { type: "running" } }
      client.session.active.mockResolvedValueOnce(active)
      client.session.interrupt.mockRejectedValueOnce(new Error("offline"))
      expect(await agents.stop(api)).toContain("Cannot verify")
      client.session.active.mockResolvedValueOnce(active).mockResolvedValueOnce(active).mockImplementationOnce(async () => {
        work.files++
        return {}
      })
      expect(await agents.stop(api)).toContain("1 uncommitted file")
      expect(calls).not.toContain("disk")
      expect(state.getWorktree(wt.id)).toBeDefined()
    })

    it("keeps an edit or a new execution arriving during PTY cleanup", async () => {
      const wt = worker("api")
      const work = { files: 0, commits: 0 }
      const agents = children(work)
      host.acquirePtyCleanup = async () => {
        work.files++
        return () => calls.push("pty:release")
      }
      expect(await agents.stop(api)).toContain("1 uncommitted file")
      work.files = 0
      host.acquirePtyCleanup = async () => {
        client.session.active.mockResolvedValue({ api: { type: "running" } })
        return () => calls.push("pty:release")
      }
      expect(await agents.free(api)).toContain("active")
      expect(calls.filter((call) => call === "pty:release")).toHaveLength(2)
      expect(calls).not.toContain("disk")
      expect(state.getWorktree(wt.id)).toBeDefined()
    })

    it("keeps a checkout if the current branch or merge cannot be verified", async () => {
      const wt = worker("api")
      for (const agents of [children(), merged(wt.id, ""), merged(wt.id, "HEAD"), merged(wt.id, "other")]) {
        expect(await agents.free({ sessionId: "api" })).toContain("merged PR")
      }
      expect(calls).not.toContain("disk")
    })

    it("rechecks the actual branch before automatic detach, even at the same commit", async () => {
      const wt = worker("api")
      const git = simpleGit(wt.path)
      await git.init(["-b", "api"])
      await git.raw(["-c", "user.name=Test", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
        "commit", "--allow-empty", "-m", "change"])
      const gitOps = new GitOps({ log: host.log })
      const prs = new Map()
      prs.set(wt.id, { state: "merged", headRefName: "api", headRefOid: await git.revparse(["HEAD"]) })
      const agents = children(undefined, { gitOps, projectPollers: { prs: () => prs, refreshPRs: async () => new Map() } })
      host.acquirePtyCleanup = async () => {
        await git.checkoutLocalBranch("other")
        return () => calls.push("pty:release")
      }
      expect(await agents.free({ sessionId: "api" })).toContain("merged PR")
      expect(calls).toContain("pty:release")
      expect(calls).not.toContain("disk")
      expect(state.getWorktree(wt.id)).toBeDefined()
      gitOps.dispose()
    })

    it("keeps a merged checkout selected during automatic release", async () => {
      const wt = worker("api")
      host.acquirePtyCleanup = async () => {
        state.setActiveTarget({ projectId: ctx.id, kind: "session", sessionId: "api" })
        return () => calls.push("pty:release")
      }
      const agents = merged(wt.id)
      expect(await agents.free({ sessionId: "api" })).toContain("open")
      expect(calls).toContain("stats:unskip")
      expect(calls).toContain("pty:release")
      expect(calls).not.toContain("disk")
      expect(state.getWorktree(wt.id)).toBeDefined()
    })

    it("requires nested worktrees to be released before their parent, even with force", async () => {
      const wt = worker("api")
      const nested = worker("nested", "api")
      const agents = children()
      expect(await agents.free({ ...api, force: true })).toContain("child worktrees")
      expect(await agents.stop(api)).toContain("child worktrees")
      expect(calls).not.toContain("disk")
      expect(state.getSession("api")?.worktreeId).toBe(wt.id)
      expect(state.getWorktree(nested.id)).toBeDefined()
      expect(await agents.free({ sessionId: "nested", caller: "api" })).toBeUndefined()
      expect(await agents.free(api)).toBeUndefined()
    })

    it("protects unpushed work and other active sessions even when stopping a worker", async () => {
      const wt = worker("api")
      const agents = children({ files: 2, commits: 1 })
      expect(await agents.free(api)).toContain("2 uncommitted files and 1 commit")
      expect(await agents.stop(api)).toContain("uncommitted")
      state.addSession("user", wt.id)
      client.session.active.mockResolvedValueOnce({ user: { type: "running" } })
      expect(await agents.free({ ...api, force: true })).toContain("another session")
      expect(calls).not.toContain("disk")
      client.session.active.mockResolvedValueOnce({ api: { type: "running" } })
      expect(await agents.free({ ...api, force: true })).toBeUndefined()
      expect(state.getFreed().map((child) => child.id)).toEqual(["api"])
    })

    it("only lets the parent tear down its own worker, never a guest's checkout", async () => {
      const wt = worker("api")
      state.addSession("guest", wt.id, "parent")
      const agents = children()
      for (const target of [{ ...api, caller: "other" }, { ...api, sessionId: "guest" }]) {
        expect(await agents.free({ ...target, force: true })).toBeDefined()
        expect(await agents.stop(target)).toBe(false)
      }
      expect(calls).not.toContain("disk")
      client.session.active.mockResolvedValueOnce({ api: { type: "running" } })
      expect(await agents.stop(api)).toBe(true)
      expect(state.getWorktree(wt.id)).toBeUndefined()
      expect(state.getFreed()).toEqual([])
    })

    it("deletes only the chosen worker and moves its conversation to Local", async () => {
      const lead = parent()
      const child = worker("api")
      const sibling = worker("web")
      client.session.active.mockResolvedValue({ parent: { type: "running" }, web: { type: "running" } })
      await deleteLifecycleWorktree(ctx, host, { worktreeId: child.id, scope: "worker" })
      const detach = ctx.worktreeManager().detachWorktree
      expect(detach).toHaveBeenCalledTimes(1)
      expect(detach).toHaveBeenCalledWith(child.path, child.branch)
      expect(client.session.move).toHaveBeenCalledTimes(1)
      expect(client.session.move).toHaveBeenCalledWith({ sessionID: "api", directory: root })
      expect(state.getWorktrees()).toEqual([lead, sibling])
      expect(state.getSession("web")?.parentSessionId).toBe("parent")
      expect(state.getSession("api")).toBeUndefined()
      expect(state.getFreed()).toEqual([])
    })

    it("rejects mismatched scopes even when the owner session is missing", async () => {
      const lead = parent()
      const child = worker("api")
      const messages: AgentManagerOutMessage[] = []
      host.post = (message) => messages.push(message)
      await deleteLifecycleWorktree(ctx, host, { worktreeId: child.id, scope: "family" })
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "worker" })
      state.closeSession("api", child.id)
      await deleteLifecycleWorktree(ctx, host, { worktreeId: child.id, scope: "family" })
      expect(messages.map((msg) => msg.type)).toEqual(["error", "error", "error"])
      expect(client.session.interrupt).not.toHaveBeenCalled()
      expect(ctx.worktreeManager().detachWorktree).not.toHaveBeenCalled()
      expect(state.getWorktrees()).toEqual([lead, child])
    })

    it("keeps individual deletion and dirty checks after the coordinator tab closes", async () => {
      const lead = parent()
      const child = worker("api")
      const sibling = worker("web")
      state.closeSession("parent", lead.id)
      const target = { worktreeId: child.id, scope: "worker" } as const
      host.checkChild = async () => "it has 1 uncommitted file"
      await deleteLifecycleWorktree(ctx, host, target)
      expect(ctx.worktreeManager().detachWorktree).not.toHaveBeenCalled()
      host.checkChild = async () => undefined
      await deleteLifecycleWorktree(ctx, host, target)
      expect(state.getWorktrees()).toEqual([lead, sibling])
    })

    it("rejects a busy worker, late edits and nested checkouts without cascading", async () => {
      const child = worker("api")
      const messages: AgentManagerOutMessage[] = []
      host.post = (message) => messages.push(message)
      const attempt = async (reason: string) => {
        await deleteLifecycleWorktree(ctx, host, { worktreeId: child.id, scope: "worker" })
        expect(messages.pop()).toMatchObject({
          code: "agentManager.worktreeDeleteFailed",
          projectId: ctx.id,
          worktreeId: child.id,
          message: expect.stringContaining(reason),
        })
        expect(ctx.worktreeManager().detachWorktree).not.toHaveBeenCalled()
        expect(client.session.interrupt).not.toHaveBeenCalled()
      }
      client.session.active.mockResolvedValueOnce({ api: { type: "running" } })
      await attempt("working")
      host.acquirePtyCleanup = async () => {
        host.checkChild = async () => "it has 1 uncommitted file"
        return () => calls.push("pty:release")
      }
      await attempt("uncommitted")
      const nested = worker("nested", "api")
      await attempt("child worktrees")
      expect(state.getSession("nested")?.worktreeId).toBe(nested.id)
    })

    it.each(["parent", "api"])("blocks explicit deletion if %s starts during PTY cleanup", async (id) => {
      const lead = parent()
      if (id === "api") worker(id)
      host.acquirePtyCleanup = async () => {
        client.session.active.mockResolvedValue({ [id]: { type: "running" } })
        return () => calls.push("pty:release")
      }
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "family" })
      expect(calls).toContain("pty:release")
      expect(ctx.worktreeManager().detachWorktree).not.toHaveBeenCalled()
      expect(state.getWorktree(lead.id)).toBeDefined()
    })

    it("waits for the owned worker to stop before deleting its checkout", async () => {
      const lead = parent()
      worker("api")
      const active = { api: { type: "running" } }
      client.session.active.mockResolvedValue(active)
      client.session.interrupt.mockImplementationOnce(async () => {
        client.session.active.mockResolvedValueOnce(active).mockResolvedValue({})
      })
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "family" })
      expect(client.session.interrupt).toHaveBeenCalledWith({ sessionID: "api" })
      expect(state.getWorktrees()).toEqual([])
    })

    it("keeps the owned checkout and parent if the worker cannot be stopped", async () => {
      const lead = parent()
      worker("api")
      client.session.active.mockResolvedValue({ api: { type: "running" } })
      client.session.interrupt.mockRejectedValueOnce(new Error("offline"))
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "family" })
      expect(client.session.interrupt).toHaveBeenCalled()
      expect(ctx.worktreeManager().detachWorktree).not.toHaveBeenCalled()
      expect(state.getWorktrees()).toHaveLength(2)
    })

    it("explicitly deleting the parent removes a child that normal release protects", async () => {
      const lead = parent()
      const child = worker("api")
      const agents = children({ files: 2, commits: 1 })
      expect(await agents.free(api)).toContain("2 uncommitted files and 1 commit")
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "family" })
      expect(ctx.worktreeManager().detachWorktree).toHaveBeenCalledWith(child.path, child.branch)
      expect(state.getWorktrees()).toEqual([])
    })

    it("checks all descendants first, then deletes deepest first without touching guest worktrees", async () => {
      const lead = parent()
      const child = worker("api")
      state.addSession("resident", child.id)
      const nested = worker("nested", "resident")
      const other = worker("web")
      const user = state.addWorktree({ branch: "user", path: path.join(root, "user"), parentBranch: "main" })
      state.addSession("guest", user.id, "parent")
      const separate = worker("separate", "guest")
      const detach = ctx.worktreeManager().detachWorktree
      state.addSession("user-session", other.id)
      client.session.active.mockResolvedValue({ "user-session": { type: "running" } })
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "family" })
      expect(client.session.interrupt).not.toHaveBeenCalled()
      expect(detach).not.toHaveBeenCalled()

      client.session.active.mockResolvedValue({})
      host.clearRun = async (id) => id !== other.id
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "family" })
      expect(state.getWorktree(lead.id)).toBeDefined()
      expect(state.getWorktree(other.id)).toBeDefined()
      host.clearRun = async () => true
      await deleteLifecycleWorktree(ctx, host, { worktreeId: lead.id, scope: "family" })
      expect(detach).toHaveBeenCalledTimes(4)
      for (const [index, wt] of [nested, child, other, lead].entries())
        expect(detach).toHaveBeenNthCalledWith(index + 1, wt.path, wt.branch)
      expect(state.getWorktrees().map((wt) => wt.id)).toEqual([user.id, separate.id])
    })

    it.each([true, false])("removes only the stale row and never detaches a healthy child (keep: %s)", async (keep) => {
      const lead = parent()
      const wt = worker("api")
      ctx.stale.add(lead.id)
      await removeStaleLifecycleWorktree(ctx, host, lead.id, keep)
      expect(state.getWorktree(lead.id)).toBeUndefined()
      expect(state.getWorktree(wt.id)).toBeDefined()
      expect(state.getSession("parent")?.worktreeId).toBeNull()
      expect(state.getSession("api")?.worktreeId).toBe(wt.id)
      expect(ctx.worktreeManager().detachWorktree).not.toHaveBeenCalled()
    })

    it("leaves shared documents with the surviving conversations when deleting a checkout", async () => {
      const removeScratchpad = mock(async () => ({ removed: true }))
      client.rpc = () => ({ removeSnapshot: mock(async () => ({ removed: true })), removeScratchpad })
      state.addSession("guest", null, "parent")
      await deleteWorktree()
      await state.flush()
      expect(client.session.move).toHaveBeenCalledWith({ sessionID: "parent", directory: root })
      expect(state.getSession("guest")).toBeDefined()
      expect(removeScratchpad).not.toHaveBeenCalled()
    })
  })

  it("refuses deletion when a filed session is running in a worktree subdirectory", async () => {
    const id = state.getWorktrees()[0]!.id
    state.addSession("nested", id)
    const nested = path.join(worktree, "nested")
    fs.mkdirSync(nested)
    client.session.get.mockResolvedValue({ id: "nested", location: { directory: nested } })
    client.session.active.mockResolvedValue({ nested: { type: "running" } })

    await deleteWorktree()

    expect(calls).toEqual(["post:error"])
    expect(state.getWorktree(id)).toBeDefined()
  })

  it("lists a shared subdirectory once and blocks deletion while an unfiled child is running", async () => {
    const id = state.getWorktrees()[0]!.id
    const nested = path.join(worktree, "nested")
    fs.mkdirSync(nested)
    state.addSession("first", id)
    state.addSession("second", id)
    client.session.get.mockImplementation(async ({ sessionID }: { sessionID: string }) => ({
      id: sessionID,
      location: { directory: nested },
    }))
    client.session.list.mockImplementation(async ({ directory }: { directory: string }) => ({
      data: directory === nested ? [{ id: "first" }, { id: "second" }, { id: "child", parentID: "first" }] : [],
    }))
    client.session.active.mockResolvedValue({ child: { type: "running" } })

    await deleteWorktree()

    expect(calls).toEqual(["post:error"])
    expect(state.getWorktree(id)).toBeDefined()
    expect(client.session.list.mock.calls.map(([input]) => input.directory)).toEqual([worktree, nested])
  })

  it.each(["permission", "form"] as const)("refuses a pending %s before cleanup", async (kind) => {
    const session = state.addSession("session", state.getWorktrees()[0]!.id)
    const list = kind === "permission" ? client.permission.request.list : client.form.list
    list.mockResolvedValue({ data: [{ id: kind, sessionID: session.id }] })

    await deleteWorktree()

    expect(calls).toEqual(["post:error"])
    expect(state.getWorktree(session.worktreeId!)).toBeDefined()
  })

  it("fails closed before cleanup when an authoritative check fails", async () => {
    client.form.list.mockRejectedValue(new Error("backend unavailable"))

    await deleteWorktree()

    expect(calls).toEqual(["post:error"])
    expect(state.getWorktrees()).toHaveLength(1)
  })

  it.each(["removeRun", "clearRun", "acquirePtyCleanup"] as const)(
    "reports a %s failure without removing the worktree",
    async (method) => {
      const id = state.getWorktrees()[0]!.id
      const post = mock(host.post)
      host.post = post
      host[method] = mock(async () => {
        throw new Error("cleanup failed")
      })

      await deleteWorktree()

      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          code: "agentManager.worktreeDeleteFailed",
          projectId: ctx.id,
          worktreeId: id,
        }),
      )
      expect(calls).toContain("stats:unskip")
      expect(calls).not.toContain("disk")
      expect(state.getWorktrees()).toHaveLength(1)
    },
  )

  it("preserves state when the directory remains locked", async () => {
    const id = state.getWorktrees().at(0)!.id
    const post = mock(host.post)
    host.post = post
    ctx.worktreeManager().detachWorktree = mock(async () => {
      calls.push("disk")
      throw new Error("directory busy")
    })

    await deleteWorktree()

    expect(post).toHaveBeenCalledWith({
      type: "error",
      code: "agentManager.worktreeDeleteFailed",
      projectId: ctx.id,
      worktreeId: id,
      message: "Failed to delete worktree: directory busy",
    })
    expect(calls).toContain("stats:unskip")
    expect(calls.slice(-2)).toEqual(["pty:release", "post:error"])
    expect(calls).not.toContain("post:agentManager.worktreeDeleted")
    expect(client.session.move).not.toHaveBeenCalled()
    expect(state.getWorktrees()).toHaveLength(1)
  })

  it("keeps the first worktree tab closed on restart and lets History reopen it", async () => {
    const worktree = state.getWorktrees()[0]!
    state.addSession("closed", worktree.id)
    state.setTabOrder(worktree.id, ["closed", "other"])
    state.setActiveTarget({ projectId: ctx.id, kind: "session", sessionId: "closed" })

    await closeLifecycleSession(ctx, host, "closed")

    expect(calls).toEqual(["abort:closed", "push"])
    expect(state.getSession("closed")).toBeUndefined()
    // The webview derives worktree tabs from the filed session and its tab order, so both must drop the closed session.
    expect(state.getTabOrder()[worktree.id]).toEqual(["other"])

    await state.flush()
    const saved = JSON.parse(fs.readFileSync(path.join(root, ".kilo2", "agent-manager.json"), "utf8"))
    expect(saved.sessions.closed).toBeUndefined()
    expect(saved.tabOrder[worktree.id]).toEqual(["other"])

    const restored = new ProjectContext(ctx.id, root, true, { log: host.log })
    try {
      const loaded = restored.stateManager()
      await loaded.load()
      expect(loaded.isSessionClosed("closed")).toBe(true)
      expect(loaded.getActiveTarget()).toEqual({ projectId: ctx.id, kind: "worktree", worktreeId: worktree.id })
      restoreWorktrees(loaded, [{ ...worktree, sessionId: "closed", createdAt: Date.parse(worktree.createdAt) }])
      expect(loaded.getSession("closed")).toBeUndefined()

      // Selecting the conversation in History explicitly adds it back to its worktree.
      await addSessionToLifecycleWorktree(restored, host, worktree.id, "closed")
      expect(loaded.getSession("closed")?.worktreeId).toBe(worktree.id)
      expect(loaded.isSessionClosed("closed")).toBe(false)
    } finally {
      await restored.dispose()
    }
  })

  it("still interrupts a closed session when the project has no state", async () => {
    await closeLifecycleSession(
      {
        ...ctx,
        peekState: () => undefined,
      } as never,
      host,
      "closed",
    )

    expect(calls).toEqual(["abort:closed"])
  })

  it("does not interrupt or move a stale filing in a similarly named sibling directory", async () => {
    const first = state.addSession("first", state.getWorktrees()[0]!.id)
    const stale = state.addSession("stale", state.getWorktrees()[0]!.id)
    const sibling = `${worktree}-sibling`
    fs.mkdirSync(sibling)
    client.session.get.mockResolvedValue({ id: stale.id, location: { directory: sibling } })
    client.session.active.mockResolvedValue({ [stale.id]: { type: "running" } })
    client.session.list.mockResolvedValue({
      data: [{ id: first.id }, { id: "archived" }, { id: "child", parentID: first.id }],
      location: { directory: worktree },
    })

    await deleteWorktree()

    expect(calls).toEqual([
      "stats:skip",
      "diff",
      "run:remove",
      "run:clear",
      `abort:${first.id},archived,child`,
      "pty",
      "disk",
      `move:${first.id}`,
      "move:archived",
      "move:child",
      "pr",
      "name",
      "post:agentManager.worktreeDeleted",
      "push",
      "pty:release",
    ])
    expect(client.session.remove).not.toHaveBeenCalled()
    expect(client.session.list).toHaveBeenCalledWith({
      directory: worktree,
      limit: Number.MAX_SAFE_INTEGER,
    })
    expect(client.session.get).toHaveBeenCalledTimes(1)
    expect(client.session.get).toHaveBeenCalledWith({ sessionID: stale.id })
    expect(client.session.move).toHaveBeenCalledWith({ sessionID: first.id, directory: ctx.root })
    expect(client.session.move).not.toHaveBeenCalledWith({ sessionID: stale.id, directory: ctx.root })
    expect(state.getWorktrees()).toHaveLength(0)
    expect(state.getSessions()).toHaveLength(0)
  })

  it("keeps deleted worktree tabs out of Local whether the move event arrives during or after deletion", async () => {
    const wt = state.getWorktrees()[0]!
    state.addSession("early", wt.id)
    state.addSession("late", wt.id)
    const local = state.addSession("local", null)
    client.session.move.mockImplementation(async ({ sessionID, directory }) => {
      if (sessionID === "early") fileMovedSession(state, sessionID, directory, ctx.root)
    })

    await deleteWorktree()
    fileMovedSession(state, "late", ctx.root, ctx.root)

    expect(client.session.move).toHaveBeenCalledWith({ sessionID: "early", directory: ctx.root })
    expect(client.session.move).toHaveBeenCalledWith({ sessionID: "late", directory: ctx.root })
    expect(state.getSessions()).toEqual([local])
  })

  it("reopens worktree conversations from Local History after deletion, including closed and nested sessions", async () => {
    const repo = path.join(fs.realpathSync(root), "repo")
    fs.mkdirSync(repo)
    const git = simpleGit(repo)
    await git.init(["-b", "main"])
    await git.raw([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "init",
    ])
    const manager = new WorktreeManager(repo, host.log, undefined, undefined, 0)
    const tree = await manager.createWorktree({ branchName: "history" })
    const project = new ProjectContext("history", repo, true, { log: host.log, worktrees: () => manager })
    const saved = project.stateManager()
    const wt = saved.addWorktree({ branch: tree.branch, path: tree.path, parentBranch: "main" })
    const found = command({ extension: path.resolve(import.meta.dir, ".."), storage: root, env: {} })
    if (!found) throw new Error("dev entry not found")
    const server = await start({ command: found, cwd: repo, env: process.env })
    try {
      const api = OpenCode.make({ baseUrl: server.url, headers: { authorization: server.authorization } })
      host.client = async () => api
      host.abort = async (ids) => {
        await Promise.all(ids.map((sessionID) => api.session.interrupt({ sessionID })))
      }
      const time = Date.now()
      const conversation = (title: string, archived?: number, directory = tree.path) =>
        api.experimental.session.import({
          location: { directory },
          info: {
            id: Session.ID.create(),
            projectID: "global",
            location: { directory },
            title,
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: time, updated: time, archived },
          },
          messages: [{ id: SessionMessage.ID.create(), type: "user", text: title, time: { created: time } }],
        })
      const open = await conversation("Open transcript")
      const closed = await conversation("Closed transcript")
      const archived = await conversation("Archived transcript", time)
      const child = await api.session.create({ parentID: closed.id })
      const subdirectory = path.join(tree.path, "nested")
      fs.mkdirSync(subdirectory)
      const nested = await conversation("Nested transcript", undefined, subdirectory)
      const nestedChild = await api.session.create({ parentID: nested.id })
      expect(nestedChild.location.directory).toBe(nested.location.directory)
      saved.addSession(open.id, wt.id)
      saved.addSession(closed.id, wt.id)
      saved.addSession(nested.id, wt.id)
      await closeLifecycleSession(project, host, closed.id)
      expect(saved.getSession(closed.id)).toBeUndefined()
      const list = async (directory: string) => (await api.session.list({ directory, parentID: null })).data
      await pushProjectSessions(project, list, host.post, host.log)
      expect(project.sessions().find((entry) => entry.id === closed.id)?.worktreeId).toBe(wt.id)

      await deleteLifecycleWorktree(project, host, { worktreeId: wt.id, scope: "family" })
      expect(fs.existsSync(tree.path)).toBe(false)
      await pushProjectSessions(project, list, host.post, host.log)
      const history = project.sessions().filter((entry) => entry.worktreeId === null)
      expect(history.map((entry) => entry.id).sort()).toEqual([open.id, closed.id, archived.id, nested.id].sort())
      for (const entry of history) {
        expect(
          await fileSessionLocally({ client: api, state: saved, sessionId: entry.id, root: repo, log: host.log }),
        ).toBe("moved")
        expect(saved.getSession(entry.id)?.worktreeId).toBeNull()
        const transcript = await api.message.list({ sessionID: entry.id, type: "user" })
        expect(transcript.data).toMatchObject([{ type: "user", text: entry.title }])
      }
      expect((await api.session.get({ sessionID: archived.id })).time.archived).toBe(time)
      expect((await api.session.get({ sessionID: child.id })).location.directory).toBe(repo)
      expect(await api.session.get({ sessionID: nestedChild.id })).toMatchObject({
        parentID: nested.id,
        location: { directory: repo },
      })
    } finally {
      await project.dispose()
      const exited = new Promise((resolve) => server.process.once("exit", resolve))
      stop(server.process)
      await exited
    }
  }, 120_000)

  it("reports a snapshot cleanup failure without undoing the deletion", async () => {
    state.addSession("retained", state.getWorktrees()[0]!.id)
    client.rpc = () => ({
      removeSnapshot: mock(async () => {
        throw new Error("checkpoint cleanup failed")
      }),
    })
    const notify = mock(host.notify)
    host.notify = notify

    await deleteWorktree()
    await new Promise((resolve) => setImmediate(resolve))

    expect(notify).toHaveBeenCalledWith(
      "The worktree was deleted, but its checkpoint data could not be removed. Conversation history is preserved.",
    )
    expect(state.getWorktrees()).toHaveLength(0)
  })

  it("does not report a failure when the worktree had no checkpoint data", async () => {
    client.rpc = () => ({ removeSnapshot: mock(async () => ({ removed: false })) })
    const notify = mock(host.notify)
    host.notify = notify

    await deleteWorktree()
    await new Promise((resolve) => setImmediate(resolve))

    expect(notify).not.toHaveBeenCalled()
    expect(state.getWorktrees()).toHaveLength(0)
  })

  it("completes the deletion and reports when session relocation fails", async () => {
    const retained = state.addSession("retained", state.getWorktrees()[0]!.id)
    client.session.list.mockResolvedValue({ data: [retained] })
    client.session.move.mockRejectedValue(new Error("move failed"))

    await deleteWorktree()

    expect(calls).toContain("disk")
    expect(calls).not.toContain("post:error")
    expect(calls).toContain("post:agentManager.worktreeDeleted")
    expect(calls).toContain(
      "notify:The worktree was deleted, but some conversations could not be moved to Local. Conversation history is preserved.",
    )
    expect(state.getWorktrees()).toHaveLength(0)
  })

  it("binds only a new tab to one established Swarm and restores context without assignment", async () => {
    const tree = checkout().worktree
    const owner = state.addSession("ses_owner", tree.id)
    const other = state.addSession("ses_other", tree.id)
    const source = () => tabSwarm(tree.id, state.getWorktrees(), state.getSessions(), state.getFreed())
    const worker = (parent: string) => {
      const child = state.addWorktree({ branch: parent, path: path.join(root, parent), parentBranch: "main" })
      const session = state.addSession(`${parent}_worker`, child.id, parent)
      state.ownWorktree(child.id, session.id)
      return child
    }
    client.session.get.mockResolvedValue({ id: owner.id, time: {}, location: { directory: worktree } })
    const create = async (id?: string) => {
      await addSessionToLifecycleWorktree(ctx, host, tree.id, undefined, id)
      return client.session.create.mock.calls.at(-1)?.[0].metadata
    }
    // Neither a private planning session nor a local guest establishes a Swarm.
    state.addSession("guest", tree.id, other.id)
    expect(source()).toBeUndefined()
    expect(await create(owner.id)).not.toHaveProperty("kilocode.swarmTab")
    const child = worker(owner.id)
    expect(source()).toBe(owner.id)
    expect(tabSwarm(child.id, state.getWorktrees(), state.getSessions(), [])).toBeUndefined()
    expect((await create())[KiloAgentManagerRpc.SWARM_TAB_METADATA_KEY]).toBeUndefined()
    client.session.create.mockResolvedValueOnce({ id: "ses_shared" })
    expect(await create(source())).toEqual({
      "kilocode.platform": "agent-manager",
      [KiloAgentManagerRpc.SWARM_TAB_METADATA_KEY]: { sessionID: owner.id, directory: worktree },
    })
    expect(client.session.synthetic).not.toHaveBeenCalled()
    expect(client.session.interrupt).not.toHaveBeenCalled()
    await addSessionToLifecycleWorktree(ctx, host, tree.id, other.id, owner.id)
    expect(other.sharedSessionId).toBeUndefined()
    worker(other.id)
    expect(source()).toBeUndefined()
    expect((await create(owner.id))[KiloAgentManagerRpc.SWARM_TAB_METADATA_KEY]).toBeUndefined()
    await state.flush()
    const saved = new WorktreeStateManager(root, () => undefined)
    await saved.load()
    const tab = saved.getSession("ses_shared")!
    expect(tab.sharedSessionId).toBe(owner.id)
    expect(tab.parentSessionId).toBeUndefined()
    expect(ownedLink(saved, tab)).toBeUndefined()
    expect(eligibleParent(tab)).toBe(false)
    expect(eligibleParent(saved.getSession(other.id)!)).toBe(true)
    expect(saved.getWorktree(tree.id)?.ownerSessionId).toBeUndefined()
  })

  it("adds an existing session to the worktree it runs in", async () => {
    const id = state.getWorktrees()[0]!.id

    await addSessionToLifecycleWorktree(ctx, host, id, "existing")

    expect(state.getSession("existing")?.worktreeId).toBe(id)
    expect(calls).toContain("post:agentManager.sessionAdded")
  })

  it("files a session under the other worktree that runs it instead of the requested one", async () => {
    const owner = state.getWorktrees()[0]!.id
    const requested = state.addWorktree({ branch: "other", path: path.join(root, "other"), parentBranch: "main" }).id
    fs.mkdirSync(path.join(root, "other"))
    client.session.get.mockResolvedValue({ id: "elsewhere", location: { directory: worktree } })

    await addSessionToLifecycleWorktree(ctx, host, requested, "elsewhere")

    expect(state.getSession("elsewhere")?.worktreeId).toBe(owner)
    expect(calls).toContain("post:agentManager.sessionAdded")
  })

  it("files a promoted session under the new worktree once the server moved it", async () => {
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const wt = state.getWorktrees()[0]!
    host.createOnDisk = async () => ({ worktree: wt, result: { path: worktree, branch: wt.branch } }) as never
    state.addSession("promoted", null)
    await promoteLifecycleSession(ctx, host, "promoted")

    expect(client.session.move).toHaveBeenCalledWith({ sessionID: "promoted", directory: worktree })
    expect(state.getSession("promoted")?.worktreeId).toBe(wt.id)
    expect(client.session.synthetic).toHaveBeenCalled()
  })

  it("stops a promoted session and files it only once the move landed, without starting a reply", async () => {
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const wt = state.getWorktrees()[0]!
    host.createOnDisk = async () => ({ worktree: wt, result: { path: worktree, branch: wt.branch } }) as never
    state.addSession("promoted", null)
    const moved = { done: false }
    client.session.move.mockImplementation(async ({ sessionID }: { sessionID: string }) => {
      calls.push(`move:${sessionID}`)
      moved.done = true
    })
    client.session.get.mockImplementation(async ({ sessionID }: { sessionID: string }) => {
      calls.push(`get:${state.getSession(sessionID)?.worktreeId ?? "local"}`)
      return { id: sessionID, location: { directory: moved.done ? worktree : root } }
    })

    await promoteLifecycleSession(ctx, host, "promoted")

    expect(calls).toContain("abort:promoted")
    expect(calls.indexOf("abort:promoted")).toBeLessThan(calls.indexOf("move:promoted"))
    // The session stays in Local until the server reports the worktree directory.
    expect(calls.filter((call) => call.startsWith("get:"))).toEqual(["get:local", "get:local"])
    expect(state.getSession("promoted")?.worktreeId).toBe(wt.id)
    expect(client.session.synthetic).toHaveBeenCalledWith(expect.objectContaining({ resume: false }))
  })

  it("keeps a promoted session in Local when the server cannot move it", async () => {
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const wt = state.getWorktrees()[0]!
    host.createOnDisk = async () => ({ worktree: wt, result: { path: worktree, branch: wt.branch } }) as never
    host.notifyReady = mock(() => undefined)
    state.addSession("promoted", null)
    client.session.move.mockRejectedValue(new Error("move failed"))

    await promoteLifecycleSession(ctx, host, "promoted")

    expect(state.getSession("promoted")?.worktreeId).toBeNull()
    expect(calls).toContain("post:agentManager.worktreeSetup")
    expect(host.notifyReady).not.toHaveBeenCalled()
    // The worktree created for the promotion is removed again.
    expect(calls).toContain("disk")
    expect(state.getWorktree(wt.id)).toBeUndefined()
  })

  it("keeps the new worktree and reports the queued move instead of failing", async () => {
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const wt = state.getWorktrees()[0]!
    host.createOnDisk = async () => ({ worktree: wt, result: { path: worktree, branch: wt.branch } }) as never
    host.notifyReady = mock(() => undefined)
    const post = mock(host.post)
    host.post = post
    state.addSession("promoted", null)
    // The server queued the move, but the session still runs in the root when the deadline passes.
    client.session.get.mockResolvedValue({ id: "promoted", location: { directory: root } })
    client.session.active.mockImplementation(async () => {
      setSystemTime(new Date(Date.now() + 60_000))
      return { promoted: { type: "running" } }
    })

    try {
      await promoteLifecycleSession(ctx, host, "promoted")
    } finally {
      setSystemTime()
    }

    expect(calls).toContain("move:promoted")
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "agentManager.worktreeSetup",
        status: "ready",
        worktreeId: wt.id,
        message: expect.stringContaining("moves here when its current step finishes"),
      }),
    )
    expect(calls).toContain("push")
    expect(calls).not.toContain("disk")
    expect(state.getWorktree(wt.id)).toBeDefined()
    expect(state.getSession("promoted")?.worktreeId).toBeNull()
    expect(host.notifyReady).not.toHaveBeenCalled()
  })

  it("clears the setup state when the promoted session was closed before it could be filed", async () => {
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const wt = state.getWorktrees()[0]!
    host.createOnDisk = async () => ({ worktree: wt, result: { path: worktree, branch: wt.branch } }) as never
    host.notifyReady = mock(() => undefined)
    const post = mock(host.post)
    host.post = post
    state.addSession("promoted", null)
    state.closeSession("promoted", null)

    await promoteLifecycleSession(ctx, host, "promoted")

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "agentManager.worktreeSetup",
        status: "ready",
        projectId: ctx.id,
        worktreeId: wt.id,
      }),
    )
    expect(host.notifyReady).not.toHaveBeenCalled()
    expect(calls).toContain("move:promoted")
    expect(calls).not.toContain("disk")
    expect(state.getWorktree(wt.id)).toBeDefined()
  })

  it("files a promoted session whose move has not settled, without admitting the handoff note", async () => {
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const wt = state.getWorktrees()[0]!
    host.createOnDisk = async () => ({ worktree: wt, result: { path: worktree, branch: wt.branch } }) as never
    state.addSession("promoted", null)
    // The server already runs the session in the worktree, but its drain did not end before the deadline.
    client.session.active.mockImplementation(async () => {
      setSystemTime(new Date(Date.now() + 60_000))
      return { promoted: { type: "running" } }
    })

    try {
      await promoteLifecycleSession(ctx, host, "promoted")
    } finally {
      setSystemTime()
    }

    expect(state.getSession("promoted")?.worktreeId).toBe(wt.id)
    expect(client.session.synthetic).not.toHaveBeenCalled()
  })

  it("keeps the requested worktree for a session in a directory outside the project", async () => {
    const id = state.getWorktrees()[0]!.id
    client.session.get.mockResolvedValue({
      id: "outside",
      location: { directory: path.join(os.tmpdir(), "elsewhere") },
    })

    await addSessionToLifecycleWorktree(ctx, host, id, "outside")

    expect(state.getSession("outside")?.worktreeId).toBe(id)
  })

  it("files a session that runs in the project root under Local", async () => {
    const id = state.getWorktrees()[0]!.id
    state.addSession("elsewhere", null)
    client.session.get.mockResolvedValue({ id: "elsewhere", location: { directory: root } })

    await addSessionToLifecycleWorktree(ctx, host, id, "elsewhere")

    expect(state.getSession("elsewhere")?.worktreeId).toBeNull()
    expect(calls).toContain("post:agentManager.sessionAdded")
  })
})
