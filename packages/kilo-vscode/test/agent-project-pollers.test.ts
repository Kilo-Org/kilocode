import { describe, it, expect } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { restoreSupervision } from "../src/agent-manager/coordination/setup"
import { ProjectPollers, type PollerPair, type StatsOutMessage } from "../src/agent-manager/project/pollers"
import { ProjectContexts } from "../src/agent-manager/project/contexts"
import type { StoredProject } from "../src/agent-manager/project/registry"
import { canonicalizePath, projectIdFor } from "../src/agent-manager/project/paths"
import type { GitOps } from "../src/agent-manager/GitOps"
import type { PRStatus } from "../src/agent-manager/types"
import { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"

const WORKSPACE = "/repo/main"
const PINNED = projectIdFor(canonicalizePath(WORKSPACE))

function stored(id: string): StoredProject {
  return { id, root: `/repo/${id}`, order: 1, addedAt: new Date().toISOString() }
}

function setup(projects: StoredProject[], worktrees: { ownerSessionId?: string }[] = []) {
  const contexts = new ProjectContexts({
    workspaceRoot: () => WORKSPACE,
    registry: {
      list: () => projects,
      get: (id) => projects.find((p) => p.id === id),
    },
    deps: {
      log: () => {},
      exists: () => true,
      state: () => ({ getWorktrees: () => worktrees, flush: async () => {} }) as unknown as WorktreeStateManager,
    } as never,
  })
  return contexts
}

/** Expand a project and mark its state as initialized (as initExpanded would). */
function expand(contexts: ProjectContexts, id: string, ready = true): void {
  contexts.expand(id)
  if (ready) contexts.get(id)?.stateManager()
}

interface FakePair {
  refreshes: string[]
  pair: PollerPair
  enabled: { stats: boolean; pr: boolean }
  visible: { stats: boolean; pr: boolean }
  stopped: { stats: boolean; pr: boolean }
}

function fakes() {
  const posted: StatsOutMessage[] = []
  const made = new Map<string, FakePair>()
  const create = (ctx: { id: string }): PollerPair => {
    const prs = new Map<string, PRStatus>()
    const rec: FakePair = {
      refreshes: [],
      pair: {
        stats: {
          skipWorktree: () => {},
          unskipWorktree: () => {},
          revive: (id) => rec.refreshes.push(`stats:${id}`),
          snapshot: async () => ({ worktrees: [] }),
          setEnabled: (v) => (rec.enabled.stats = v),
          setVisible: (v) => (rec.visible.stats = v),
          stop: () => (rec.stopped.stats = true),
        },
        pr: {
          snapshot: () => prs,
          remove: () => {},
          poller: {
            refreshAll: () => rec.refreshes.push("all"),
            refresh: (id) => rec.refreshes.push(`pr:${id}`),
            refreshChild: async (id) => {
              rec.refreshes.push(`child:${id}`)
            },
            refreshPRs: async () => new Map(),
            setEnabled: (v) => (rec.enabled.pr = v),
            setVisible: (v) => (rec.visible.pr = v),
            stop: () => (rec.stopped.pr = true),
          },
        },
      },
      enabled: { stats: false, pr: false },
      visible: { stats: true, pr: true },
      stopped: { stats: false, pr: false },
    }
    made.set(ctx.id, rec)
    return rec.pair
  }
  const deps = {
    git: {} as GitOps,
    semaphore: undefined as never,
    localDiff: async () => [],
    post: (msg: StatsOutMessage) => posted.push(msg),
    openExternal: () => {},
    visible: () => true,
    log: () => {},
  }
  return { posted, made, create, deps }
}

describe("ProjectPollers", () => {
  it("does not restore disabled, already loaded, expanded or newly active projects", async () => {
    const root = await mkdtemp(join(tmpdir(), "supervision-"))
    try {
      const projects = ["expanded", "loaded", "switch", "missing", "large", "link"].map((id) => ({
        ...stored(id), root: join(root, id),
      }))
      const file = (id: string) => join(root, id, ".kilo2", "agent-manager.json")
      for (const project of projects) {
        await mkdir(join(project.root, ".kilo2"), { recursive: true })
        if (project.id === "missing") continue
        if (project.id === "link") await symlink(file("switch"), file("link"))
        else await writeFile(file(project.id), '{"worktrees":{"wt":{"ownerSessionId":"worker"}}}')
      }
      await truncate(file("large"), 5 * 1024 * 1024)
      const contexts = setup(projects)
      contexts.expand("expanded")
      contexts.resolve("loaded")?.stateManager()
      const initialized: string[] = []
      const source = { contexts, panel: {}, updates: {}, initExpanded: (ctx: { id: string }) => initialized.push(ctx.id) }
      await restoreSupervision({ ...source, panel: undefined })
      await restoreSupervision({ ...source, updates: undefined })
      const restoring = restoreSupervision(source)
      contexts.activate("switch")
      await restoring
      expect(initialized).toEqual([])
      await contexts.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("restores only collapsed projects with saved workers without expanding them", async () => {
    const root = await mkdtemp(join(tmpdir(), "supervision-"))
    try {
      const projects = ["owned", "ordinary"].map((id) => ({ ...stored(id), root: join(root, id) }))
      for (const project of projects) {
        const state = new WorktreeStateManager(project.root, () => {})
        const wt = state.addWorktree({ path: join(project.root, "wt"), branch: "api", parentBranch: "main" })
        if (project.id === "owned") {
          state.addSession("parent", null)
          state.addSession("child", wt.id, "parent")
          state.ownWorktree(wt.id, "child")
        }
        await state.flush()
      }
      const contexts = setup(projects)
      const initialized: string[] = []
      await restoreSupervision({
        contexts,
        panel: {},
        updates: {},
        initExpanded: (ctx) => initialized.push(ctx.id),
      })
      expect(initialized).toEqual(["owned"])
      expect(contexts.isExpanded("owned")).toBe(false)
      expect(contexts.active()?.id).toBe(PINNED)
      await contexts.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("starts pollers for an expanded background project", () => {
    const extra = stored("prj-extra")
    const contexts = setup([extra])
    expand(contexts, "prj-extra")
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    const rec = made.get("prj-extra")
    expect(rec).toBeDefined()
    expect(rec!.enabled).toEqual({ stats: true, pr: true })
  })

  it("does not start pollers for the active project", () => {
    const contexts = setup([])
    contexts.active()
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    expect(made.has(PINNED)).toBe(false)
  })

  it("stops pollers when a project is collapsed", () => {
    const extra = stored("prj-extra")
    const contexts = setup([extra])
    expand(contexts, "prj-extra")
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    contexts.collapse("prj-extra")
    pollers.sync(contexts)
    const rec = made.get("prj-extra")
    expect(rec!.stopped).toEqual({ stats: true, pr: true })
  })

  it("stops pollers when a project is removed", () => {
    const extra = stored("prj-extra")
    const contexts = setup([extra])
    expand(contexts, "prj-extra")
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    contexts.remove("prj-extra")
    pollers.sync(contexts)
    expect(made.get("prj-extra")!.stopped.stats).toBe(true)
  })

  it("keeps collapsed workers on their own PR bridge until release, even across project switches", async () => {
    const workers = [{ ownerSessionId: "ses_worker" }]
    const contexts = setup([stored("extra")], workers)
    expand(contexts, "extra")
    contexts.active()?.stateManager()
    const { made, create, deps } = fakes()
    const foreground = create({ id: "foreground" })
    const pollers = new ProjectPollers({
      ...deps,
      supervising: () => true,
      active: (id) => contexts.isActive(id) ? foreground : undefined,
    }, create)
    pollers.sync(contexts)
    const background = made.get("extra")!
    contexts.collapse("extra")
    pollers.sync(contexts)
    expect(background.enabled).toEqual({ stats: false, pr: true })
    expect(pollers.get("extra")).toBe(background.pair)
    expect(pollers.get(PINNED)).toBe(foreground)
    expect(pollers.prs("extra")).toBe(background.pair.pr.snapshot())
    await pollers.refreshChild("extra", "wt")
    background.pair.pr.poller.refreshPRs = async () => new Map([["wt", null]])
    expect(await pollers.refreshPRs("extra", ["wt"])).toEqual(new Map([["wt", null]]))
    contexts.expand("extra")
    pollers.sync(contexts)
    pollers.sync(contexts)
    pollers.revive("extra", "wt")
    expect(background.refreshes).toEqual(["child:wt", "all", "stats:wt", "pr:wt"])
    expect(made.get("foreground")!.refreshes).toEqual([])
    contexts.collapse("extra")
    contexts.activate("extra")
    pollers.sync(contexts)
    expect(background.stopped.pr).toBe(true)
    expect(pollers.get("extra")).toBe(foreground)
    expect(pollers.prs("extra")).toBe(foreground.pr.snapshot())
    await pollers.refreshChild("extra", "wt")
    expect(made.get("foreground")!.refreshes).toEqual(["child:wt"])
    expect((await pollers.refreshPRs("extra", ["wt"])).has("wt")).toBe(false)
    expect(pollers.get(PINNED)).toBe(made.get(PINNED)!.pair)
    contexts.activate(PINNED)
    pollers.sync(contexts)
    expect(pollers.get("extra")).toBe(made.get("extra")!.pair)
    workers.pop()
    pollers.sync(contexts)
    expect(pollers.get("extra")).toBeUndefined()
    expect(made.get("extra")!.stopped.pr).toBe(true)
    pollers.dispose()
  })

  it("skips projects whose state is not initialized yet", () => {
    const extra = stored("prj-extra")
    const contexts = setup([extra])
    expand(contexts, "prj-extra", false)
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    expect(made.has("prj-extra")).toBe(false)
  })

  it("does not duplicate pollers on repeated syncs", () => {
    const extra = stored("prj-extra")
    const contexts = setup([extra])
    expand(contexts, "prj-extra")
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    pollers.sync(contexts)
    expect(made.size).toBe(1)
  })

  it("stops pollers for a background project that becomes active", () => {
    const extra = stored("prj-extra")
    const contexts = setup([extra])
    expand(contexts, "prj-extra")
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    contexts.activate("prj-extra")
    pollers.sync(contexts)
    expect(made.get("prj-extra")!.stopped.stats).toBe(true)
  })

  it("disposes all pollers", () => {
    const extra = stored("prj-extra")
    const contexts = setup([extra])
    expand(contexts, "prj-extra")
    const { made, create, deps } = fakes()
    const pollers = new ProjectPollers(deps, (ctx) => create(ctx))
    pollers.sync(contexts)
    pollers.dispose()
    expect(made.get("prj-extra")!.stopped).toEqual({ stats: true, pr: true })
  })
})

/** Poller pair that exposes the injected deps so a test can emit like a real poller. */
function recorder() {
  const posted: StatsOutMessage[] = []
  const emit = new Map<string, (msg: StatsOutMessage) => void>()
  const replayed: string[] = []
  const create = (ctx: { id: string }, injected: { post: (msg: StatsOutMessage) => void }): PollerPair => {
    emit.set(ctx.id, injected.post)
    const pair = fakes().create(ctx)
    return {
      stats: pair.stats,
      pr: {
        ...pair.pr,
        replay: () => replayed.push(ctx.id),
      },
    }
  }
  const deps = {
    git: {} as GitOps,
    semaphore: undefined as never,
    post: (msg: StatsOutMessage) => posted.push(msg),
    openExternal: () => {},
    visible: () => true,
    log: () => {},
  }
  return { posted, emit, replayed, create, deps }
}

const LOCAL: StatsOutMessage = {
  type: "agentManager.localStats",
  projectId: "prj-extra",
  stats: { branch: "main", files: 0, additions: 0, deletions: 0, ahead: 0, behind: 0 } as never,
}

describe("ProjectPollers.replay", () => {
  /**
   * Regression: a background poller only emits on change, so a webview that
   * mounts or reloads after the emit would keep its stats placeholders forever.
   */
  it("re-posts the latest stats for a background project", () => {
    const contexts = setup([stored("prj-extra")])
    expand(contexts, "prj-extra")
    const rec = recorder()
    const pollers = new ProjectPollers(rec.deps as never, rec.create as never)
    pollers.sync(contexts)
    rec.emit.get("prj-extra")!(LOCAL)
    expect(rec.posted).toHaveLength(1)
    pollers.replay()
    expect(rec.posted).toHaveLength(2)
    expect(rec.posted[1]).toBe(LOCAL)
    expect(rec.replayed).toEqual(["prj-extra"])
  })

  it("posts nothing for a project that has not emitted yet", () => {
    const contexts = setup([stored("prj-extra")])
    expand(contexts, "prj-extra")
    const rec = recorder()
    const pollers = new ProjectPollers(rec.deps as never, rec.create as never)
    pollers.sync(contexts)
    pollers.replay()
    expect(rec.posted).toEqual([])
  })

  it("drops cached stats for a collapsed project", () => {
    const contexts = setup([stored("prj-extra")])
    expand(contexts, "prj-extra")
    const rec = recorder()
    const pollers = new ProjectPollers(rec.deps as never, rec.create as never)
    pollers.sync(contexts)
    rec.emit.get("prj-extra")!(LOCAL)
    contexts.collapse("prj-extra")
    pollers.sync(contexts)
    pollers.replay()
    expect(rec.posted).toHaveLength(1)
  })
})
