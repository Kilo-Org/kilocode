import { describe, expect, it } from "bun:test"
import { organizationEnv } from "../../src/services/cli-backend/workspace-organization"

describe("organizationEnv", () => {
  it("keeps every window's organization in its own CLI and restores the workspace's last choice", () => {
    const org = "0b6f6a5e-8d0c-4f9a-9b1e-2c3d4e5f6a7b"
    expect(organizationEnv(org)).toEqual({ KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: org })
    expect(organizationEnv("personal")).toEqual({ KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: "personal" })
  })

  it("starts from the shared selection when the workspace has no valid remembered organization", () => {
    for (const saved of [undefined, null, 42, "", "not-an-organization"])
      expect(organizationEnv(saved)).toEqual({ KILO_ORGANIZATION_SCOPE: "window" })
  })
})
