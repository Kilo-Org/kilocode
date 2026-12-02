import { describe, expect, it } from "bun:test"
import { IDE_ENROLLMENT_HANDOFF, isIdeEnrollmentHandoff } from "../../src/ide-enrollment"

describe("IDE enrollment handoff", () => {
  it("accepts the marker on the extension root path", () => {
    expect(isIdeEnrollmentHandoff("/kilocode", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(true)
  })

  it("ignores other paths", () => {
    expect(isIdeEnrollmentHandoff("/kilocode/s/abc", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(false)
    expect(isIdeEnrollmentHandoff("/kilocode/switch", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(false)
  })

  it("ignores links without the marker", () => {
    expect(isIdeEnrollmentHandoff("/kilocode", "")).toBe(false)
    expect(isIdeEnrollmentHandoff("/kilocode", "handoff=other")).toBe(false)
  })
})
