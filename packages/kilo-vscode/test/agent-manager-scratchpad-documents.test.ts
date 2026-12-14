import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"
import { ScratchpadDocuments, editorPath, scratchpadDirectory } from "../src/agent-manager/coordination/scratchpad"
import { documentExists, plansDir, readDocument } from "../src/documents/document-reader"
import type { ScratchpadMessage } from "../src/shared/agent-documents"

test("a child lists, previews and reveals only its epic, and sees new nested notes while watching", async () => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "am-scratchpad-")))
  const home = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = root
  const repo = path.join(root, "project")
  mkdirSync(repo)
  const state = new WorktreeStateManager(repo, () => undefined)
  const folder = path.join(path.dirname(plansDir()), "scratchpads", "ses_parent")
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
    state.addSession("ses_parent", null)
    state.addSession("ses_child", null, "ses_parent")
    state.addSession("ses_other", null)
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
    await state.flush()
    if (home === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = home
    rmSync(root, { recursive: true, force: true })
  }
})
