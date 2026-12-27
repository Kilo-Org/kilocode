import { describe, expect, test } from "bun:test"
import type { KiloClient } from "@kilocode/sdk/v2"
import {
  isAmbiguousSwitchFailure,
  organizationSwitchError,
  startKiloOrganizationSwitch,
} from "../../src/kilocode/components/kilo-organization-switch"

function mockClient(overrides: {
  start?: (...args: unknown[]) => Promise<unknown>
  set?: (...args: unknown[]) => Promise<unknown>
  cancel?: (...args: unknown[]) => Promise<unknown>
}): KiloClient {
  return {
    kilo: {
      organization: {
        start: overrides.start ?? (async () => ({ data: { status: "completed" } })),
        set: overrides.set ?? (async () => ({ data: true })),
        complete: async () => ({ data: true }),
        cancel: overrides.cancel ?? (async () => ({ data: true })),
      },
    },
  } as unknown as KiloClient
}

describe("startKiloOrganizationSwitch", () => {
  test("returns completed on fast-path silent/cached organization switch", async () => {
    const calls: unknown[] = []
    const client = mockClient({
      start: async (input) => {
        calls.push(input)
        return { data: { status: "completed" } }
      },
    })
    const res = await startKiloOrganizationSwitch({
      client,
      organizationId: "11111111-1111-4111-8111-111111111111",
      signal: AbortSignal.timeout(5_000),
    })
    expect(res).toEqual({ status: "completed" })
    expect(calls).toEqual([{ organizationId: "11111111-1111-4111-8111-111111111111", scope: "policy", flow: "auto" }])
  })

  test("returns pending device challenge for headless/SSO organization switch", async () => {
    const challenge = {
      status: "pending" as const,
      attemptID: "att-1",
      kind: "device" as const,
      url: "https://uts.kiloapps.io/device",
      completeUrl: "https://uts.kiloapps.io/device#user_code=BCDF-GHJK",
      code: "BCDF-GHJK",
      expiresAt: 1_700_000_000_000,
    }
    const client = mockClient({ start: async () => ({ data: challenge }) })
    const res = await startKiloOrganizationSwitch({
      client,
      organizationId: "22222222-2222-4222-8222-222222222222",
      signal: AbortSignal.timeout(5_000),
    })
    expect(res).toEqual({ status: "pending", challenge })
  })

  test("falls back to legacy organization.set when start endpoint returns 404", async () => {
    const setCalls: unknown[] = []
    const client = mockClient({
      start: async () => ({ error: { message: "Not Found" }, response: { status: 404 } }),
      set: async (input) => {
        setCalls.push(input)
        return { data: true }
      },
    })
    const res = await startKiloOrganizationSwitch({
      client,
      organizationId: "22222222-2222-4222-8222-222222222222",
      signal: AbortSignal.timeout(5_000),
    })
    expect(res).toEqual({ status: "completed" })
    expect(setCalls).toEqual([{ organizationId: "22222222-2222-4222-8222-222222222222", scope: "policy" }])
  })

  test("surfaces typed failure payload when start fails with non-404 status", async () => {
    const client = mockClient({
      start: async () => ({ error: { error: "rate_limited", retryAfterSeconds: 12 }, response: { status: 409 } }),
    })
    const res = await startKiloOrganizationSwitch({
      client,
      organizationId: "22222222-2222-4222-8222-222222222222",
      signal: AbortSignal.timeout(5_000),
    })
    expect(res).toEqual({
      status: "failed",
      error: { error: "rate_limited", retryAfterSeconds: 12 },
      httpStatus: 409,
    })
  })

  test("cancels a pending server attempt with full scope params if the caller signal aborted before start settled", async () => {
    const cancelled: unknown[] = []
    const ctrl = new AbortController()
    const client = mockClient({
      start: async () => {
        ctrl.abort()
        return {
          data: {
            status: "pending",
            attemptID: "att-aborted",
            kind: "device",
            url: "https://uts.test/device",
            code: "BCDF-GHJK",
            expiresAt: Date.now() + 60_000,
          },
          response: new Response(null, { status: 200 }),
        }
      },
      cancel: async (params) => {
        cancelled.push(params)
        return { data: true, response: new Response(null, { status: 200 }) }
      },
    })
    const res = await startKiloOrganizationSwitch({ client, organizationId: "org-1", signal: ctrl.signal })
    expect(res.status).toBe("failed")
    if (res.status === "failed") {
      expect(res.error).toBeInstanceOf(DOMException)
      expect((res.error as DOMException).name).toBe("AbortError")
      expect(res.httpStatus).toBeUndefined()
    }
    expect(cancelled).toEqual([{ attemptID: "att-aborted", scope: "policy" }])
  })

  test("cancels unscoped policy attempt only on ambiguous aborted start errors, never on definitive 4xx refusals", async () => {
    const cancelled: unknown[] = []
    const ctrlAmbiguous = new AbortController()
    const ambiguousClient = mockClient({
      start: async () => {
        ctrlAmbiguous.abort()
        return { error: new DOMException("Aborted", "AbortError"), response: undefined }
      },
      cancel: async (params) => {
        cancelled.push(params)
        return { data: true, response: new Response(null, { status: 200 }) }
      },
    })
    const r1 = await startKiloOrganizationSwitch({
      client: ambiguousClient,
      organizationId: "org-1",
      signal: ctrlAmbiguous.signal,
    })
    expect(r1.status).toBe("failed")
    expect(cancelled).toEqual([{ scope: "policy" }])

    const cancelledDefinitive: unknown[] = []
    const ctrlBusy = new AbortController()
    const busyClient = mockClient({
      start: async () => {
        ctrlBusy.abort()
        return { error: { error: "account_busy" }, response: new Response(null, { status: 409 }) }
      },
      cancel: async (params) => {
        cancelledDefinitive.push(params)
        return { data: true, response: new Response(null, { status: 200 }) }
      },
    })
    const r2 = await startKiloOrganizationSwitch({
      client: busyClient,
      organizationId: "org-1",
      signal: ctrlBusy.signal,
    })
    expect(r2).toEqual({ status: "failed", error: { error: "account_busy" }, httpStatus: 409 })
    expect(cancelledDefinitive).toEqual([])
  })
})

