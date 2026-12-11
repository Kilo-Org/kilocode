import { describe, it, expect } from "bun:test"
import { handleProjectMessage, type ProjectMessageDeps } from "../src/agent-manager/project/messages"
import { canOptimisticTarget, createSelectionController } from "../webview-ui/agent-manager/project/selection"
import type { ProjectContext, ProjectInitResult } from "../src/agent-manager/project/context"
import { ProjectContexts } from "../src/agent-manager/project/contexts"
import { canonicalizePath, projectIdFor } from "../src/agent-manager/project/paths"
import type { AgentManagerInMessage } from "../src/agent-manager/types"
import type { StoredProject } from "../src/agent-manager/project/registry"
import type { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"

const WORKSPACE = "/repo/main"
const PINNED = projectIdFor(canonicalizePath(WORKSPACE))

function stored(id: string): StoredProject {
  return { id, root: `/repo/${id}`, order: 1, addedAt: new Date().toISOString() }
}

function fakeState(persisted?: { current?: unknown }) {
  const store = persisted ?? {}
  return {
    getWorktree: (id: string) => (id === "wt1" ? { path: "/repo/prj-extra/wt1" } : undefined),
    getSession: (id: string) => (id === "sess1" ? {} : undefined),
    moveSession: () => {},
    getActiveTarget: () => store.current,
    setActiveTarget: (target: unknown) => {
      store.current = target
    },
  } as unknown as WorktreeStateManager
}

function setup(
  opts: {
    workspace?: string
    ready?: (ctx: ProjectContext) => Promise<ProjectInitResult>
    state?: () => WorktreeStateManager
  } = {},
) {
  const extra = "prj-extra"
  const projects = [stored(extra)]
  const registry = {
    list: () => projects,
    get: (id: string) => projects.find((p) => p.id === id),
  }
  const contexts = new ProjectContexts({
    workspaceRoot: () => opts.workspace ?? WORKSPACE,
    registry,
    deps: {
      log: () => {},
      exists: () => true,
      state: opts.state ?? (() => fakeState()),
    },
  })
  const calls = {
    activate: [] as string[],
    expand: [] as string[],
    push: 0,
    error: [] as string[],
    selected: [] as string[],
    ready: [] as string[],
  }
  const readyImpl =
    opts.ready ??
    (async (ctx: ProjectContext) => {
      calls.ready.push(ctx.id)
      return ctx.ensureReady(async () => {
        ctx.stateManager()
        return { ok: true, refsFixed: 0 }
      })
    })
  const deps: ProjectMessageDeps = {
    registry: registry as never,
    contexts,
    pickFolder: async () => undefined,
    onboarding: {
      input: async () => undefined,
      confirm: async () => false,
      cloneRepository: async () => undefined,
      isTrusted: () => true,
      notify: () => {},
    },
    activate: (ctx) => calls.activate.push(ctx.id),
    expand: (ctx) => calls.expand.push(ctx.id),
    push: () => calls.push++,
    error: (message) => calls.error.push(message),
    outsideProject: (directory) => calls.error.push(directory),
    ready: readyImpl,
    selected: (target) => calls.selected.push(target.kind === "local" ? target.projectId : target.kind),
    post: () => {},
    openSettings: () => {},
    log: () => {},
  }
  return { contexts, deps, calls, extra }
}

function activateMsg(projectId: string, extra: Record<string, unknown> = {}): AgentManagerInMessage {
  return {
    type: "agentManager.activateSelection",
    target: { projectId, kind: "local", ...extra },
  } as unknown as AgentManagerInMessage
}

describe("activateSelection — cross-project selection", () => {
  it("acknowledges a ready cross-project local selection without re-running completed initialization", async () => {
    const { contexts, deps, calls, extra } = setup()
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    expect(ctx.lifecycle).toBe("ready")

    calls.ready = []
    await handleProjectMessage(activateMsg(extra), deps)

    expect(contexts.active()?.id).toBe(extra)
    expect(calls.activate).toEqual([extra])
    expect(calls.ready).toEqual([extra])
    expect(calls.selected).toEqual([extra])
    expect(calls.error).toEqual([])
  })

  it("waits for readiness on a cold (never-initialized) selection", async () => {
    const { contexts, deps, calls, extra } = setup()
    expect(contexts.get(extra)).toBeUndefined()

    await handleProjectMessage(activateMsg(extra), deps)

    expect(contexts.get(extra)?.lifecycle).toBe("ready")
    expect(contexts.active()?.id).toBe(extra)
    expect(calls.ready).toEqual([extra])
    expect(calls.activate).toEqual([extra])
    expect(calls.selected).toEqual([extra])
  })

  it.each([true, false])("ignores a superseded selection when readiness completes with ok=%s", async (ok) => {
    const gate = Promise.withResolvers<void>()
    const { contexts, deps, calls, extra } = setup({
      ready: (ctx) =>
        ctx.ensureReady(async () => {
          ctx.stateManager()
          if (!ctx.pinned) await gate.promise
          return { ok: ctx.pinned || ok, refsFixed: 0 }
        }),
    })

    const pending = handleProjectMessage(activateMsg(extra), deps)
    await handleProjectMessage(activateMsg(PINNED, { kind: "worktree", worktreeId: "wt1" }), deps)
    expect(calls.selected).toEqual(["worktree"])

    gate.resolve()
    await pending

    expect(contexts.active()?.id).toBe(PINNED)
    expect(calls.selected).toEqual(["worktree"])
    expect(contexts.get(extra)?.peekState()?.getActiveTarget()).toBeUndefined()
    expect(calls.error).toEqual([])
  })

  it("keeps a pending selection when a newer click targets an unavailable project", async () => {
    const gate = Promise.withResolvers<void>()
    const { contexts, deps, calls, extra } = setup({
      ready: (ctx) =>
        ctx.ensureReady(async () => {
          ctx.stateManager()
          if (!ctx.pinned) await gate.promise
          return { ok: true, refsFixed: 0 }
        }),
    })

    const pending = handleProjectMessage(activateMsg(extra), deps)
    await handleProjectMessage(activateMsg("prj-missing"), deps)
    expect(calls.selected).toEqual([])
    expect(calls.error.length).toBe(1)

    gate.resolve()
    await pending

    expect(contexts.active()?.id).toBe(extra)
    expect(calls.selected).toEqual([extra])
  })

  it("falls back to local without an error toast when the target is gone", async () => {
    const { contexts, deps, calls, extra } = setup()
    contexts.activate(PINNED)
    expect(contexts.active()?.id).toBe(PINNED)

    await handleProjectMessage(activateMsg(extra, { kind: "worktree", worktreeId: "missing" }), deps)

    // A stale target is not actionable, so the selection lands on the
    // project's local context instead of surfacing an error.
    expect(contexts.active()?.id).toBe(extra)
    expect(calls.activate).toEqual([extra])
    expect(calls.selected).toEqual([extra])
    expect(calls.error).toEqual([])
  })

  it("does not re-run initialization for an already-ready context", async () => {
    const { contexts, deps, extra } = setup()
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    expect(ctx.lifecycle).toBe("ready")

    const readyCalls: string[] = []
    deps.ready = async (c) => {
      readyCalls.push(c.id)
      return { ok: true, refsFixed: 0, current: true }
    }

    await handleProjectMessage(activateMsg(extra), deps)
    await handleProjectMessage(activateMsg(extra), deps)

    expect(readyCalls).toEqual([extra, extra])
    const initField = (ctx as unknown as { init?: unknown }).init
    expect(initField).toBeUndefined()
  })

  it("does not reset project services when selecting within the active project", async () => {
    const { contexts, deps, calls, extra } = setup()
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    contexts.activate(extra)

    await handleProjectMessage(activateMsg(extra, { kind: "worktree", worktreeId: "wt1" }), deps)

    expect(contexts.active()?.id).toBe(extra)
    expect(calls.activate).toEqual([])
    expect(calls.selected).toEqual(["worktree"])
    expect(calls.error).toEqual([])
  })

  it("pushes moved-session state before acknowledging local activation", async () => {
    const { contexts, deps, calls, extra } = setup()
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    contexts.activate(extra)

    const order: string[] = []
    deps.push = () => order.push("projects")
    deps.pushState = () => order.push("state")
    deps.selected = () => order.push("selected")

    await handleProjectMessage(
      { type: "agentManager.openSessionLocally", projectId: extra, sessionId: "sess1" } as never,
      deps,
    )

    expect(order).toEqual(["state", "projects", "selected"])
    expect(calls.error).toEqual([])
  })

  it("keeps the worktree filing and reports when the session cannot move locally", async () => {
    const moved: Array<[string, string | null]> = []
    const filing = {
      getWorktree: () => undefined,
      getSession: (id: string) => (id === "sess1" ? { id: "sess1", worktreeId: "wt1" } : undefined),
      moveSession: (id: string, worktreeId: string | null) => moved.push([id, worktreeId]),
    } as unknown as WorktreeStateManager
    const { contexts, deps, calls, extra } = setup({ state: () => filing })
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    contexts.activate(extra)
    deps.routeSession = async () => "failed"
    let pushed = 0
    deps.pushState = () => pushed++

    await handleProjectMessage(
      { type: "agentManager.openSessionLocally", projectId: extra, sessionId: "sess1" } as never,
      deps,
    )

    expect(calls.error).toHaveLength(1)
    expect(moved).toEqual([])
    expect(pushed).toBe(1)
    expect(calls.selected).toEqual([])
  })

  it("reports a queued move as pending without changing the worktree filing", async () => {
    const moved: Array<[string, string | null]> = []
    const filing = {
      getWorktree: () => undefined,
      getSession: (id: string) => (id === "sess1" ? { id: "sess1", worktreeId: "wt1" } : undefined),
      moveSession: (id: string, worktreeId: string | null) => moved.push([id, worktreeId]),
      getActiveTarget: () => undefined,
      setActiveTarget: () => {},
    } as unknown as WorktreeStateManager
    const { contexts, deps, calls, extra } = setup({ state: () => filing })
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    contexts.activate(extra)
    deps.routeSession = async () => "queued"
    const notices: string[] = []
    deps.notify = (_kind, message) => notices.push(message)
    let pushed = 0
    deps.pushState = () => pushed++

    await handleProjectMessage(
      { type: "agentManager.openSessionLocally", projectId: extra, sessionId: "sess1" } as never,
      deps,
    )

    expect(calls.error).toEqual([])
    expect(moved).toEqual([])
    expect(pushed).toBe(1)
    expect(notices).toEqual(["The conversation will move to Local when its current step finishes."])
    // The session still runs in its worktree, so the click lands on Local until the move event files it there.
    expect(calls.selected).toEqual([extra])
  })

  it("restores the persisted target when the selection asks for it", async () => {
    const persisted = { current: undefined as unknown }
    const { contexts, deps, calls, extra } = setup({ state: () => fakeState(persisted) })
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    persisted.current = { projectId: extra, kind: "worktree", worktreeId: "wt1" }

    await handleProjectMessage(
      { type: "agentManager.activateSelection", target: { projectId: extra, kind: "local" }, restore: true } as never,
      deps,
    )

    expect(calls.selected).toEqual(["worktree"])
    expect(calls.error).toEqual([])
  })

  it("falls back to the requested target when the persisted one is gone", async () => {
    const persisted = { current: { projectId: "prj-extra", kind: "worktree", worktreeId: "missing" } as unknown }
    const { contexts, deps, calls, extra } = setup({ state: () => fakeState(persisted) })
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))

    await handleProjectMessage(
      { type: "agentManager.activateSelection", target: { projectId: extra, kind: "local" }, restore: true } as never,
      deps,
    )

    expect(calls.selected).toEqual([extra])
    expect(calls.error).toEqual([])
  })

  it("skips redundant project catalog pushes on same-project worktree switches and echoes seq", async () => {
    const { contexts, deps, calls, extra } = setup()
    const ctx = contexts.expand(extra)!
    ctx.stateManager()
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    contexts.activate(extra)

    const seqs: Array<number | undefined> = []
    deps.selected = (_target, seq) => seqs.push(seq)
    calls.push = 0

    await handleProjectMessage(
      {
        type: "agentManager.activateSelection",
        target: { projectId: extra, kind: "worktree", worktreeId: "wt1" },
        seq: 7,
      } as never,
      deps,
    )

    expect(calls.push).toBe(0)
    expect(calls.activate).toEqual([])
    expect(seqs).toEqual([7])
  })
})

