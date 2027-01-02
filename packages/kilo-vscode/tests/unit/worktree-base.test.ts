import { afterEach, describe, expect, it } from "bun:test"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { readWorktreeBase } from "../../src/agent-manager/worktree-base"

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(
    dirs.splice(0, dirs.length).map(async (dir) => {
      await fs.rm(dir, { recursive: true, force: true })
    }),
  )
})

async function temp() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-worktree-base-"))
  dirs.push(root)
  return root
}

async function linked(root: string, meta: unknown) {
  const gitdir = path.join(root, "gitdir")
  await fs.mkdir(gitdir)
  await fs.writeFile(path.join(root, ".git"), `gitdir: ${gitdir}\n`)
  await fs.writeFile(path.join(gitdir, "kilo-agent-manager-metadata.json"), JSON.stringify(meta))
  return root
}

describe("readWorktreeBase", () => {
  it("reads remote and parent branch from linked worktree metadata", async () => {
    const root = await linked(await temp(), { sessionId: "ses_1", parentBranch: "develop", remote: "origin" })
    expect(await readWorktreeBase(root)).toBe("origin/develop")
  })

  it("accepts valid Git branch names with +, @, #, and unicode", async () => {
    for (const branch of ["release+1", "feature/#123", "feat/über", "fix@2"]) {
      const root = await linked(await temp(), { sessionId: "ses_1", parentBranch: branch, remote: "origin" })
      expect(await readWorktreeBase(root)).toBe(`origin/${branch}`)
    }
  })

  it("does not double-prefix an already qualified parent branch", async () => {
    const root = await linked(await temp(), { sessionId: "ses_1", parentBranch: "origin/main", remote: "origin" })
    expect(await readWorktreeBase(root)).toBe("origin/main")
  })

  it("requires a non-empty session id", async () => {
    const root = await linked(await temp(), { parentBranch: "develop", remote: "origin" })
    expect(await readWorktreeBase(root)).toBeUndefined()
  })

  it("rejects unsafe ref fields", async () => {
    const root = await linked(await temp(), { sessionId: "ses_1", parentBranch: "-upload-pack=x", remote: "origin" })
    expect(await readWorktreeBase(root)).toBeUndefined()
    await fs.writeFile(
      path.join(root, "gitdir", "kilo-agent-manager-metadata.json"),
      JSON.stringify({ sessionId: "ses_1", parentBranch: "../evil", remote: "origin" }),
    )
    expect(await readWorktreeBase(root)).toBeUndefined()
    await fs.writeFile(
      path.join(root, "gitdir", "kilo-agent-manager-metadata.json"),
      JSON.stringify({ sessionId: "ses_1", parentBranch: "develop", remote: "origin\n" }),
    )
    expect(await readWorktreeBase(root)).toBe("origin/develop")
  })

  it("ignores legacy metadata in ordinary non-worktree checkouts", async () => {
    const root = await temp()
    await fs.mkdir(path.join(root, ".git"))
    await fs.mkdir(path.join(root, ".kilo"))
    await fs.writeFile(
      path.join(root, ".kilo", "metadata.json"),
      JSON.stringify({ sessionId: "ses_1", parentBranch: "develop", remote: "origin" }),
    )
    expect(await readWorktreeBase(root)).toBeUndefined()
  })

  it("reads legacy metadata from linked worktrees", async () => {
    const root = await temp()
    const gitdir = path.join(root, "gitdir")
    await fs.mkdir(gitdir)
    await fs.writeFile(path.join(root, ".git"), `gitdir: ${gitdir}\n`)
    await fs.mkdir(path.join(root, ".kilo"))
    await fs.writeFile(
      path.join(root, ".kilo", "metadata.json"),
      JSON.stringify({ sessionId: "ses_1", parentBranch: "main", remote: "upstream" }),
    )
    expect(await readWorktreeBase(root)).toBe("upstream/main")
  })

  it("returns undefined when the .git pointer is malformed", async () => {
    const root = await temp()
    await fs.writeFile(path.join(root, ".git"), "not a gitdir pointer\n")
    expect(await readWorktreeBase(root)).toBeUndefined()
  })
})
