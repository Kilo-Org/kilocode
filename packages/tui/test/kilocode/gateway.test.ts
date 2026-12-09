import { describe, expect, test } from "bun:test"
import { accountOptions, usageDetailsUrl } from "../../src/kilocode/gateway"
import { createAppFixture } from "../fixture/app"
import { directory, json } from "../fixture/tui-client"

const location = { directory }
const organizations = [
  { id: "acme", name: "Acme", role: "owner" },
  { id: "beta", name: "Beta" },
]

test("lists the personal account and the teams like v1, and marks the current account", () => {
  expect(accountOptions({ email: "a@example.test", organizations, hasPersonalAccount: true, organizationID: null }, "acme"))
    .toEqual([
      { title: "Personal Account", value: null, description: undefined, category: "Accounts" },
      { title: "Acme", value: "acme", description: "→ (current) owner", category: "Teams" },
      { title: "Beta", value: "beta", description: undefined, category: "Teams" },
    ])
  expect(
    accountOptions({ email: "a@example.test", organizations, hasPersonalAccount: true, organizationID: null }, null)[0],
  ).toMatchObject({ title: "Personal Account", description: "→ (current)" })
})

test("hides the personal account when the profile has none", () => {
  const profile = { email: "a@example.test", organizations, hasPersonalAccount: false, organizationID: "beta" }
  expect(accountOptions(profile, "beta").map((option) => option.title)).toEqual(["Acme", "Beta"])
  expect(accountOptions({ ...profile, organizations: [] }, null)).toEqual([])
})

test("builds the team usage details URL and falls back to the personal URL", () => {
  expect(usageDetailsUrl("acme")).toBe("https://app.kilo.ai/organizations/acme/usage-details")
  expect(usageDetailsUrl(null)).toBe("https://app.kilo.ai/usage")
  expect(usageDetailsUrl(undefined)).toBe("https://app.kilo.ai/usage")
  expect(usageDetailsUrl("")).toBe("https://app.kilo.ai/usage")
})

function failingGateway(type: "unauthorized" | "failed" | "forbidden") {
  return (url: URL) => {
    if (url.pathname === "/api/integration")
      return json({
        location,
        data: [{ id: "kilo", name: "Kilo Gateway", methods: [], connections: [] }],
      })
    if (url.pathname === "/api/rpc/kilocode.privacy/get") return json({ output: { enabled: false } })
    // The local-only refusal is the endpoint's declared ForbiddenError, not an RPC-level failure.
    if (type === "forbidden" && url.pathname.startsWith("/api/rpc/kilocode.gateway/"))
      return json({ _tag: "ForbiddenError", message: "Managed account changes require a local request" }, { status: 403 })
    if (url.pathname === "/api/rpc/kilocode.gateway/authStatus")
      return json({ output: { authenticated: true, organizationID: null, server: "https://api.kilo.ai" } })
    if (url.pathname === "/api/rpc/kilocode.gateway/profile")
      return json({ _tag: "RpcError", type, message: type === "unauthorized" ? "Invalid token" : "500" }, { status: 400 })
    if (url.pathname === "/api/rpc/kilocode.gateway/balance") return json({ output: { balance: null } })
    if (url.pathname === "/api/rpc/kilocode.gateway/kiloPass") return json({ output: null })
    if (url.pathname === "/api/rpc/kilocode.gateway/modes") return json({ output: [] })
  }
}

const normalized = (frame: string) => frame.replace(/[┃\s]+/g, " ")

function profileGateway(profile: Record<string, unknown>) {
  return (url: URL) => {
    if (url.pathname === "/api/integration")
      return json({ location, data: [{ id: "kilo", name: "Kilo Gateway", methods: [], connections: [] }] })
    if (url.pathname === "/api/rpc/kilocode.privacy/get") return json({ output: { enabled: false } })
    if (url.pathname === "/api/rpc/kilocode.gateway/authStatus")
      return json({
        output: { authenticated: true, organizationID: profile.organizationID ?? null, server: "https://api.kilo.ai" },
      })
    if (url.pathname === "/api/rpc/kilocode.gateway/profile") return json({ output: profile })
    if (url.pathname === "/api/rpc/kilocode.gateway/organization.set") return json({ output: {} })
    if (url.pathname === "/api/rpc/kilocode.gateway/balance") return json({ output: { balance: null } })
    if (url.pathname === "/api/rpc/kilocode.gateway/kiloPass") return json({ output: null })
    if (url.pathname === "/api/rpc/kilocode.gateway/modes") return json({ output: [] })
  }
}

