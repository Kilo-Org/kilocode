import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"
import { ScratchpadDocuments, editorPath, scratchpadDirectory } from "../src/agent-manager/coordination/scratchpad"
import { documentExists, plansDir, readDocument } from "../src/documents/document-reader"
import type { ScratchpadMessage } from "../src/shared/agent-documents"

function fixture() {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "am-scratchpad-")))
  const home = process.env.XDG_DATA_HOME
  const data = path.join(root, "data")
  process.env.XDG_DATA_HOME = data
  const repo = path.join(root, "project")
  mkdirSync(repo)
  const state = new WorktreeStateManager(repo, () => undefined)
  const folder = path.join(path.dirname(plansDir()), "scratchpads", "ses_parent")
  state.addSession("ses_parent", null)
  state.addSession("ses_child", null, "ses_parent")
  state.addSession("ses_other", null)
  mkdirSync(folder, { recursive: true })
  return {
    data,
    repo,
    state,
    folder,
    async dispose() {
      await state.flush()
      if (home === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = home
      rmSync(root, { recursive: true, force: true })
    },
  }
}

test("shared previews survive closing the coordinator but never cross checkouts", async () => {
  const input = fixture()
  try {
    const state = input.state
    const tree = state.addWorktree({ branch: "topic", path: path.join(input.repo, "topic"), parentBranch: "main" })
    state.moveSession("ses_parent", tree.id)
    state.addSession("ses_tab", tree.id, undefined, "ses_parent")
    const note = path.join(input.folder, "plan.md")
    writeFileSync(note, "Shared")
    expect(editorPath(state, "ses_tab", note)).toBe(note)
    state.closeSession("ses_parent", tree.id)
    expect(editorPath(state, "ses_tab", note)).toBe(note)
    state.addSession("ses_parent", null)
    expect(editorPath(state, "ses_tab", note)).toBeUndefined()
    state.moveSession("ses_tab", null)
    expect(editorPath(state, "ses_tab", note)).toBeUndefined()
  } finally {
    await input.dispose()
  }
})

test.each(["scratchpads", "session"])("does not expose a missing or linked %s directory", async (level) => {
  const input = fixture()
  try {
    const dir = level === "scratchpads" ? path.dirname(input.folder) : input.folder
    rmSync(dir, { recursive: true })
    expect(scratchpadDirectory(input.state, "ses_child")).toBeUndefined()
    if (level === "scratchpads") mkdirSync(path.join(input.repo, "ses_parent"))
    symlinkSync(input.repo, dir, "junction")
    expect(scratchpadDirectory(input.state, "ses_child")).toBeUndefined()
  } finally {
    await input.dispose()
  }
})

test("an open panel discovers the first private note without creating a folder and hands it to the first worker", async () => {
  const input = fixture()
  const folder = path.join(input.folder, "..", "ses_other")
  const note = path.join(folder, "brief.md")
  const messages: ScratchpadMessage[] = []
  const added = Promise.withResolvers<ScratchpadMessage>()
  const pad = new ScratchpadDocuments(
    (message) => {
      messages.push(message)
      if (message.files.includes("brief.md")) added.resolve(message)
    },
    () => undefined,
    added.reject,
  )
  const list = {
    type: "agentManager.scratchpad.list",
    sessionId: "ses_other",
    projectId: "planning",
    watch: true,
  } as const
  try {
    rmSync(path.dirname(folder), { recursive: true })
    expect(scratchpadDirectory(input.state, "ses_other", true)).toBe(folder)
    await pad.handle(list, input.state)
    expect(messages).toMatchObject([{ files: [], directory: undefined }])
    expect(existsSync(path.dirname(folder))).toBe(false)
    mkdirSync(input.folder, { recursive: true })
    writeFileSync(path.join(input.folder, "unrelated.md"), "private")
    mkdirSync(folder)
    writeFileSync(note, "Original checklist")
    expect(await added.promise).toMatchObject({
      projectId: "planning",
      sessionId: "ses_other",
      directory: folder,
      files: ["brief.md"],
    })
    expect(editorPath(input.state, "ses_parent", note)).toBeUndefined()
    await pad.handle({ ...list, sessionId: "ses_parent", watch: false }, input.state)
    expect(messages.at(-1)?.files).toEqual(["unrelated.md"])
    messages.length = 0
    await pad.handle({ ...list, sessionId: "ses_parent", candidate: "ses_other", watch: false }, input.state)
    expect(messages).toHaveLength(2)
    expect(messages.find((message) => message.sessionId === "ses_other")?.files).toEqual(["brief.md"])
    expect(messages.find((message) => message.sessionId === "ses_parent")?.files).toEqual(["unrelated.md"])
    input.state.addSession("ses_first", null, "ses_other")
    await pad.handle({ ...list, sessionId: "ses_first", watch: false }, input.state)
    expect(messages.at(-1)).toMatchObject({ directory: folder, files: ["brief.md"] })
    expect(readDocument(input.repo, note, messages.at(-1)?.directory)).toMatchObject({ content: "Original checklist" })
  } finally {
    pad.dispose()
    await input.dispose()
  }
})

