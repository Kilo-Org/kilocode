import { afterEach, describe, expect, it } from "bun:test"
import os from "node:os"
import path from "node:path"
import fs from "node:fs/promises"
import { simpleGit } from "simple-git"
import { WorktreeManager } from "../../src/agent-manager/WorktreeManager"
import { WorktreeStateManager } from "../../src/agent-manager/WorktreeStateManager"
import { GitOps } from "../../src/agent-manager/GitOps"
import { diffFile } from "../../src/agent-manager/local-diff"
import { WorktreeDiffController } from "../../src/agent-manager/worktree-diff-controller"
import { readWorktreeBase } from "../../src/agent-manager/worktree-base"
import { DiffSourceCatalog } from "../../src/diff/sources/catalog"
import { resolveLocalDiffTarget } from "../../src/diff/shared/target"
import type { KiloConnectionService } from "../../src/services/cli-backend"
import type { AgentManagerOutMessage } from "../../src/agent-manager/types"
import type { PRInfo } from "../../src/agent-manager/git-import"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map(async (dir) => {
      await fs.rm(dir, { recursive: true, force: true })
    }),
  )
})

function gitExec(args: string[]) {
  const res = Bun.spawnSync(args, { stdout: "ignore", stderr: "pipe" })
  if (res.exitCode !== 0) {
    const err = Buffer.from(res.stderr).toString("utf8")
    throw new Error(`git command failed (${args.join(" ")}): ${err}`)
  }
}

async function setupRepo() {
  const bare = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-e2e-bare-"))
  const clone = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-e2e-clone-"))
  tempDirs.push(bare, clone)

  gitExec(["git", "init", "--bare", "-b", "main", bare])
  gitExec(["git", "clone", bare, clone])
  gitExec(["git", "-C", clone, "config", "user.email", "test@test.com"])
  gitExec(["git", "-C", clone, "config", "user.name", "Test"])
  gitExec(["git", "-C", clone, "config", "commit.gpgsign", "false"])

  await fs.writeFile(path.join(clone, "README.md"), "init\n")
  gitExec(["git", "-C", clone, "add", "."])
  gitExec(["git", "-C", clone, "commit", "-m", "initial commit"])
  gitExec(["git", "-C", clone, "push", "-u", "origin", "main"])

  const git = simpleGit(clone)
  await git.checkoutLocalBranch("develop")
  await fs.writeFile(path.join(clone, "develop.txt"), "develop\n")
  await git.add(".")
  await git.commit("develop commit")
  await git.push("origin", "develop")

  await git.checkoutLocalBranch("topic")
  await fs.writeFile(path.join(clone, "topic.txt"), "topic\n")
  await git.add(".")
  await git.commit("topic commit")
  await git.push("origin", "topic")

  await git.checkout("main")
  await fs.writeFile(path.join(clone, "main-only.txt"), "main\n")
  await git.add(".")
  await git.commit("main-only commit")
  await git.push("origin", "main")

  return { clone }
}

describe("Agent Manager worktree base branch end-to-end", () => {
  it(
    "diffs a PR worktree against its PR base branch in the diff controller and Changes pipeline",
    async () => {
      const { clone } = await setupRepo()
      const log = () => undefined
      const manager = new WorktreeManager(clone, log)
      const internal = manager as unknown as {
        fetchPRInfo: (parsed: { owner: string; repo: string; number: number }) => Promise<PRInfo>
      }
      internal.fetchPRInfo = async () => ({
        headRefName: "topic",
        baseRefName: "develop",
        isCrossRepository: false,
        title: "Topic PR",
      })

      const created = await manager.createFromPR("https://github.com/org/repo/pull/42")
      expect(created.parentBranch).toBe("develop")
      expect(created.remote).toBe("origin")

      const wtGit = simpleGit(created.path)
      await fs.writeFile(path.join(created.path, "follow-up.txt"), "follow-up\n")
      await wtGit.add(".")
      await wtGit.commit("follow-up commit")

      await manager.writeMetadata(created.path, "ses_e2e", created.parentBranch, created.remote)
      expect(await readWorktreeBase(created.path)).toBe("origin/develop")

      const state = new WorktreeStateManager(clone, log)
      const worktree = state.addWorktree({
        branch: created.branch,
        path: created.path,
        parentBranch: created.parentBranch,
        remote: created.remote,
      })
      const git = new GitOps({ log })
      const catalog = new DiffSourceCatalog({} as KiloConnectionService)
      const posted: AgentManagerOutMessage[] = []
      const controller = new WorktreeDiffController({
        getState: () => state,
        getRoot: () => clone,
        getStateReady: () => Promise.resolve(),
        catalog,
        git,
        localDiffFile: (dir, base, file) => diffFile(git, dir, base, file),
        post: (msg) => posted.push(msg),
        log,
      })

      const id = `${worktree.id}#branch`
      await controller.request(id)

      const message = posted.find((msg) => msg.type === "agentManager.worktreeDiff")
      if (!message || message.type !== "agentManager.worktreeDiff") throw new Error("No worktree diff posted")
      expect(message.diffs.map((diff) => diff.file).sort()).toEqual(["follow-up.txt", "topic.txt"])

      const branches = await controller.branches(id)
      expect(branches?.autoBase).toBe("origin/develop")
      expect(branches?.currentBase).toBe("origin/develop")
      expect(branches?.isAuto).toBe(true)
      expect(branches?.branches.map((branch) => branch.name)).toContain("origin/develop")

      const target = await resolveLocalDiffTarget(git, log, created.path)
      expect(target).toEqual({ directory: created.path, baseBranch: "origin/develop" })

      const local = catalog.build("workspace", {
        workspaceRoot: created.path,
        dir: created.path,
        strictDir: true,
        git,
        log,
      })
      const localDiffs = await local.fetch()
      expect(localDiffs.diffs.map((diff) => diff.file).sort()).toEqual(["follow-up.txt", "topic.txt"])

      controller.stop()
      catalog.dispose()
      git.dispose()
    },
    { timeout: 30000 },
  )
})