describe("TUI /profile and /teams error handling", () => {
  test("/profile names an active team that is not in the selectable list", async () => {
    for (const [profile, team] of [
      [
        {
          email: "a@example.test",
          organizations: [],
          hasPersonalAccount: false,
          organizationID: "org_hidden",
          organizationName: "Hidden Team",
        },
        "Hidden Team",
      ],
      [
        { email: "a@example.test", organizations: [], hasPersonalAccount: false, organizationID: "org_hidden" },
        "org_hidden",
      ],
    ] as const) {
      await using app = await createAppFixture({ fetch: profileGateway(profile) })
      await app.ready
      await app.waitForFrame((frame) => frame.includes("ctrl+p commands"))
      await app.mockInput.typeText("/profile")
      await app.waitForFrame((frame) => frame.includes("View your Kilo Gateway profile"))
      app.mockInput.pressEnter()
      await app.waitForFrame((frame) => normalized(frame).includes(`Team: ${team}`))
      expect(normalized(app.captureCharFrame())).not.toContain("Team: Personal")
    }
  })

  test("/teams still reaches Personal when the active team is not selectable", async () => {
    await using app = await createAppFixture({
      fetch: profileGateway({
        email: "a@example.test",
        organizations: [],
        hasPersonalAccount: true,
        organizationID: "org-old",
        organizationName: "Old Team",
      }),
    })
    await app.ready
    await app.waitForFrame((frame) => frame.includes("ctrl+p commands"))
    await app.mockInput.typeText("/teams")
    await app.waitForFrame((frame) => frame.includes("Switch between Kilo Gateway teams"))
    app.mockInput.pressEnter()
    await app.waitForFrame((frame) => normalized(frame).includes("Personal Account"))
    expect(normalized(app.captureCharFrame())).not.toContain("No Teams Available")
    app.mockInput.pressEnter()
    await app.waitForFrame((frame) => normalized(frame).includes("Switched to: Personal"))
  })

  test("/profile distinguishes a rejected login from an outage", async () => {
    await using rejected = await createAppFixture({ fetch: failingGateway("unauthorized") })
    await rejected.ready
    await rejected.waitForFrame((frame) => frame.includes("ctrl+p commands"))
    await rejected.mockInput.typeText("/profile")
    await rejected.waitForFrame((frame) => frame.includes("View your Kilo Gateway profile"))
    rejected.mockInput.pressEnter()
    await rejected.waitForFrame((frame) => normalized(frame).includes("Kilo did not accept your login"))
    expect(normalized(rejected.captureCharFrame())).toContain(
      "Kilo did not accept your login. It may have expired or been revoked. Run /connect or `kilo account login` to sign in again.",
    )

    await using outage = await createAppFixture({ fetch: failingGateway("failed") })
    await outage.ready
    await outage.waitForFrame((frame) => frame.includes("ctrl+p commands"))
    await outage.mockInput.typeText("/profile")
    await outage.waitForFrame((frame) => frame.includes("View your Kilo Gateway profile"))
    outage.mockInput.pressEnter()
    await outage.waitForFrame((frame) => normalized(frame).includes("Could not load your Kilo profile"))
    expect(normalized(outage.captureCharFrame())).toContain(
      "Could not load your Kilo profile. Kilo may be unreachable, try again later.",
    )
  })

  test("/teams distinguishes a rejected login from an outage", async () => {
    await using rejected = await createAppFixture({ fetch: failingGateway("unauthorized") })
    await rejected.ready
    await rejected.waitForFrame((frame) => frame.includes("ctrl+p commands"))
    await rejected.mockInput.typeText("/teams")
    await rejected.waitForFrame((frame) => frame.includes("Switch between Kilo Gateway teams"))
    rejected.mockInput.pressEnter()
    await rejected.waitForFrame((frame) => normalized(frame).includes("Kilo did not accept your login"))
    expect(normalized(rejected.captureCharFrame())).toContain(
      "Kilo did not accept your login. It may have expired or been revoked. Run /connect or `kilo account login` to sign in again.",
    )

    await using outage = await createAppFixture({ fetch: failingGateway("failed") })
    await outage.ready
    await outage.waitForFrame((frame) => frame.includes("ctrl+p commands"))
    await outage.mockInput.typeText("/teams")
    await outage.waitForFrame((frame) => frame.includes("Switch between Kilo Gateway teams"))
    outage.mockInput.pressEnter()
    await outage.waitForFrame((frame) => normalized(frame).includes("Could not load your Kilo teams"))
    expect(normalized(outage.captureCharFrame())).toContain(
      "Could not load your Kilo teams. Kilo may be unreachable, try again later.",
    )
  })

  test("/profile and /teams show the local-only refusal instead of an outage", async () => {
    for (const [command, ready] of [
      ["/profile", "View your Kilo Gateway profile"],
      ["/teams", "Switch between Kilo Gateway teams"],
    ] as const) {
      await using forbidden = await createAppFixture({ fetch: failingGateway("forbidden") })
      await forbidden.ready
      await forbidden.waitForFrame((frame) => frame.includes("ctrl+p commands"))
      await forbidden.mockInput.typeText(command)
      await forbidden.waitForFrame((frame) => frame.includes(ready))
      forbidden.mockInput.pressEnter()
      await forbidden.waitForFrame((frame) => normalized(frame).includes("only allows account management from its own host"))
      expect(normalized(forbidden.captureCharFrame())).toContain(
        "This Kilo server only allows account management from its own host. Sign in on that host with /connect or `kilo account login`.",
      )
    }
  })
})
