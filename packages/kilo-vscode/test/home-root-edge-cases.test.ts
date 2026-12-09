import { describe, expect, it, spyOn } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { ensureServerCwd, environment, resolveServerCwd } from "../src/server"
import { resolveDataDir, resolveGlobalConfigDir, resolveStateDir } from "../src/settings-paths"
import { cleanEnvPath, cleanHome, sanitizePathEnv } from "../src/util/env-paths"
import { isRestrictedRoot } from "../src/agent-manager/home-workspace"
import { normalizePath } from "../src/agent-manager/git-import"
import { canonicalizePath } from "../src/agent-manager/project/paths"
import { ProjectContext } from "../src/agent-manager/project/context"
import { ProjectContexts } from "../src/agent-manager/project/contexts"
import { initContextState } from "../src/agent-manager/project/init"

describe("env path sanitization", () => {
  it("strips trailing shell newlines from HOME, USERPROFILE, and XDG paths", () => {
    const home = process.platform === "win32" ? "C:\\Users\\marius" : "/Users/marius"
    const dirtyHomeEnv = process.platform === "win32" ? { USERPROFILE: `${home}\r\n` } : { HOME: `${home}\n` }

    expect(cleanEnvPath("/Users/marius\n")).toBe("/Users/marius")
    expect(cleanEnvPath("/Users/My Name\r\n")).toBe("/Users/My Name")
    expect(cleanEnvPath("\r\n")).toBeUndefined()
    expect(cleanHome(dirtyHomeEnv, "/fallback")).toBe(home)
    expect(cleanHome({}, `${home}\n`)).toBe(home)

    const sanitized = sanitizePathEnv({
      HOME: "/Users/marius\n",
      USERPROFILE: "C:\\Users\\marius\r\n",
      XDG_DATA_HOME: "/tmp/data\r\n",
      XDG_CONFIG_HOME: "/tmp/config\n",
      XDG_STATE_HOME: "/tmp/state\n",
      XDG_CACHE_HOME: "/tmp/cache\n",
      PATH: "/usr/bin",
    })
    expect(sanitized.HOME).toBe("/Users/marius")
    expect(sanitized.USERPROFILE).toBe("C:\\Users\\marius")
    expect(sanitized.XDG_DATA_HOME).toBe("/tmp/data")
    expect(sanitized.XDG_CONFIG_HOME).toBe("/tmp/config")
    expect(sanitized.XDG_STATE_HOME).toBe("/tmp/state")
    expect(sanitized.XDG_CACHE_HOME).toBe("/tmp/cache")
    expect(sanitized.PATH).toBe("/usr/bin")

    const serverEnv = environment({ HOME: "/Users/marius\n", XDG_DATA_HOME: "/tmp/data\n" }, {})
    expect(serverEnv.HOME).toBe("/Users/marius")
    expect(serverEnv.XDG_DATA_HOME).toBe("/tmp/data")

    expect(resolveGlobalConfigDir(dirtyHomeEnv, "")).toBe(path.join(home, ".config", "kilo2"))
    expect(resolveDataDir(dirtyHomeEnv, "")).toBe(path.join(home, ".local", "share", "kilo2"))
    expect(resolveStateDir(dirtyHomeEnv, "")).toBe(path.join(home, ".local", "state", "kilo2"))
  })
})

describe("server cwd", () => {
  it("uses the first workspace folder or falls back to extension storage", () => {
    expect(resolveServerCwd([{ uri: { fsPath: "/repo" } }], "/storage")).toBe("/repo")
    expect(resolveServerCwd([], "/storage")).toBe("/storage")
    expect(resolveServerCwd(undefined, "/storage")).toBe("/storage")
  })

  it("does not call mkdirSync for an existing directory or filesystem root", () => {
    const root = path.parse(process.cwd()).root
    const mkdir = spyOn(fs, "mkdirSync")
    try {
      expect(() => ensureServerCwd(root)).not.toThrow()
      expect(mkdir).not.toHaveBeenCalled()
    } finally {
      mkdir.mockRestore()
    }
  })

  it("creates a missing storage directory", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-v2-server-cwd-"))
    try {
      const target = path.join(tmp, "storage", "nested")
      ensureServerCwd(target)
      expect(fs.statSync(target).isDirectory()).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe("home and root restrictions", () => {
  it("preserves filesystem roots in normalizePath and canonicalizePath", () => {
    expect(normalizePath("/")).toBe("/")
    expect(normalizePath("///")).toBe("/")
    expect(normalizePath("C:\\")).toBe("c:/")
    expect(normalizePath("C:/")).toBe("c:/")
    expect(normalizePath("/Users/marius/")).toBe("/Users/marius")
    expect(normalizePath("C:\\Users\\marius\\")).toBe("c:/users/marius")
    expect(canonicalizePath(path.parse(process.cwd()).root)).toBe(normalizePath(path.parse(process.cwd()).root))
  })

  it.each(["/", "/workspace/..", "C:\\", "D:/", "\\\\server\\share\\", "\\\\?\\C:\\", "\\\\?\\UNC\\server\\share\\"])(
    "marks filesystem root %s as restricted",
    (dir) => {
      expect(isRestrictedRoot(dir)).toBe(true)
    },
  )

  it("marks canonicalized root, home directory, dirty-newline home, and symlinks as restricted", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-v2-restricted-"))
    const root = path.parse(tmp).root
    const project = path.join(tmp, "project")
    const homeAlias = path.join(tmp, "home-alias")
    const rootAlias = path.join(tmp, "root-alias")
    const kind = process.platform === "win32" ? "junction" : "dir"
    fs.mkdirSync(project)
    fs.symlinkSync(tmp, homeAlias, kind)
    fs.symlinkSync(root, rootAlias, kind)
    try {
      expect(isRestrictedRoot(canonicalizePath(root), tmp)).toBe(true)
      expect(isRestrictedRoot(tmp, tmp)).toBe(true)
      expect(isRestrictedRoot(tmp, `${tmp}\n`)).toBe(true)
      expect(isRestrictedRoot(homeAlias, tmp)).toBe(true)
      expect(isRestrictedRoot(rootAlias, tmp)).toBe(true)
      expect(isRestrictedRoot(project, tmp)).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("keeps Agent Manager pinned root non-empty and skips state initialization for home and root", async () => {
    const root = path.parse(process.cwd()).root
    let stateCreated = 0
    let worktreesCreated = 0
    const contexts = new ProjectContexts({
      workspaceRoot: () => root,
      registry: { list: () => [], get: () => undefined },
      deps: {
        log: () => {},
        state: () => {
          stateCreated++
          throw new Error("should not create state manager for restricted root")
        },
        worktrees: () => {
          worktreesCreated++
          throw new Error("should not create worktree manager for restricted root")
        },
      },
    })

    const pinned = contexts.pinned()
    expect(pinned?.root).toBe(canonicalizePath(root))
    expect(isRestrictedRoot(pinned?.root)).toBe(true)

    const result = await initContextState(pinned as ProjectContext, () => {})
    expect(result.ok).toBe(false)
    expect(stateCreated).toBe(0)
    expect(worktreesCreated).toBe(0)
  })
})
