import { describe, expect, test } from "bun:test"
import { environment } from "../src/server"
import {
  persistWorkspaceOrganization,
  validWorkspaceOrganization,
  watchWorkspaceOrganization,
  workspaceOrganizationEnv,
  WORKSPACE_ORGANIZATION_KEY,
  WORKSPACE_ORGANIZATION_NAME_KEY,
} from "../src/workspace-organization"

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

function memory(initial: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(initial))
  const updates: [string, unknown][] = []
  const written = { next: Promise.withResolvers<void>() }
  return {
    values,
    updates,
    written,
    get: (key: string) => values.get(key),
    update: async (key: string, value: unknown) => {
      updates.push([key, value])
      if (value === undefined) values.delete(key)
      else values.set(key, value)
      written.next.resolve()
    },
  }
}

describe("persistWorkspaceOrganization", () => {
  test("saves only Personal or an organization UUID with a trimmed non-empty name", async () => {
    const state = memory()
    await persistWorkspaceOrganization(state, org.toUpperCase(), "  Acme  ")
    expect(state.updates).toEqual([
      [WORKSPACE_ORGANIZATION_KEY, org],
      [WORKSPACE_ORGANIZATION_NAME_KEY, "Acme"],
    ])
    await persistWorkspaceOrganization(state, null, "Acme")
    expect(state.values.get(WORKSPACE_ORGANIZATION_KEY)).toBe("personal")
    expect(state.values.has(WORKSPACE_ORGANIZATION_NAME_KEY)).toBe(false)
    await persistWorkspaceOrganization(state, org, "   ")
    expect(state.values.has(WORKSPACE_ORGANIZATION_NAME_KEY)).toBe(false)
  })

  test("refuses a malformed organization before any write", async () => {
    const state = memory()
    await expect(persistWorkspaceOrganization(state, "team-name", "Acme")).rejects.toThrow(
      "Invalid workspace organization",
    )
    await expect(persistWorkspaceOrganization(state, 42, undefined)).rejects.toThrow("Invalid workspace organization")
    expect(state.updates).toEqual([])
  })
})

describe("watchWorkspaceOrganization", () => {
  function connection() {
    let listener: ((event: { type: string; data: Record<string, unknown> }) => void) | undefined
    return {
      emit: (event: { type: string; data: Record<string, unknown> }) => listener?.(event),
      value: {
        state: () => "connected" as const,
        onEvent: (next: (event: { type: string; data: Record<string, unknown> }) => void) => {
          listener = next
          return () => {
            listener = undefined
          }
        },
        onState: () => () => {},
      },
    }
  }

  test("a server-confirmed sign-out clears the saved organization so a later account never inherits it", async () => {
    const state = memory({ [WORKSPACE_ORGANIZATION_KEY]: org, [WORKSPACE_ORGANIZATION_NAME_KEY]: "Acme" })
    const reads: unknown[] = [
      { authenticated: true, organizationID: org, server: "managed", uts: { state: "signed_in", displayName: "U" } },
      { authenticated: false, organizationID: null, server: "managed", uts: { state: "signed_out" } },
    ]
    const fake = connection()
    const watcher = watchWorkspaceOrganization({
      state,
      connection: fake.value as never,
      status: async () => reads.shift(),
      log: () => {},
    })
    // The first read (signed in on the saved organization) starts on connect and writes nothing.
    expect(reads.length).toBe(1)
    expect(state.updates).toEqual([])

    fake.emit({ type: "credential.switched", data: { integrationID: "kilo" } })
    await state.written.next.promise
    expect(reads.length).toBe(0)
    expect(state.updates.every(([, value]) => value === undefined)).toBe(true)
    expect(state.values.has(WORKSPACE_ORGANIZATION_KEY)).toBe(false)
    expect(state.values.has(WORKSPACE_ORGANIZATION_NAME_KEY)).toBe(false)
    watcher.dispose()
  })
})
