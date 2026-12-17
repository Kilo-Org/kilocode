import { describe, expect, test } from "bun:test"
import { environment } from "../src/server"
import {
  persistWorkspaceOrganization,
  validWorkspaceOrganization,
  watchWorkspaceOrganization,
  savedWorkspaceOrganization,
  workspaceOrganizationEnv,
  LEGACY_WORKSPACE_ORGANIZATION_KEY,
  LEGACY_WORKSPACE_ORGANIZATION_NAME_KEY,
  WORKSPACE_ORGANIZATION_KEY,
} from "../src/workspace-organization"

const org = "11111111-aaaa-3333-bbbb-555555555555"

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
    expect(workspaceOrganizationEnv(undefined, org.toUpperCase())).toEqual({
      KILO_ORGANIZATION_SCOPE: "window",
      KILO_ORGANIZATION_WINDOW: org,
    })
    expect(workspaceOrganizationEnv(undefined, "not-a-window")).toEqual({ KILO_ORGANIZATION_SCOPE: "window" })
  })

  test("a remote window asks the server for the device flow; a local one never does", () => {
    expect(workspaceOrganizationEnv(org, undefined, true)).toEqual({
      KILO_ORGANIZATION_SCOPE: "window",
      KILO_ORGANIZATION_ID: org,
      KILO_VSCODE_REMOTE: "1",
    })
    expect(workspaceOrganizationEnv(org, undefined, false).KILO_VSCODE_REMOTE).toBeUndefined()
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

  test("an inherited remote flag never reaches a local window's server", () => {
    expect(environment({ KILO_VSCODE_REMOTE: "1" }, {}).KILO_VSCODE_REMOTE).toBeUndefined()
    expect(environment({}, { KILO_VSCODE_REMOTE: "1" }).KILO_VSCODE_REMOTE).toBe("1")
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
  const waiters = new Map<string, PromiseWithResolvers<void>>()
  const waiter = (key: string) => {
    const found = waiters.get(key) ?? Promise.withResolvers<void>()
    waiters.set(key, found)
    return found
  }
  return {
    values,
    updates,
    wrote: (key: string) => waiter(key).promise,
    get: (key: string) => values.get(key),
    update: async (key: string, value: unknown) => {
      updates.push([key, value])
      if (value === undefined) values.delete(key)
      else values.set(key, value)
      waiter(key).resolve()
    },
  }
}

describe("persistWorkspaceOrganization", () => {
  test("saves only Personal or an organization UUID with a trimmed non-empty name", async () => {
    const state = memory()
    await persistWorkspaceOrganization(state, org.toUpperCase(), "  Acme  ")
    // The ID and its name are one write, so a crash can never leave them out of sync.
    expect(state.updates[0]).toEqual([WORKSPACE_ORGANIZATION_KEY, { id: org, name: "Acme" }])
    expect(savedWorkspaceOrganization(state)).toEqual({ id: org, name: "Acme" })
    await persistWorkspaceOrganization(state, null, "Acme")
    expect(state.values.get(WORKSPACE_ORGANIZATION_KEY)).toEqual({ id: "personal" })
    await persistWorkspaceOrganization(state, org, "   ")
    expect(state.values.get(WORKSPACE_ORGANIZATION_KEY)).toEqual({ id: org })
  })

  test("reads the legacy two-key selection and replaces it on the next write", async () => {
    const state = memory({ [LEGACY_WORKSPACE_ORGANIZATION_KEY]: org, [LEGACY_WORKSPACE_ORGANIZATION_NAME_KEY]: "Acme" })
    expect(savedWorkspaceOrganization(state)).toEqual({ id: org, name: "Acme" })
    await persistWorkspaceOrganization(state, null, undefined)
    expect(state.values.has(LEGACY_WORKSPACE_ORGANIZATION_KEY)).toBe(false)
    expect(state.values.has(LEGACY_WORKSPACE_ORGANIZATION_NAME_KEY)).toBe(false)
    expect(savedWorkspaceOrganization(state)).toEqual({ id: "personal" })
  })

  test("the combined key wins over a stale legacy pair and an invalid saved ID is ignored", () => {
    const stale = memory({ [WORKSPACE_ORGANIZATION_KEY]: { id: "personal" }, [LEGACY_WORKSPACE_ORGANIZATION_KEY]: org })
    expect(savedWorkspaceOrganization(stale)).toEqual({ id: "personal" })
    expect(savedWorkspaceOrganization(memory({ [WORKSPACE_ORGANIZATION_KEY]: { id: "team-name" } }))).toBeUndefined()
    expect(savedWorkspaceOrganization(memory({ [LEGACY_WORKSPACE_ORGANIZATION_KEY]: "team-name" }))).toBeUndefined()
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
    const state = memory({
      [WORKSPACE_ORGANIZATION_KEY]: { id: org, name: "Acme" },
      [LEGACY_WORKSPACE_ORGANIZATION_KEY]: org,
    })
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
    await state.wrote(WORKSPACE_ORGANIZATION_KEY)
    expect(reads.length).toBe(0)
    expect(state.updates.every(([, value]) => value === undefined)).toBe(true)
    // The legacy pair is cleared before the combined key, so it can never resurface after a crash.
    expect(state.updates.at(-1)?.[0]).toBe(WORKSPACE_ORGANIZATION_KEY)
    expect(state.values.size).toBe(0)
    watcher.dispose()
  })

  test("notifies once when a legacy account is detected while signed out", async () => {
    const state = memory()
    const reads: unknown[] = [
      {
        authenticated: false,
        legacyAccount: true,
        organizationID: null,
        server: "managed",
        uts: { state: "signed_out", version: null },
      },
      {
        authenticated: false,
        legacyAccount: true,
        organizationID: null,
        server: "managed",
        uts: { state: "signed_out", version: null },
      },
    ]
    let notices = 0
    const fake = connection()
    const watcher = watchWorkspaceOrganization({
      state,
      connection: fake.value as never,
      status: async () => reads.shift(),
      log: () => {},
      onLegacyAccount: () => {
        notices++
      },
    })
    await state.wrote(WORKSPACE_ORGANIZATION_KEY)
    expect(notices).toBe(1)

    fake.emit({ type: "provider.updated", data: {} })
    await Promise.resolve()
    await Promise.resolve()
    expect(notices).toBe(1)
    watcher.dispose()
  })

  test("notifies once when a legacy account is first detected in an inactive UTS state", async () => {
    const state = memory()
    const reads: unknown[] = [
      {
        authenticated: false,
        legacyAccount: true,
        organizationID: null,
        server: "managed",
        uts: { state: "failed", reason: "inactive" },
      },
      {
        authenticated: false,
        legacyAccount: true,
        organizationID: null,
        server: "managed",
        uts: { state: "failed", reason: "inactive" },
      },
    ]
    let notices = 0
    const fake = connection()
    const watcher = watchWorkspaceOrganization({
      state,
      connection: fake.value as never,
      status: async () => reads.shift(),
      log: () => {},
      onLegacyAccount: () => {
        notices++
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(notices).toBe(1)

    fake.emit({ type: "provider.updated", data: {} })
    await Promise.resolve()
    await Promise.resolve()
    expect(notices).toBe(1)
    watcher.dispose()
  })

  test("does not notify when signed in or when no legacy account is present", async () => {
    const state = memory()
    const reads: unknown[] = [
      {
        authenticated: true,
        legacyAccount: true,
        organizationID: null,
        server: "managed",
        uts: { state: "signed_in", displayName: "U" },
      },
      {
        authenticated: false,
        legacyAccount: false,
        organizationID: null,
        server: "managed",
        uts: { state: "signed_out", version: null },
      },
    ]
    let notices = 0
    const fake = connection()
    const watcher = watchWorkspaceOrganization({
      state,
      connection: fake.value as never,
      status: async () => reads.shift(),
      log: () => {},
      onLegacyAccount: () => {
        notices++
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(notices).toBe(0)

    fake.emit({ type: "provider.updated", data: {} })
    await state.wrote(WORKSPACE_ORGANIZATION_KEY)
    expect(notices).toBe(0)
    watcher.dispose()
  })
})
