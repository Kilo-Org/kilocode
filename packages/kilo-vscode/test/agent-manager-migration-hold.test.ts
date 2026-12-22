// Before the move to Kilo v2, `.kilo/agent-manager.json` is Kilo v1's: the Agent Manager may not load, move or rewrite
// it (src/agent-manager/project/migration-hold.ts). The file stays byte for byte until the machine has moved.
import { afterEach, expect, test } from "bun:test"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { migrateAgentManagerData } from "../src/agent-manager/constants"
import { ProjectContext } from "../src/agent-manager/project/context"
import { initContextState } from "../src/agent-manager/project/init"
import { holdAgentManagerState } from "../src/agent-manager/project/migration-hold"

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  holdAgentManagerState(() => Promise.resolve())
  for (const run of cleanup.splice(0)) await run()
})

async function project() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "kilo-migration-hold-")))
  const ctx = new ProjectContext("project", root, false, { log: () => {}, worktreePool: () => false })
  cleanup.push(async () => {
    await ctx.dispose()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const run = (args: string[]) => expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0)
  run(["init", "-b", "main", "--template="])
  run(["config", "--local", "user.name", "Test"])
  run(["config", "--local", "user.email", "test@example.invalid"])
  run(["-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "Initial commit"])
  return { ctx, root }
}

// What Kilo v1 left: its state file (compact, as v2 would never write it), a legacy `.kilocode` copy v2 would move,
// and the git exclude file v2 would extend.
const v1 = JSON.stringify({
  worktrees: { wt1: { branch: "feature", path: ".kilo/worktrees/feature", parentBranch: "main", createdAt: "1" } },
  sessions: { ses_v1: { worktreeId: "wt1", createdAt: "1" } },
})

async function snapshot(root: string) {
  const read = (file: string) => fs.readFile(path.join(root, file), "utf8").catch(() => undefined)
  return {
    state: await read(".kilo/agent-manager.json"),
    legacy: await read(".kilocode/agent-manager.json"),
    exclude: await read(".git/info/exclude"),
  }
}

test("nothing reads, moves or rewrites the Agent Manager file until the move is done", async () => {
  const { ctx, root } = await project()
  await fs.mkdir(path.join(root, ".kilo"), { recursive: true })
  await fs.mkdir(path.join(root, ".kilocode"), { recursive: true })
  await fs.writeFile(path.join(root, ".kilo/agent-manager.json"), v1)
  await fs.writeFile(path.join(root, ".kilocode/agent-manager.json"), v1)
  const before = await snapshot(root)

  const moved = { resolve: () => {} }
  const done = new Promise<void>((resolve) => (moved.resolve = resolve))
  holdAgentManagerState(() => done)
  const settled: string[] = []
  const track = <T>(name: string, promise: Promise<T>) => promise.finally(() => settled.push(name))

  // Every path the extension takes at activation or when a panel opens: project init (git exclude, load, prune,
  // save), the legacy `.kilocode` move, and a save after a change.
  const init = track("init", initContextState(ctx, () => {}))
  const legacy = track("legacy", migrateAgentManagerData(root, () => {}))
  const state = ctx.stateManager()
  state.addWorktree({ branch: "other", path: path.join(root, "other"), parentBranch: "main" })
  const save = track("save", state.flush())
  await Bun.sleep(300)

  expect(settled).toEqual([])
  expect(await snapshot(root)).toEqual(before)

  // The machine has moved: the Agent Manager loads as usual.
  moved.resolve()
  expect(await init).toMatchObject({ ok: true })
  await legacy
  await save
  expect(await snapshot(root)).not.toEqual(before)
})
