import { describe, expect, it } from "bun:test"
import { organizationEnv } from "../../src/services/cli-backend/workspace-organization"

describe("organizationEnv", () => {
  it("keeps every window's organization in its own CLI and restores the workspace's last choice", () => {
    const org = "0b6f6a5e-8d0c-4f9a-9b1e-2c3d4e5f6a7b"
    expect(organizationEnv(org)).toStrictEqual({ KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: org })
    expect(organizationEnv("personal")).toStrictEqual({
      KILO_ORGANIZATION_SCOPE: "window",
      KILO_ORGANIZATION_ID: "personal",
    })
  })

  it("clears an inherited organization when the workspace has no valid remembered one", () => {
    for (const saved of [undefined, null, 42, "", "not-an-organization"]) {
      const env = { KILO_ORGANIZATION_ID: "0b6f6a5e-8d0c-4f9a-9b1e-2c3d4e5f6a7b", ...organizationEnv(saved) }
      expect(env).toStrictEqual({ KILO_ORGANIZATION_ID: undefined, KILO_ORGANIZATION_SCOPE: "window" })
    }
  })
})
