import { Database } from "@opencode/core/database/database"
import { ProjectTable } from "@opencode/core/project/sql"
import { SessionMessageTable, SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Project } from "@opencode/schema/project"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { expect, spyOn, test } from "bun:test"
import { Effect, Schema } from "effect"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { loadCurrentTurnMessages, resolveScopedAutoReview } from "../src/review/autoreview-scope"
import type { Env } from "../src/review/env"
import { buildDeterministicGraph } from "../src/review/graph"
import { unindexedFiles } from "../src/review/graph-format"
import { deriveSessionProvenance, extractCurrentTurnTouchedFiles } from "../src/review/graph-provenance"
import { loadRenames, loadScopedUncommittedPatches } from "../src/review/snapshot"

const sessionID = SessionID.make("ses_autoreview_scope")

async function withRepo(run: (directory: string, git: (...args: string[]) => string) => Promise<void>) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-scope-")))
  const git = (...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: "pipe" })
  try {
    git("init", "-b", "main")
    git("config", "core.autocrlf", "false")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.test")
    git("config", "commit.gpgsign", "false")
    await run(directory, git)
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}

function subdirectoryScope(directory: string, sessionDirectory: string, files: ReadonlySet<string>) {
  const env = {
    directory,
    location: { directory: sessionDirectory, project: { directory } },
    vcs: {
      get: () => Effect.succeed({ data: { provider: "git", branch: {} } }),
      status: () => Effect.succeed({ data: [] }),
    },
  } as unknown as Env
  return Effect.runPromise(resolveScopedAutoReview(env, sessionID, files))
}

test("current turn history uses real descending cursors through earlier pages, even before a steer", async () => {
  const dbNode = Database.configured({ path: ":memory:" })
  const layer = LayerNode.compile(LayerNode.group([SessionStore.node, Database.node]), {
    replacements: [Database.node.replace(dbNode)],
  })
  const rows = await Effect.runPromise(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const directory = AbsolutePath.make(process.cwd())
      yield* db.insert(ProjectTable).values({ id: Project.ID.global, worktree: directory, sandboxes: [] }).run()
      yield* db.insert(SessionTable).values({
        id: sessionID,
        project_id: Project.ID.global,
        directory,
        slug: "cursor-test",
        version: "test",
        time_created: 1,
        time_updated: 1,
      }).run()
      yield* db.insert(SessionMessageTable).values(Array.from({ length: 125 }, (_, seq): typeof SessionMessageTable.$inferInsert => {
        const id = SessionMessage.ID.make(`msg_${125 - seq}`)
        const row = { id, session_id: sessionID, seq, time_created: 1 }
        const time = { created: 1 }
        if (seq === 5 || seq === 124) return { ...row, type: "idle", data: { time, outcome: "succeeded" } }
        if (seq === 6 || seq === 70) return { ...row, type: "user", data: { time, text: `Prompt ${seq}` } }
        if (seq === 4 || seq === 7) return { ...row, type: "assistant", data: {
          time, agent: "build", model: { id: "fixture", providerID: "fixture" }, content: [],
          snapshot: { files: [seq === 4 ? "earlier.txt" : "current.txt"] },
        } }
        return { ...row, type: "system", data: { time, text: `Update ${seq}` } }
      })).run()
      const ctx = { session: { context: () => Effect.die("unexpected compacted context read") } } as unknown as Context
      return yield* loadCurrentTurnMessages(ctx, sessionID)
    }).pipe(Effect.provide(layer)),
  )
  expect(rows.map((row) => String(row.id))).toEqual(Array.from({ length: 125 }, (_, i) => `msg_${125 - i}`))
  expect([...extractCurrentTurnTouchedFiles({ messages: rows, directory: process.cwd() })]).toEqual(["current.txt"])
})