describe("createSelectionController - optimistic same-project switching", () => {
  function setupController(opts: { activeId?: string; appliedId?: string; known?: Set<string> } = {}) {
    const activeId = opts.activeId ?? "prj-1"
    const appliedId = opts.appliedId ?? "prj-1"
    const known = opts.known ?? new Set(["wt-1", "wt-2"])
    const events: string[] = []
    const posted: Array<{ target: unknown; restore?: boolean; seq: number }> = []
    const ctl = createSelectionController({
      beforeActivate: () => events.push("before"),
      post: (msg) => {
        events.push(`post:${msg.seq}`)
        posted.push({ target: msg.target, restore: msg.restore, seq: msg.seq })
      },
      active: (id) => id === activeId,
      applied: (id) => id === appliedId,
      managed: () => [],
      canOptimistic: (target) => target.kind === "local" || (target.kind === "worktree" && known.has(target.worktreeId)),
      local: (pid) => events.push(`local:${pid}`),
      worktree: (_pid, id) => events.push(`wt:${id}`),
      focusLocal: (id) => events.push(`focusLocal:${id}`),
      managedSession: (wt, id) => events.push(`managed:${wt}:${id}`),
    })
    return { ctl, events, posted }
  }

  it("applies known same-project targets immediately after posting and skips matching ack", () => {
    const { ctl, events, posted } = setupController()
    const target = { projectId: "prj-1", kind: "worktree" as const, worktreeId: "wt-1" }

    ctl.activate(target)
    expect(events).toEqual(["before", "post:1", "wt:wt-1"])
    expect(posted).toHaveLength(1)

    // Matching host confirmation is a no-op so worktree selection never runs twice.
    expect(ctl.receive({ type: "agentManager.selectionActivated", target, seq: 1 } as never)).toBe(true)
    expect(events).toEqual(["before", "post:1", "wt:wt-1"])
  })

  it("reconciles when host falls back to local for a stale worktree", () => {
    const { ctl, events } = setupController()
    ctl.activate({ projectId: "prj-1", kind: "worktree", worktreeId: "wt-1" })
    expect(events).toEqual(["before", "post:1", "wt:wt-1"])

    ctl.receive({
      type: "agentManager.selectionActivated",
      target: { projectId: "prj-1", kind: "local" },
      seq: 1,
    } as never)
    expect(events).toEqual(["before", "post:1", "wt:wt-1", "local:prj-1"])
  })

  it("ignores stale out-of-order acknowledgements during rapid consecutive clicks", () => {
    const { ctl, events } = setupController()
    ctl.activate({ projectId: "prj-1", kind: "worktree", worktreeId: "wt-1" })
    ctl.activate({ projectId: "prj-1", kind: "worktree", worktreeId: "wt-2" })

    // Stale ack for seq 1 arrives after seq 2 was already applied optimistically.
    ctl.receive({
      type: "agentManager.selectionActivated",
      target: { projectId: "prj-1", kind: "worktree", worktreeId: "wt-1" },
      seq: 1,
    } as never)
    expect(events).toEqual(["before", "post:1", "wt:wt-1", "before", "post:2", "wt:wt-2"])

    // Matching ack for seq 2 is ignored cleanly.
    ctl.receive({
      type: "agentManager.selectionActivated",
      target: { projectId: "prj-1", kind: "worktree", worktreeId: "wt-2" },
      seq: 2,
    } as never)
    expect(events).toEqual(["before", "post:1", "wt:wt-1", "before", "post:2", "wt:wt-2"])
  })

  it("waits for host confirmation on cross-project switches and restore requests", () => {
    const { ctl, events } = setupController()
    ctl.activate({ projectId: "prj-2", kind: "local" })
    ctl.activate({ projectId: "prj-1", kind: "local" }, true)
    expect(events).toEqual(["before", "post:1", "before", "post:2"])

    ctl.receive({
      type: "agentManager.selectionActivated",
      target: { projectId: "prj-1", kind: "worktree", worktreeId: "wt-2" },
      seq: 2,
    } as never)
    expect(events).toEqual(["before", "post:1", "before", "post:2", "wt:wt-2"])
  })

  it("does not treat unfiled live sessions as optimistic so the host files them under their worktree first", () => {
    expect(canOptimisticTarget({ projectId: "prj-1", kind: "local" }, [], [])).toBe(true)
    expect(canOptimisticTarget({ projectId: "prj-1", kind: "worktree", worktreeId: "wt-1" }, [{ id: "wt-1" }], [])).toBe(
      true,
    )
    expect(canOptimisticTarget({ projectId: "prj-1", kind: "session", sessionId: "ses_unfiled" }, [], [])).toBe(false)
    expect(
      canOptimisticTarget({ projectId: "prj-1", kind: "session", sessionId: "ses_filed" }, [], [{ id: "ses_filed" }]),
    ).toBe(true)
  })
})
