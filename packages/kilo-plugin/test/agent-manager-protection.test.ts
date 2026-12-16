import { describe, expect, test } from "bun:test"
import { assertMutablePath, MESSAGE } from "../src/agent-manager/protection"

describe("Agent Manager state protection", () => {
  test("matches a differently cased state path on a case-insensitive filesystem", () => {
    if (process.platform !== "win32" && process.platform !== "darwin") return
    expect(() => assertMutablePath("/workspace/.KILO2/AGENT-MANAGER.JSON")).toThrow(MESSAGE)
  })

  test("rejects direct edits to the current and legacy Agent Manager state", () => {
    expect(() => assertMutablePath("/workspace/.kilo2/agent-manager.json")).toThrow(MESSAGE)
    expect(() => assertMutablePath("/workspace/.kilo/agent-manager.json")).toThrow(MESSAGE)
    expect(() => assertMutablePath("C:\\workspace\\.kilo2\\agent-manager.json")).toThrow(MESSAGE)
  })

  test("allows ordinary project files", () => {
    expect(() => assertMutablePath("/workspace/.kilo2/settings.json")).not.toThrow()
    expect(() => assertMutablePath("/workspace/config/agent-manager.json")).not.toThrow()
    expect(() => assertMutablePath("/workspace/src/agent-manager.json")).not.toThrow()
  })
})
describe("file tool targets", () => {
  test("preserves write and edit paths for the session's file resolver", async () => {
    const { toolTargets } = await import("../src/agent-manager/guard")
    for (const path of [".kilo2/agent-manager.json", "~/.kilo2/agent-manager.json", "local:/workspace/.kilo/agent-manager.json"]) {
      expect(toolTargets("write", { path }, false)).toEqual({ read: false, paths: [path] })
      expect(toolTargets("edit", { path }, true)).toEqual({ read: false, paths: [path] })
    }
  })

  test("reads add, delete, update, and move paths from a patch", async () => {
    const { toolTargets } = await import("../src/agent-manager/guard")
    const patch = [
      "*** Begin Patch",
      "*** Add File: .kilo2/agent-manager.json",
      "+{}",
      "*** Update File: src/a.ts",
      "*** Move to: .kilo/agent-manager.json",
      "@@",
      "-a",
      "+b",
      "*** Delete File: docs/old.md",
      "*** End Patch",
    ].join("\n")
    expect(toolTargets("patch", { patchText: patch }, false)?.paths).toEqual([
      ".kilo2/agent-manager.json",
      "src/a.ts",
      ".kilo/agent-manager.json",
      "docs/old.md",
    ])
  })

  test("ignores tools and inputs that cannot carry a path", async () => {
    const { toolTargets } = await import("../src/agent-manager/guard")
    expect(toolTargets("read", { path: ".kilo2/agent-manager.json" }, false)).toBeUndefined()
    expect(toolTargets("read", { path: "skill://example/SKILL.md" }, true)).toBeUndefined()
    expect(toolTargets("patch", { patchText: "not a patch" }, true)).toBeUndefined()
    expect(toolTargets("write", { path: 42 }, true)).toBeUndefined()
  })
})
