import { describe, expect, it } from "bun:test"
import { KiloControlPlaneWorkspace } from "../../../src/kilocode/control-plane/workspace"

describe("KiloControlPlaneWorkspace.findSequenceGap", () => {
  it("accepts an empty slice (the caller owns the not-found error)", () => {
    expect(KiloControlPlaneWorkspace.findSequenceGap([])).toBeUndefined()
  })

  it("accepts a log that starts at seq 0 and stays contiguous", () => {
    expect(KiloControlPlaneWorkspace.findSequenceGap([{ seq: 0 }])).toBeUndefined()
    expect(KiloControlPlaneWorkspace.findSequenceGap([{ seq: 0 }, { seq: 1 }, { seq: 2 }])).toBeUndefined()
  })

  it("rejects a log that does not start at seq 0", () => {
    expect(KiloControlPlaneWorkspace.findSequenceGap([{ seq: 5 }])).toBe(0)
    expect(KiloControlPlaneWorkspace.findSequenceGap([{ seq: 3 }, { seq: 4 }, { seq: 5 }])).toBe(0)
  })

  it("reports the index of the first internal gap", () => {
    expect(KiloControlPlaneWorkspace.findSequenceGap([{ seq: 0 }, { seq: 1 }, { seq: 3 }])).toBe(2)
    expect(KiloControlPlaneWorkspace.findSequenceGap([{ seq: 0 }, { seq: 2 }])).toBe(1)
  })
})