describe("organizationSwitchError & ambiguity detection", () => {
  test("maps managed error codes, HTTP 401 inactive status, and preserves explicit AccountContextError messages", () => {
    expect(organizationSwitchError({ error: "denied" }, "fallback")).toBe(
      "The organization policy change was not approved in your browser.",
    )
    expect(organizationSwitchError({ error: "denied", message: "Kilo denied access" }, "fallback")).toBe(
      "The organization policy change was not approved in your browser.",
    )
    expect(organizationSwitchError({ error: "expired" }, "fallback")).toContain("expired")
    expect(organizationSwitchError({ error: "browser_unavailable" }, "fallback")).toContain("browser")
    expect(organizationSwitchError({ error: "account_mismatch" }, "fallback")).toContain("same Kilo account")
    expect(organizationSwitchError({ error: "organization_access_blocked" }, "fallback")).toContain("blocked")
    expect(organizationSwitchError(undefined, "fallback", 401)).toContain("inactive")
    expect(organizationSwitchError({ error: "store_unavailable" }, "fallback")).toContain("store")
    expect(organizationSwitchError({ error: "unavailable" }, "fallback")).toContain("unavailable")
    expect(organizationSwitchError({ error: "invalid_request" }, "fallback")).toContain("no longer valid")
    expect(organizationSwitchError({ error: "not_available_in_this_mode" }, "fallback")).toContain("not available")
    expect(organizationSwitchError({ error: "rate_limited", retryAfterSeconds: 9 }, "fallback")).toContain("9 seconds")
    expect(organizationSwitchError({ error: "rate_limited" }, "fallback")).toContain("shortly")
    expect(organizationSwitchError({ message: "Access blocked by org policy" }, "fallback")).toBe(
      "Access blocked by org policy",
    )
    expect(organizationSwitchError({ error: "unknown_code" }, "Failed to switch team")).toBe("Failed to switch team")
  })

  test("marks revocation_pending, 5xx, missing response, and aborts as ambiguous", () => {
    expect(isAmbiguousSwitchFailure({ error: "revocation_pending" }, 409, false)).toEqual({
      ambiguous: true,
      pendingRevocation: true,
    })
    expect(isAmbiguousSwitchFailure({ error: "denied" }, 409, false)).toEqual({
      ambiguous: false,
      pendingRevocation: false,
    })
    expect(isAmbiguousSwitchFailure(undefined, undefined, false).ambiguous).toBe(true)
    expect(isAmbiguousSwitchFailure(new DOMException("Aborted", "AbortError"), 409, false).ambiguous).toBe(true)
    expect(isAmbiguousSwitchFailure(undefined, 503, false).ambiguous).toBe(true)
    expect(isAmbiguousSwitchFailure(undefined, 409, true).ambiguous).toBe(true)
  })
})
