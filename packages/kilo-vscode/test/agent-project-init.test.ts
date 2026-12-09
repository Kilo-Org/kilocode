import { afterEach, describe, expect, it, spyOn } from "bun:test"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { ProjectContext } from "../src/agent-manager/project/context"
import { initContextState } from "../src/agent-manager/project/init"
import { WorktreeDiffController } from "../src/agent-manager/worktree-diff-controller"
import { DiffSourceCatalog } from "../src/diff/sources/catalog"
import type { AgentManagerConnection } from "../src/agent-manager/connection"
import { GitOps } from "../src/agent-manager/GitOps"

const contexts: ProjectContext[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.dispose()
    await fs.rm(ctx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})

async function project(pool: boolean) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "kilo-project-init-")))
  const ctx = new ProjectContext("project", root, false, { log: () => {}, worktreePool: () => pool })
  contexts.push(ctx)
  expect(Bun.spawnSync(["git", "init", "-b", "main", "--template=", root]).exitCode).toBe(0)
  const run = (args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root })
  expect(run(["config", "--local", "user.name", "Test"]).exitCode).toBe(0)
  expect(run(["config", "--local", "user.email", "test@example.invalid"]).exitCode).toBe(0)
  expect(run(["-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "Initial commit"]).exitCode).toBe(0)
  return { ctx, root }
}

describe("project initialization pool policy", () => {
  it("keeps attachment and concurrent hydration free of pooled worktrees", async () => {
    const { ctx, root } = await project(false)
    const manager = ctx.worktreeManager()
    const reconcile = spyOn(manager, "reconcilePool")
    const warm = spyOn(manager, "warmPool")
    const pending = initContextState(ctx, () => {}, { warm: false })
    const hydration = initContextState(ctx, () => {})
    const result = await pending
    expect(result).toMatchObject({ ok: true, current: true })
    expect(await hydration).toBe(result)
    expect(await initContextState(ctx, () => {})).toBe(result)
    expect(reconcile).not.toHaveBeenCalled()
    expect(warm).not.toHaveBeenCalled()
    const list = Bun.spawnSync(["git", "worktree", "list", "--porcelain"], { cwd: root }).stdout.toString()
    expect(list.match(/^worktree /gm)).toHaveLength(1)
    expect(await initContextState(ctx, () => {}, { warm: true })).toBe(result)
    await reconcile.mock.results.at(0)?.value
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(warm).toHaveBeenCalledTimes(1)
    await initContextState(ctx, () => {})
    expect(reconcile).toHaveBeenCalledTimes(1)
  })

  it("does not warm after disposal during pool reconciliation", async () => {
    const { ctx } = await project(false)
    const pending = Promise.withResolvers<void>()
    const manager = ctx.worktreeManager()
    spyOn(manager, "reconcilePool").mockImplementation(() => pending.promise)
    const warm = spyOn(manager, "warmPool")
    await initContextState(ctx, () => {})
    const disposal = ctx.dispose()
    pending.resolve()
    await disposal
    expect(warm).not.toHaveBeenCalled()
  })
})

it("keeps the saved comparison base when Git cannot list branches on load", async () => {
  const { ctx, root } = await project(false)
  const dir = path.join(root, "topic")
  expect(Bun.spawnSync(["git", "worktree", "add", "-b", "topic", dir], { cwd: root }).exitCode).toBe(0)
  const state = ctx.stateManager()
  const wt = state.addWorktree({ branch: "topic", path: dir, parentBranch: "main" })
  state.setDiffBase(wt.id, "origin/release")
  await state.flush()

  const list = spyOn(ctx.worktreeManager(), "comparisonBranches").mockRejectedValue(new Error("Git unavailable"))
  expect(await initContextState(ctx, () => {}, { warm: false })).toMatchObject({ ok: true })
  expect(list).toHaveBeenCalled()
  expect(state.getWorktree(wt.id)?.diffBase).toBe("origin/release")
  await state.flush()
  const saved = await Bun.file(path.join(root, ".kilo2/agent-manager.json")).json()
  expect(saved.worktrees[wt.id].diffBase).toBe("origin/release")
})

it("repairs a pruned comparison base on load and lists the recorded parent and all remotes", async () => {
  const { ctx, root } = await project(false)
  const run = (...args: string[]) => expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0)
  const state = ctx.stateManager()
  const dir = path.join(root, "topic")
  run("worktree", "add", "-b", "topic", dir)
  for (const ref of ["upstream/main", "origin/main", "upstream/gone"]) run("update-ref", `refs/remotes/${ref}`, "HEAD")
  const wt = state.addWorktree({ branch: "topic", path: dir, parentBranch: "main", remote: "upstream" })
  state.setDiffBase(wt.id, "upstream/gone")
  await state.flush()
  run("update-ref", "-d", "refs/remotes/upstream/gone")
  await initContextState(ctx, () => {}, { warm: false })
  expect(state.getWorktree(wt.id)?.diffBase).toBeUndefined()
  await state.flush()
  expect((await Bun.file(path.join(root, ".kilo2/agent-manager.json")).json()).worktrees[wt.id].diffBase).toBeUndefined()

  const git = new GitOps({ log: () => {} })
  const catalog = new DiffSourceCatalog({} as AgentManagerConnection)
  const controller = new WorktreeDiffController({
    getState: () => state, getRoot: () => root, getStateReady: () => undefined, catalog, git,
    localDiffFile: async () => null, post: () => {}, log: () => {},
  })
  try {
    const id = `${wt.id}#branch`
    const picker = await controller.branches(id)
    expect(picker).toMatchObject({ autoBase: "upstream/main", currentBase: "upstream/main", isAuto: true, currentBranch: "topic" })
    expect(picker?.branches.map((branch) => branch.name).sort()).toEqual(["main", "origin/main", "topic", "upstream/main"])
    await controller.setBase(id, "origin/main")
    expect(await controller.branches(id)).toMatchObject({ currentBase: "origin/main", autoBase: "upstream/main", isAuto: false })
  } finally {
    controller.stop()
    catalog.dispose()
    git.dispose()
  }
})