test("scoped Git returns full patches with exact literal paths and preserves Git's quoted headers", () =>
  withRepo(async (directory, git) => {
    const subdir = "space b"
    const sessionDirectory = path.join(directory, subdir)
    await mkdir(sessionDirectory)
    const literal = `${subdir}/item[one].txt`
    const unrelated = `${subdir}/itemo.txt`
    const ambiguous = `${subdir}/notes.txt`
    const quoted = process.platform === "win32" ? `${subdir}/notes-caf\u00e9.txt` : `${subdir}/notes\t\u00e9.txt`
    const untracked = `${subdir}/new file.txt`
    for (const file of [literal, unrelated, ambiguous, quoted]) await writeFile(path.join(directory, file), "-- old\n")
    git("add", ".")
    git("commit", "-m", "base")
    await writeFile(path.join(directory, literal), "++ new\n" + "x".repeat(70_000) + "\nfinal line\n")
    for (const file of [unrelated, ambiguous, quoted, untracked]) await writeFile(path.join(directory, file), "new text")
    git("add", "--", quoted)

    const result = await subdirectoryScope(directory, sessionDirectory, new Set([literal, ambiguous, quoted, untracked]))
    expect(result.kind).toBe("ok")
    if (result.kind !== "ok") return
    const byFile = new Map(result.patches.map((patch) => [patch.file, patch]))
    expect([...byFile.keys()].sort()).toEqual([literal, ambiguous, quoted, untracked].sort())
    expect(byFile.get(literal)).toMatchObject({ additions: 3, deletions: 1, status: "modified" })
    expect(byFile.get(literal)?.patch).toContain("+final line\n")
    expect(byFile.get(ambiguous)?.patch).toContain(`diff --git a/${ambiguous} b/${ambiguous}\n`)
    if (process.platform !== "win32") expect(byFile.get(quoted)?.patch).toContain(`diff --git "a/${quoted.replace("\t", "\\t")}"`)
    expect(byFile.get(untracked)?.patch).toContain("+new text\n\\ No newline at end of file\n")
    expect(unindexedFiles(result.scope, buildDeterministicGraph({ patches: result.patches }))).toEqual([])
  }),
)

test("scoped Git bounds concurrent untracked reads and captures every selected file", () =>
  withRepo(async (directory) => {
    const files = Array.from({ length: 19 }, (_, i) => `new-${String(i).padStart(2, "0")}.txt`)
    for (const file of [...files, "untouched.txt"]) await writeFile(path.join(directory, file), `${file}\n`)

    const safeRead = await import("../src/review/safe-read")
    const read = safeRead.readRepoFileText
    let active = 0
    let peak = 0
    using reads = spyOn(safeRead, "readRepoFileText").mockImplementation(async (...args) => {
      peak = Math.max(peak, ++active)
      try {
        return await read(...args)
      } finally {
        active--
      }
    })

    const result = await Effect.runPromise(loadScopedUncommittedPatches(directory, new Set(files.toReversed())))
    expect(reads).toHaveBeenCalledTimes(files.length)
    expect(peak).toBeLessThanOrEqual(8)
    expect(result.split).toEqual([])
    expect(result.patches.map((patch) => patch.file)).toEqual(files)
    for (const patch of result.patches) {
      expect(patch).toMatchObject({ status: "added", additions: 1, deletions: 0 })
      expect(patch.patch).toContain(`+${patch.file}\n`)
    }
  }),
)

test("staged work reverted in the worktree is visible but has no review positions", () =>
  withRepo(async (directory, git) => {
    const sessionDirectory = path.join(directory, "nested")
    await mkdir(sessionDirectory)
    const files = ["nested/split.txt", "nested/worktree.txt"]
    for (const file of files) await writeFile(path.join(directory, file), "base\n")
    git("add", ".")
    git("commit", "-m", "base")
    await writeFile(path.join(directory, files[0]!), "staged edit\n")
    git("add", "--", files[0]!)
    await writeFile(path.join(directory, files[0]!), "base\n")
    await writeFile(path.join(directory, files[1]!), "worktree edit\n")
    expect(git("diff", "HEAD", "--", files[0]!)).toBe("")

    const result = await subdirectoryScope(directory, sessionDirectory, new Set(files))
    expect(result.kind).toBe("ok")
    if (result.kind !== "ok") return
    expect(result.scope).toMatchObject({ split: [files[0]] })
    const graph = buildDeterministicGraph({ patches: result.patches })
    expect(Object.values(graph.hunks).map((hunk) => hunk.file)).toEqual([files[1]])
    expect(unindexedFiles(result.scope, graph)).toEqual([files[0]!])
  }),
)

