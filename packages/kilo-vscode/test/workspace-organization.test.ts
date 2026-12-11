import { describe, expect, test } from "bun:test"
import { environment } from "../src/server"
import { validWorkspaceOrganization, workspaceOrganizationEnv } from "../src/workspace-organization"

const org = "11111111-2222-3333-4444-555555555555"

describe("workspaceOrganizationEnv", () => {
  test("passes window scope always and the saved organization only when valid", () => {
    expect(workspaceOrganizationEnv(org)).toEqual({ KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: org })
    expect(workspaceOrganizationEnv("personal")).toEqual({
      KILO_ORGANIZATION_SCOPE: "window",
      KILO_ORGANIZATION_ID: "personal",
    })
    expect(workspaceOrganizationEnv(undefined)).toEqual({ KILO_ORGANIZATION_SCOPE: "window" })
    expect(workspaceOrganizationEnv("not-an-org")).toEqual({ KILO_ORGANIZATION_SCOPE: "window" })
    expect(workspaceOrganizationEnv("")).toEqual({ KILO_ORGANIZATION_SCOPE: "window" })
  })

  test("accepts only personal or a UUID as a saved selection", () => {
    expect(validWorkspaceOrganization("personal")).toBe(true)
    expect(validWorkspaceOrganization(org)).toBe(true)
    expect(validWorkspaceOrganization(org.toUpperCase())).toBe(true)
    expect(validWorkspaceOrganization("team-name")).toBe(false)
    expect(validWorkspaceOrganization(undefined)).toBe(false)
  })
})

describe("server environment organization ownership", () => {
  test("drops inherited organization variables and takes the extension's own", () => {
    const env = environment(
      { KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: org, KILO_CLIENT: "shell" },
      { KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: "personal" },
    )
    expect(env.KILO_ORGANIZATION_SCOPE).toBe("window")
    expect(env.KILO_ORGANIZATION_ID).toBe("personal")
    expect(env.KILO_CLIENT).toBe("vscode")
  })

  test("an inherited organization never reaches the server without the extension's setting", () => {
    const env = environment({ KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: org }, {})
    expect(env.KILO_ORGANIZATION_SCOPE).toBeUndefined()
    expect(env.KILO_ORGANIZATION_ID).toBeUndefined()
  })
})
