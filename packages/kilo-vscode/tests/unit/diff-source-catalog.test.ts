import { describe, it, expect } from "bun:test"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import type { KiloConnectionService } from "../../src/services/cli-backend"
import { DiffSourceCatalog } from "../../src/diff/sources/catalog"
import { sessionDescriptor } from "../../src/diff/sources/session"
import { WORKSPACE_DESCRIPTOR, createWorktreeDiffSource } from "../../src/diff/sources/worktree"
import { GitOps } from "../../src/agent-manager/GitOps"

// Minimal stand-in for the connection service — the catalog only holds a
// reference and passes it to the source factories, so we never exercise any
// of its methods in these tests.
const connection = {} as unknown as KiloConnectionService

function makeCatalog(): DiffSourceCatalog {
  return new DiffSourceCatalog(connection)
}

describe("DiffSourceCatalog.listAvailable", () => {
  it("returns workspace + staged + unstaged + session when both are available", () => {
    const out = makeCatalog().listAvailable({ workspaceRoot: "/repo", sessionId: "s1" })
    expect(out.map((d) => d.id)).toEqual(["workspace", "staged", "unstaged", "session:s1"])
  })

  it("returns workspace + staged + unstaged when sessionId is missing", () => {
    const out = makeCatalog().listAvailable({ workspaceRoot: "/repo" })
    expect(out.map((d) => d.id)).toEqual(["workspace", "staged", "unstaged"])
  })

  it("returns only session when workspaceRoot is missing", () => {
    const out = makeCatalog().listAvailable({ workspaceRoot: undefined, sessionId: "s1" })
    expect(out.map((d) => d.id)).toEqual(["session:s1"])
  })

  it("returns [] when the context is empty", () => {
    const out = makeCatalog().listAvailable({ workspaceRoot: undefined })
    expect(out).toEqual([])
  })

  it("returns [] when hidePicker is set, regardless of workspace/session", () => {
    const out = makeCatalog().listAvailable({ workspaceRoot: "/repo", sessionId: "s1", hidePicker: true })
    expect(out).toEqual([])
  })
})

describe("DiffSourceCatalog.defaultSourceId", () => {
  it("prefers explicit initialSourceId", () => {
    const id = makeCatalog().defaultSourceId({
      workspaceRoot: "/repo",
      sessionId: "s1",
      initialSourceId: "workspace",
    })
    expect(id).toBe("workspace")
  })

  it("prefers workspace over session when both are present", () => {
    const id = makeCatalog().defaultSourceId({ workspaceRoot: "/repo", sessionId: "s1" })
    expect(id).toBe("workspace")
  })

  it("falls back to workspace when only workspaceRoot is present", () => {
    const id = makeCatalog().defaultSourceId({ workspaceRoot: "/repo" })
    expect(id).toBe("workspace")
  })

  it("falls back to session when only sessionId is present", () => {
    const id = makeCatalog().defaultSourceId({ workspaceRoot: undefined, sessionId: "s1" })
    expect(id).toBe("session:s1")
  })

  it("returns undefined when nothing can be inferred", () => {
    const id = makeCatalog().defaultSourceId({ workspaceRoot: undefined })
    expect(id).toBeUndefined()
  })
})

describe("DiffSourceCatalog.build", () => {
  it("builds a workspace source for 'workspace'", () => {
    const src = makeCatalog().build("workspace", { workspaceRoot: "/repo" })
    expect(src.descriptor.id).toBe("workspace")
    expect(src.descriptor.type).toBe("workspace")
    expect(src.revert).toBeDefined()
    expect(src.fetchFile).toBeDefined()
    src.dispose?.()
  })

  it("builds a session source for 'session:<id>'", () => {
    const src = makeCatalog().build("session:s1", { workspaceRoot: "/repo", sessionId: "s1" })
    expect(src.descriptor.id).toBe("session:s1")
    expect(src.descriptor.type).toBe("session")
    expect(src.revert).toBeUndefined()
    src.dispose?.()
  })

  it("builds a turn source for 'turn:<sessionId>:<messageId>'", () => {
    const src = makeCatalog().build("turn:sess:msg", { workspaceRoot: "/repo" })
    expect(src.descriptor.id).toBe("turn:sess:msg")
    expect(src.descriptor.type).toBe("turn")
    expect(src.revert).toBeUndefined()
    src.dispose?.()
  })

  it("throws on a malformed turn id", () => {
    expect(() => makeCatalog().build("turn:sess", { workspaceRoot: "/repo" })).toThrow(/malformed turn id/)
    expect(() => makeCatalog().build("turn:", { workspaceRoot: "/repo" })).toThrow(/malformed turn id/)
  })

  it("throws on an empty session id", () => {
    expect(() => makeCatalog().build("session:", { workspaceRoot: "/repo" })).toThrow(/empty session id/)
  })

  it("throws on an unknown source id", () => {
    expect(() => makeCatalog().build("bogus", { workspaceRoot: "/repo" })).toThrow(/unknown source id/)
  })
})