test("a child lists, previews and reveals only its epic, and sees new nested notes while watching", async () => {
  const input = fixture()
  const { repo, state, folder } = input
  const skill = path.join(folder, "skills", "check", "SKILL.md")
  const reveals: string[] = []
  const messages: ScratchpadMessage[] = []
  const added = Promise.withResolvers<ScratchpadMessage>()
  const pad = new ScratchpadDocuments(
    (message) => {
      messages.push(message)
      if (message.files.includes("skills/check/result.md")) added.resolve(message)
    },
    (dir) => reveals.push(dir),
    (error) => added.reject(error),
  )
  try {
    mkdirSync(path.dirname(skill), { recursive: true })
    writeFileSync(skill, "# Test the UI")
    writeFileSync(path.join(folder, "a.md"), "notes")
    writeFileSync(path.join(folder, "plan.md"), "plan")
    writeFileSync(path.join(folder, "AGENTS.md"), "instructions")
    const other = path.join(folder, "..", "ses_other")
    mkdirSync(other)
    writeFileSync(path.join(other, "private.md"), "other")
    symlinkSync(other, path.join(folder, "outside"), "junction")

    const dir = scratchpadDirectory(state, "ses_child")
    expect(dir).toBe(folder)
    expect(scratchpadDirectory(state, "ses_parent")).toBe(dir)
    expect(scratchpadDirectory(state, "unknown")).toBeUndefined()
    expect(readDocument(repo, skill, dir)).toEqual({ file: skill, kind: "text", content: "# Test the UI" })
    expect(editorPath(state, "ses_child", skill)).toBe(skill)
    expect(editorPath(state, "ses_other", skill)).toBeUndefined()
    expect(documentExists(repo, skill, scratchpadDirectory(state, "ses_other"))).toBe(false)
    expect(documentExists(repo, skill)).toBe(false)
    expect(documentExists(repo, path.join(folder, "outside", "private.md"), dir)).toBe(false)
    expect(editorPath(state, "ses_child", path.join(folder, "outside", "private.md"))).toBeUndefined()

    await pad.handle({ type: "agentManager.scratchpad.list", sessionId: "ses_child", watch: true }, state)
    expect(messages[0]?.files).toEqual(["AGENTS.md", "plan.md", "a.md", "skills/check/SKILL.md"])
    await pad.handle({ type: "agentManager.scratchpad.reveal", sessionId: "ses_child" }, state)
    expect(reveals).toEqual([dir!])
    writeFileSync(path.join(path.dirname(skill), "result.md"), "success")
    expect((await added.promise).sessionId).toBe("ses_child")
    await pad.handle({ type: "agentManager.scratchpad.list", sessionId: "ses_other", watch: false }, state)
    expect(messages.at(-1)?.files).toEqual(["private.md"])
  } finally {
    pad.dispose()
    await input.dispose()
  }
})

test("canonicalizes both the profile and absolute editor links before checking scratchpad ownership", async () => {
  const input = fixture()
  try {
    const profile = path.join(input.repo, "profile")
    symlinkSync(input.data, profile, "junction")
    process.env.XDG_DATA_HOME = profile
    const note = path.join(input.folder, "note.md")
    writeFileSync(note, "notes")
    const alias = path.join(input.repo, "notes")
    symlinkSync(input.folder, alias, "junction")
    const link = path.join(alias, "note.md")
    expect(editorPath(input.state, "ses_other", note)).toBeUndefined()
    expect(editorPath(input.state, "ses_other", link)).toBeUndefined()
    expect(editorPath(input.state, "ses_child", link)).toBe(note)
    expect(editorPath(input.state, "ses_other", path.join(alias, "missing", "new.md"))).toBeUndefined()
    const ordinary = path.join(input.repo, "ordinary.md")
    expect(editorPath(input.state, "ses_other", ordinary)).toBe(ordinary)
    writeFileSync(ordinary, "project notes")
    expect(editorPath(input.state, "ses_other", ordinary)).toBe(ordinary)
  } finally {
    await input.dispose()
  }
})

test("bounds scratchpad listing by depth and total entries, visiting shallow notes first", async () => {
  const input = fixture()
  const messages: ScratchpadMessage[] = []
  const pad = new ScratchpadDocuments(
    (message) => messages.push(message),
    () => undefined,
    (error) => {
      throw error
    },
  )
  const list = () =>
    pad.handle({ type: "agentManager.scratchpad.list", sessionId: "ses_child", watch: false }, input.state)
  try {
    const deep = path.join(input.folder, "nested/".repeat(12))
    mkdirSync(deep, { recursive: true })
    writeFileSync(path.join(deep, "deep.md"), "")
    writeFileSync(path.join(input.folder, "plan.md"), "")
    await list()
    expect(messages.at(-1)?.files).toEqual(["plan.md"])

    const many = path.join(input.folder, "many")
    mkdirSync(many)
    for (let i = 0; i < 520; i++) writeFileSync(path.join(many, `${i}.md`), "")
    await list()
    const files = messages.at(-1)!.files
    expect(files[0]).toBe("plan.md")
    expect(files.length).toBeGreaterThan(500)
    expect(files.length).toBeLessThanOrEqual(512)
  } finally {
    pad.dispose()
    await input.dispose()
  }
})
