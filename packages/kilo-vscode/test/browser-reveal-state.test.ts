import { describe, expect, test } from "bun:test"
import { revealOnPanel, shouldReveal } from "../src/agent-manager/browser-reveal"

describe("browser panel reveal", () => {
  test("selects the panel for an explicit navigation in the shown project", () => {
    expect(shouldReveal({ projectId: "project" }, true, "project")).toBe(true)
    expect(revealOnPanel({ projectId: "project" }, true, "project")).toBe(true)
  })

  test("ignores stream updates, console messages and replay without navigation", () => {
    expect(shouldReveal({ projectId: "project" }, false, "project")).toBe(false)
    expect(revealOnPanel({ projectId: "project" }, false, "project")).toBe(false)
  })

  test("ignores another project and entries without a project", () => {
    expect(shouldReveal({ projectId: "other" }, true, "project")).toBe(false)
    expect(shouldReveal({ projectId: undefined }, true, "project")).toBe(false)
    expect(shouldReveal({ projectId: "project" }, true, undefined)).toBe(false)
  })
})
