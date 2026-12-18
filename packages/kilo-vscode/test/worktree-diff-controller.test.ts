import { describe, it, expect } from "bun:test"
import { WorktreeDiffController } from "../src/agent-manager/worktree-diff-controller"
import type { DiffSourceCatalog } from "../src/diff/sources/catalog"
import type { DiffSource } from "../src/diff/sources/types"
import type { PanelContext } from "../src/diff/context"
import type { DiffFile } from "../src/diff/types"
import type { GitOps } from "../src/agent-manager/GitOps"
import type { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"
import type { watchWorktreeDiff } from "../src/agent-manager/worktree-diff-watch"

// Records every PanelContext handed to catalog.build so tests can assert which
// base branch the active source was (re)built with. The controller, scope
// resolution, and SourceController lifecycle under test are all real.
// Contexts are worktree ids (the sidebar selection), not session ids.
type Opts = {
  fetch?: (n: number) => Promise<void>
  ready?: () => Promise<void> | undefined
  git?: GitOps
  trees?: Record<string, { id: string; path: string; parentBranch: string; remote: string; diffBase?: string }>
  diffs?: (id: string, ctx: PanelContext) => DiffFile[]
  revert?: () => Promise<{ ok: boolean; message: string }>
  watch?: typeof watchWorktreeDiff
  project?: () => string
}

function make(opts: Opts = {}) {
  const builds: { id: string; ctx: PanelContext }[] = []
  const posted: unknown[] = []
  let fetches = 0
  const trees = opts.trees ?? {
    w1: { id: "w1", path: "/wt", parentBranch: "main", remote: "origin" },
    w2: { id: "w2", path: "/wt-2", parentBranch: "main", remote: "origin" },
  }
  const catalog = {
    build: (id: string, ctx: PanelContext): DiffSource => {
      builds.push({ id, ctx })
      return {
        descriptor: { id, type: "workspace", group: "Git", capabilities: { revert: true, comments: true } },
        revert: opts.revert,
        async fetch() {
          await opts.fetch?.(++fetches)
          return { diffs: opts.diffs?.(id, ctx) ?? [] }
        },
      }
    },
  } as unknown as DiffSourceCatalog

  const state = {
    getSession: (id: string) => (id === "s1" ? { id: "s1", worktreeId: "w1", createdAt: "" } : undefined),
    getWorktree: (id: string) => trees[id],
    setDiffBase: (id: string, branch?: string) => {
      const tree = trees[id]
      if (tree) tree.diffBase = branch
    },
  } as unknown as WorktreeStateManager

  const controller = new WorktreeDiffController(
    {
      getState: () => state,
      getRoot: () => "/repo",
      getStateReady: opts.ready ?? (() => undefined),
      catalog,
      git: opts.git ?? ({} as GitOps),
      localDiffFile: async () => null,
      post: (message) => posted.push(message),
      log: () => {},
      projectId: opts.project,
    },
    opts.watch ?? (async () => {}),
  )
  return { controller, builds, posted }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (cond()) return
    await tick()
  }
  throw new Error("waitFor timed out")
}

function byType(items: unknown[], type: string) {
  return items.filter((item): item is { type: string } => {
    return typeof item === "object" && item !== null && (item as { type?: unknown }).type === type
  })
}

