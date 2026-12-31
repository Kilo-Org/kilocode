import { describe, expect, test } from "bun:test"
import {
  assertAbsent,
  assertPermissionPrompt,
  assertText,
  decode,
  deliberateFailure,
  finishedPattern,
  footer,
  hasDollar,
  normalize,
  relevant,
} from "../script/managed-policy/assertions"

describe("CLI/TUI transcript assertions", () => {
  test("normalizes terminal captures and isolates the transcript after the prompt", () => {
    expect(normalize("  hello\n\t world  ")).toBe("hello world")
    expect(relevant("old E2E 1: old new E2E 1: probe\nFinished X.", "E2E 1: probe")).toBe(
      "E2E 1: probe Finished X.",
    )
    expect(footer("line 1\n$0.005 · 3500%\n\nfooter")).toContain("3500%")
    expect(hasDollar("$0.005")).toBe(true)
    expect(hasDollar("3500%")).toBe(false)
    expect(decode(new TextEncoder().encode("abc"))).toBe("abc")
    expect(decode(undefined)).toBe("")
  })

  test("accepts allow, deny, and manual-ask evidence in the v2 TUI vocabulary", () => {
    expect(assertText("Finished BIN-01-neutral.", finishedPattern("BIN-01-neutral"), "allow")).toContain("Finished")
    expect(
      assertText(
        'Tool "read" failed: Blocked by your organization\'s policy Finished SH-01-shell-excluded.',
        /blocked by your organization's policy/i,
        "deny",
      ),
    ).toContain("Blocked by your organization's policy")
    expect(assertAbsent("Finished BIN-01-neutral.", /blocked by your organization/i, "allow")).toContain("Finished")
    expect(() =>
      assertAbsent("Blocked by your organization's policy", /blocked by your organization/i, "deny"),
    ).toThrow("Unexpected /blocked by your organization/i for deny")
    expect(assertPermissionPrompt("Permission required Allow once Reject", "manual ask")).toContain("Allow once")
  })

  test("rejects a deliberately failing assertion and surfaces the mismatch", () => {
    const rejection = deliberateFailure(
      "Finished DRILL-FAILING-ASSERTION.",
      /DELIBERATE-MISSING-MARKER-NEVER-PRESENT/,
      "deliberate",
    )
    expect(rejection).toContain("Expected /DELIBERATE-MISSING-MARKER-NEVER-PRESENT/ for deliberate")
    expect(() => deliberateFailure("Finished X.", /Finished X\./, "wrongly passing deliberate")).toThrow(
      "unexpectedly passed",
    )
    expect(() => assertText("Permission required", /blocked by your organization's policy/i, "deny")).toThrow(
      "Expected /blocked by your organization's policy/i for deny",
    )
    expect(() => assertPermissionPrompt("Permission required", "manual ask")).toThrow("did not offer Allow once")
  })
})