test("scoped Git reports one failed capture instead of returning a partial review", () =>
  withRepo(async (directory, git) => {
    const sessionDirectory = path.join(directory, "nested")
    await mkdir(sessionDirectory)
    const tracked = "nested/tracked.txt"
    const untracked = "nested/untracked.txt"
    await writeFile(path.join(directory, tracked), "base\n")
    git("add", ".")
    git("commit", "-m", "base")
    const tree = git("rev-parse", "HEAD^{tree}").trim()
    await rm(path.join(directory, ".git", "objects", tree.slice(0, 2), tree.slice(2)))
    await writeFile(path.join(directory, tracked), "worktree edit\n")
    await writeFile(path.join(directory, untracked), "untracked\n")
    expect(git("diff", "--", tracked)).toContain("+worktree edit")
    expect(git("ls-files", "--others", "--exclude-standard", "--", untracked)).toContain(untracked)

    expect(await subdirectoryScope(directory, sessionDirectory, new Set([tracked, untracked]))).toEqual({
      kind: "error",
      reason: "Could not read Git diffs for the modified files in this turn.",
    })
  }),
)

test("subdirectory tool paths and worktree-relative snapshots agree with Git scope and provenance", () =>
  withRepo(async (directory) => {
    const sessionDirectory = path.join(directory, "nested")
    await mkdir(sessionDirectory)
    const expectedFiles = ["nested/edit.txt", "nested/write.txt", "nested/added.txt", "nested/removed.txt", "nested/from.txt", "nested/to.txt", "snapshot.txt"]
    for (const file of [...expectedFiles, "edit.txt"]) await writeFile(path.join(directory, file), "new text\n")
    const time = { created: 1 }
    const tool = (name: string, input: Record<string, unknown>) => ({
      type: "tool", name, id: name, time,
      state: { status: "completed", input, content: [{ type: "text", text: "ok" }] },
    })
    const decode = Schema.decodeUnknownSync(SessionMessage.Info)
    const messages = [
      decode({ id: "msg_user", type: "user", time, text: "Edit the notes" }),
      decode({ id: "msg_assistant", type: "assistant", time, agent: "build", model: { id: "fixture", providerID: "fixture" },
        snapshot: { files: ["snapshot.txt"] },
        content: [
          tool("edit", { path: "./edit.txt", oldString: "old", newString: "new text" }),
          tool("write", { path: "write.txt", content: "new text\n" }),
          tool("patch", { patchText: [
            "*** Begin Patch", "*** Add File: added.txt", "+new text", "*** Delete File: removed.txt",
            "*** Update File: from.txt", "*** Move to: to.txt", "@@", "-old", "+new text", "*** End Patch",
          ].join("\n") }),
          tool("write", { path: "../../external.txt", content: "outside" }),
        ],
      }),
    ]
    const touched = extractCurrentTurnTouchedFiles({ messages, directory, sessionDirectory })
    expect([...touched].sort()).toEqual(expectedFiles.sort())

    const result = await subdirectoryScope(directory, sessionDirectory, touched)
    expect(result.kind).toBe("ok")
    if (result.kind !== "ok") return
    expect(result.patches.map((patch) => patch.file).sort()).toEqual(expectedFiles)
    const hunks = Object.values(buildDeterministicGraph({ patches: result.patches }).hunks)
    const provenance = deriveSessionProvenance({ messages, hunks, directory, sessionDirectory })
    for (const hunk of hunks) expect(provenance[hunk.id]?.kind).toBe("session")
  }),
)

test("branch rename metadata compares the same merge base as the review diff", () =>
  withRepo(async (directory, git) => {
    await writeFile(path.join(directory, "original.txt"), "original text\n")
    git("add", ".")
    git("commit", "-m", "base")
    git("branch", "feature")
    git("rm", "original.txt")
    git("commit", "-m", "remove original on main")
    git("checkout", "feature")
    git("mv", "original.txt", "renamed.txt")
    expect(git("diff", "--name-status", "main")).toBe("A\trenamed.txt\n")
    expect(await Effect.runPromise(loadRenames(directory, { mode: "branch", base: "main" }))).toEqual(new Map([["renamed.txt", "original.txt"]]))
  }),
)