describe("WorktreeDiffController.setVisible", () => {
  it("reports a completed revert to the review that started it after switching projects", async () => {
    let project = "p"
    const result = Promise.withResolvers<{ ok: boolean; message: string }>()
    const { controller, posted } = make({ project: () => project, revert: () => result.promise })
    try {
      await controller.request("w1#branch")
      const reverting = controller.revert("w1#branch", "review.ts")
      project = "q"
      await controller.request("w1#branch")
      result.resolve({ ok: true, message: "Reverted" })
      await reverting
      expect(byType(posted, "agentManager.revertWorktreeFileResult").at(-1)).toMatchObject({
        projectId: "p",
        sessionId: "w1#branch",
        file: "review.ts",
        status: "success",
      })
    } finally {
      controller.stop()
    }
  })

  it("invalidates only the current project/worktree and reloads a hidden cache on reveal", async () => {
    let project = "a"
    let fetches = 0
    const watchers: { dir: string; signal: AbortSignal; invalidate: () => void }[] = []
    const { controller, posted } = make({
      project: () => project,
      watch: async (_git, dir, signal, invalidate) => {
        watchers.push({ dir, signal, invalidate })
      },
      fetch: async () => {
        fetches++
      },
      diffs: () => [{ file: `file-${fetches}`, before: "", after: "", additions: 1, deletions: 0 }],
    })
    try {
      controller.start("w1#branch")
      await waitFor(() => fetches === 1)
      expect(watchers[0]?.dir).toBe("/wt")
      watchers[0]?.invalidate()
      await waitFor(() => fetches === 2)

      await controller.setVisible(false)
      watchers[0]?.invalidate()
      await tick()
      expect(fetches).toBe(2)
      await controller.setVisible(true)
      expect(fetches).toBe(3)

      project = "b"
      watchers[0]?.invalidate()
      await tick()
      expect(fetches).toBe(3)
      controller.start("w2#unstaged")
      await waitFor(() => fetches === 4)
      expect(watchers[0]?.signal.aborted).toBe(true)
      expect(watchers[1]?.dir).toBe("/wt-2")
      watchers[0]?.invalidate()
      await tick()
      expect(fetches).toBe(4)
      expect(byType(posted, "agentManager.worktreeDiff").at(-1)).toMatchObject({
        projectId: "b",
        sessionId: "w2#unstaged",
      })
    } finally {
      controller.stop()
    }
    expect(watchers[1]?.signal.aborted).toBe(true)
  })

  it("defers hidden watches and resumes the latest base when shown", async () => {
    let fetches = 0
    const { controller, builds } = make({
      fetch: async () => {
        fetches++
      },
    })
    try {
      await controller.setVisible(false)
      controller.start("w1#branch")
      await waitFor(() => builds.length === 1)
      expect(fetches).toBe(0)
      await controller.setBase("w1#branch", "feature-x")
      expect(fetches).toBe(0)
      await controller.setVisible(true)
      expect(fetches).toBe(1)
      expect(builds.at(-1)?.ctx.baseBranch).toBe("feature-x")
      await controller.setVisible(false)
      await controller.request("w1#branch")
      expect(fetches).toBe(1)
      await controller.setVisible(true)
      expect(fetches).toBe(2)
    } finally {
      controller.stop()
    }
  })
})

describe("WorktreeDiffController.setBase", () => {
  it("rebuilds the active source against the overridden base branch", async () => {
    const { controller, builds, posted } = make()
    const resets = () => byType(posted, "agentManager.worktreeDiffLoading").filter((msg) => Object.hasOwn(msg, "reset"))
    controller.start("w1#branch")
    await waitFor(() => builds.length === 1)
    expect(builds[0]!.ctx.dir).toBe("/wt")
    expect(builds[0]!.ctx.baseBranch).toBe("origin/main")

    await controller.setBase("w1#branch", "feature-x")
    expect(builds.length).toBe(2)
    expect(builds[1]!.ctx.dir).toBe("/wt")
    expect(builds[1]!.ctx.baseBranch).toBe("feature-x")

    // Clearing the override falls back to the recorded parent ref.
    await controller.setBase("w1#branch", undefined)
    expect(builds.length).toBe(3)
    expect(builds[2]!.ctx.baseBranch).toBe("origin/main")
    expect(resets()).toHaveLength(3)
    await controller.request("w1#branch")
    expect(resets()).toHaveLength(3)
    await controller.requestFile("w2#branch", "a.ts")
    expect(byType(posted, "agentManager.worktreeDiffFile")).toHaveLength(0)

    controller.stop()
  })

  it("stores the override without rebuilding when the context isn't active", async () => {
    const { controller, builds } = make()

    await controller.setBase("w1#branch", "feature-x")
    expect(builds.length).toBe(0)

    // The next activation of that context resolves the stored override.
    controller.start("w1#branch")
    await waitFor(() => builds.length === 1)
    expect(builds[0]!.ctx.baseBranch).toBe("feature-x")

    controller.stop()
  })

  it("keeps watching when the base changes during the initial fetch", async () => {
    // Hold the first activation's fetch in flight, simulating a slow worktree
    // diff. isPolling is still false in this window, but the watch intent must
    // survive the base change rather than downgrading the panel to one-shot.
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { controller, builds } = make({
      fetch: async (n) => {
        if (n === 1) await gate
      },
    })

    controller.start("w1#branch")
    await waitFor(() => builds.length === 1)

    const change = controller.setBase("w1#branch", "feature-x")
    release()
    await change
    expect(builds.length).toBe(2)
    expect(builds[1]!.ctx.baseBranch).toBe("feature-x")

    // Polling survives: start() early-returns for an id that is already
    // watched. A downgraded one-shot panel would re-activate and rebuild here.
    controller.start("w1#branch")
    await tick()
    expect(builds.length).toBe(2)

    controller.stop()
  })

  it("uses the latest activation when resolve finishes out of order", async () => {
    const a = Promise.withResolvers<void>()
    const b = Promise.withResolvers<void>()
    let calls = 0
    const git = {
      currentBranch: async () => {
        const wait = calls++ === 0 ? a : b
        await wait.promise
        return "feature"
      },
      resolveTrackingBranch: async () => "origin/main",
    } as unknown as GitOps
    const { controller, builds } = make({ git })

    controller.start("local#branch")
    await waitFor(() => calls === 1)
    controller.start("local#staged")
    await waitFor(() => calls === 2)

    b.resolve()
    await waitFor(() => builds.length === 1)
    a.resolve()
    await tick()

    expect(builds).toHaveLength(1)
    expect(builds[0]!.id).toBe("staged")

    controller.stop()
  })

  it("uses the latest request in an A-to-B-to-A sequence", async () => {
    const a1 = Promise.withResolvers<void>()
    const b = Promise.withResolvers<void>()
    const a2 = Promise.withResolvers<void>()
    const waits = [a1, b, a2]
    let calls = 0
    const git = {
      currentBranch: async () => {
        const wait = waits[calls++]!
        await wait.promise
        return "feature"
      },
      resolveTrackingBranch: async () => "origin/main",
    } as unknown as GitOps
    const { controller, builds } = make({ git })

    controller.start("local#branch")
    await waitFor(() => calls === 1)
    controller.start("local#staged")
    await waitFor(() => calls === 2)
    controller.start("local#branch")
    await waitFor(() => calls === 3)

    a2.resolve()
    await waitFor(() => builds.length === 1)
    b.resolve()
    a1.resolve()
    await tick()

    expect(builds).toHaveLength(1)
    expect(builds[0]!.id).toBe("workspace")

    controller.stop()
  })

  it("does not activate after a pending request is stopped", async () => {
    const ready = Promise.withResolvers<void>()
    const { controller, builds } = make({ ready: () => ready.promise })

    controller.start("w1#branch")
    controller.stop()
    ready.resolve()
    await tick()

    expect(builds).toHaveLength(0)
  })

  it("drops source data and polling from a stopped initial fetch", async () => {
    const fetch = Promise.withResolvers<void>()
    const { controller, builds, posted } = make({
      fetch: async () => {
        await fetch.promise
      },
      diffs: () => [{ file: "stale.ts", before: "", after: "", additions: 0, deletions: 0 }],
    })

    controller.start("w1#branch")
    await waitFor(() => builds.length === 1)
    controller.stop()
    fetch.resolve()
    await tick()

    expect(byType(posted, "agentManager.worktreeDiff")).toHaveLength(0)

    controller.start("w1#branch")
    await waitFor(() => builds.length === 2)
    controller.stop()
  })

  it("keeps synchronous repeated starts while the initial fetch is pending", async () => {
    const fetch = Promise.withResolvers<void>()
    const { controller, builds } = make({
      fetch: async (n) => {
        if (n === 1) await fetch.promise
      },
    })

    controller.start("w1#branch")
    await waitFor(() => builds.length === 1)
    controller.start("w1#branch")
    await waitFor(() => builds.length === 2)
    fetch.resolve()

    controller.stop()
  })
})