// The webview composes i18n keys from `type`. Keep the type values stable
// so a rename here doesn't silently break existing translation dicts.
describe("descriptor types", () => {
  it("workspace descriptor has type 'workspace'", () => {
    expect(WORKSPACE_DESCRIPTOR.type).toBe("workspace")
  })

  it("session descriptor has type 'session'", () => {
    expect(sessionDescriptor("s1").type).toBe("session")
  })
})

describe("initial worktree preview", () => {
  it("starts only two text previews without waiting for their content", async () => {
    const git = new GitOps({ log: () => undefined })
    const calls: string[] = []
    const source = createWorktreeDiffSource({
      git,
      log: () => undefined,
      dir: () => "/repo",
      baseBranch: "main",
      summary: async () =>
        Array.from({ length: 20 }, (_, index) => ({
          file: `file-${index}.ts`,
          before: "",
          after: "",
          patch: "",
          additions: 1,
          deletions: 0,
          summarized: true,
          tracked: true,
          generatedLike: false,
          status: "modified" as const,
        })),
      file: async (_dir, _base, file) => {
        calls.push(file)
        return null
      },
    })
    expect((await source.fetch()).diffs).toHaveLength(20)
    expect(calls).toEqual(["file-0.ts", "file-1.ts"])
    await source.fetch()
    expect(calls).toHaveLength(2)
    source.dispose?.()
    git.dispose()
  })
})

describe("DiffSourceCatalog.listWorkspaceBranches", () => {
  it("uses the recorded worktree base for auto and current base", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-diff-branches-"))
    try {
      Bun.spawnSync(["git", "init", "-b", "main"], { cwd: dir })
      Bun.spawnSync(["git", "config", "user.email", "test@example.com"], { cwd: dir })
      Bun.spawnSync(["git", "config", "user.name", "Test"], { cwd: dir })
      Bun.spawnSync(["git", "config", "commit.gpgsign", "false"], { cwd: dir })
      await fs.writeFile(path.join(dir, "seed.txt"), "seed\n")
      Bun.spawnSync(["git", "add", "seed.txt"], { cwd: dir })
      Bun.spawnSync(["git", "commit", "-m", "seed"], { cwd: dir })
      Bun.spawnSync(["git", "checkout", "-b", "feature"], { cwd: dir })
      Bun.spawnSync(["git", "update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: dir })
      Bun.spawnSync(["git", "update-ref", "refs/remotes/origin/develop", "HEAD"], { cwd: dir })
      Bun.spawnSync(["git", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], { cwd: dir })

      const cat = makeCatalog()
      const auto = await cat.listWorkspaceBranches(undefined, dir, "origin/develop")
      expect(auto?.autoBase).toBe("origin/develop")
      expect(auto?.currentBase).toBe("origin/develop")
      expect(auto?.isAuto).toBe(true)
      expect(auto?.currentBranch).toBe("feature")

      const override = await cat.listWorkspaceBranches("release/1.0", dir, "origin/develop")
      expect(override?.autoBase).toBe("origin/develop")
      expect(override?.currentBase).toBe("release/1.0")
      expect(override?.isAuto).toBe(false)

      const stale = await cat.listWorkspaceBranches(undefined, dir, "origin/missing")
      expect(stale?.autoBase).toBe("origin/main")
      expect(stale?.currentBase).toBe("origin/main")
      cat.dispose()
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe("DiffSourceCatalog.dispose", () => {
  it("disposes without throwing when no branch resources were created", () => {
    const cat = makeCatalog()
    expect(() => cat.dispose()).not.toThrow()
  })
})