describe("WorktreeDiffController.activeDirectory", () => {
  it("uses the worktree of the active context", async () => {
    const { controller, builds } = make()
    controller.start("w1#branch")
    await waitFor(() => builds.length === 1)
    expect(controller.activeDirectory()).toBe("/wt")
    controller.start("w2#branch")
    await waitFor(() => builds.length === 2)
    expect(controller.activeDirectory()).toBe("/wt-2")
    controller.stop()
  })

  it("uses the session's worktree for a turn or session source", async () => {
    const { controller, builds } = make()
    controller.start("w1#turn:s1:msg_1")
    await waitFor(() => builds.length === 1)
    expect(controller.activeDirectory()).toBe("/wt")
    controller.start("w1#session:s1")
    await waitFor(() => builds.length === 2)
    expect(controller.activeDirectory()).toBe("/wt")
    controller.stop()
  })
})

describe("WorktreeDiffController turn scope", () => {
  it("builds the turn source of the active worktree and keeps the composite id", async () => {
    const { controller, builds, posted } = make({
      diffs: () => [{ file: "turn.ts", before: "", after: "", additions: 1, deletions: 0 }],
    })
    try {
      controller.start("w1#turn:s1:msg_1")
      await waitFor(() => builds.length === 1)
      expect(builds[0]!.id).toBe("turn:s1:msg_1")
      expect(builds[0]!.ctx.dir).toBe("/wt")
      expect(controller.activeDirectory()).toBe("/wt")
      await waitFor(() => byType(posted, "agentManager.worktreeDiff").length === 1)
      expect(byType(posted, "agentManager.worktreeDiff")[0]).toMatchObject({
        sessionId: "w1#turn:s1:msg_1",
        diffs: [{ file: "turn.ts" }],
      })
    } finally {
      controller.stop()
    }
  })
})
