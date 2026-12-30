/** @jsxImportSource @opentui/solid */
import type { IntegrationInfo } from "@opencode/client"
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onMount } from "solid-js"
import { DialogIntegration } from "../../src/component/dialog-integration"
import { failedDescription } from "../../src/kilocode/dialog-provider"
import { ConfigProvider } from "../../src/config"
import { ClientProvider } from "../../src/context/client"
import { DataProvider, useData } from "../../src/context/data"
import { Keymap } from "../../src/context/keymap"
import { LocationProvider } from "../../src/context/location"
import { ThemeProvider } from "../../src/context/theme"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { ToastProvider, useToast, type ToastContext } from "../../src/ui/toast"
import { emptyThemeSource } from "../fixture/fixture"
import { createApi, createEventStream, createFetch, json } from "../fixture/tui-client"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

const integration = (id: string, name: string, metadata?: IntegrationInfo["metadata"]): IntegrationInfo => ({
  id,
  name,
  methods: [{ type: "key", label: `${name} key` }],
  connections: [],
  ...(metadata ? { metadata } : {}),
})

const services = [
  integration("opencode-go", "OpenCode Go"),
  integration("mistral", "Mistral"),
  integration("openai", "OpenAI"),
  integration("opencode", "OpenCode Console"),
  integration("anthropic", "Anthropic"),
  integration("kilo", "Kilo Gateway"),
]

test("lists Kilo first under Popular and OpenCode under Services, as v1", async () => {
  const app = await renderDialog(services)
  try {
    const rows = lines(app.captureCharFrame(), [
      "Popular",
      "Services",
      "OpenAI / Codex",
      ...services.map((item) => item.name),
    ])
    expect(rows).toEqual([
      "Popular",
      "Kilo Gateway",
      "Anthropic",
      "OpenAI / Codex",
      "Services",
      "Mistral",
      "OpenCode Console",
    ])
    expect(app.captureCharFrame()).not.toContain("OpenCode Go") // Go is hidden without a saved key.
    // Kilo is preselected: enter opens its key prompt with the v1 hint.
    app.mockInput.pressEnter()
    await app.waitForFrame((frame) => frame.includes("Kilo Gateway key") && frame.includes("https://kilo.ai/gateway"))
  } finally {
    app.renderer.destroy()
  }
})

test("lists OpenCode Go when it has a saved credential", async () => {
  const app = await renderDialog([
    {
      ...integration("opencode-go", "OpenCode Go"),
      connections: [{ type: "credential", method: "key", id: "cred_go", label: "Go key" }],
    },
  ])
  try {
    await app.waitForFrame((frame) => frame.includes("OpenCode Go"))
  } finally {
    app.renderer.destroy()
  }
})

// Upstream v2.2.5 (anomalyco/opencode#60675) signs MCP servers in from the MCP dialog, so the connect menu leaves them out.
test("leaves MCP integrations out of the connect menu and keeps Kilo first in Popular", async () => {
  const app = await renderDialog([...services, integration("linear", "Linear", { source: "mcp" })])
  try {
    const frame = app.captureCharFrame()
    expect(frame).not.toContain("Linear")
    expect(lines(frame, ["Popular", "Kilo Gateway"])).toEqual(["Popular", "Kilo Gateway"])
  } finally {
    app.renderer.destroy()
  }
})

test("shows the v1 provider descriptions and titles", async () => {
  const app = await renderDialog(services)
  try {
    const frame = app.captureCharFrame()
    expect(frame).toMatch(/Kilo Gateway\s+\(Recommended\)/)
    expect(frame).toMatch(/Anthropic\s+\(Claude Max or API key\)/)
    expect(frame).toMatch(/OpenAI \/ Codex\s+\(ChatGPT login or API key\)/)
    expect(frame).not.toContain("!")
  } finally {
    app.renderer.destroy()
  }
})

test("shows the v1 failure detail and gutter when the Kilo catalog fails", async () => {
  const app = await renderDialog(services, { kind: "unauthorized", status: 401 })
  try {
    // The dialog width cuts the end of the reason.
    await app.waitForFrame((frame) => frame.includes("(Credentials rejected (HTTP 401)"))
    const row = app
      .captureCharFrame()
      .split("\n")
      .find((line) => line.includes("Kilo Gateway"))
    expect(row).toMatch(/!\s*Kilo Gateway\s+\(Credentials rejected \(HTTP 401\)/)
  } finally {
    app.renderer.destroy()
  }
})

test("connects LM Studio without a key, as v1", async () => {
  const keys: unknown[] = []
  const app = await renderDialog([integration("lmstudio", "LMStudio")], undefined, async (request) => {
    keys.push((await request.json()).key)
  })
  try {
    app.mockInput.pressEnter()
    await app.waitForFrame((frame) => frame.includes("Optional for localhost"))
    app.mockInput.pressEnter()
    for (let attempt = 0; attempt < 200 && keys.length === 0; attempt++) await Bun.sleep(10)
    expect(keys).toEqual(["local"])
  } finally {
    app.renderer.destroy()
  }
})

// The managed (UTS) server label is not a Reconnect: a plain /connect still offers the personal account or a team.
test("opens the account picker after a managed sign-in and applies the chosen team", async () => {
  const flow = await renderConnect({ auth: { server: "uts" }, status: async () => ({ status: "complete" }) })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    const frame = flow.app.captureCharFrame()
    expect(frame).toContain("Personal Account")
    expect(frame).toContain("Acme owner")
    expect(flow.done()).toBe(0)
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.calls).toEqual([
      { path: "/api/rpc/kilocode.gateway/profile", body: undefined },
      { path: "/api/rpc/kilocode.gateway/organization.set", body: { input: { organizationID: "acme" } } },
    ])
  } finally {
    flow.app.renderer.destroy()
  }
})

// D312: an explicit Reconnect keeps the account it was started for, with or without a server confirmation.
test("skips the account picker for an explicit Reconnect that completes without a confirmation", async () => {
  const flow = await renderConnect({
    reconnect: true,
    auth: { server: "https://api.kilo.ai" },
    status: async () => ({ status: "complete" }),
  })
  try {
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.app.captureCharFrame()).not.toContain("Select Account")
    expect(flow.calls).toEqual([])
  } finally {
    flow.app.renderer.destroy()
  }
})

// A legacy-only home escalates a plain /connect to the reconnect driver; a published reconnect marks its version.
test("keeps the account after a legacy reconnect is published", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    reconnected: true,
    status: async () => ({ status: "complete" }),
  })
  try {
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.app.captureCharFrame()).not.toContain("Select Account")
    expect(flow.calls).toEqual([])
  } finally {
    flow.app.renderer.destroy()
  }
})

// A legacy-only home escalates a plain /connect to the reconnect driver, which asks for the same confirmation.
test("skips the account picker after a server-escalated Reconnect confirmation", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "confirm", confirmation: { email: "fixture@example.test" } }),
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Confirm fixture@example.test"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.app.captureCharFrame()).not.toContain("Select Account")
    expect(flow.calls).toEqual([])
  } finally {
    flow.app.renderer.destroy()
  }
})

test("hides the account email in the picker under privacy mode", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    privacy: true,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account") && frame.includes("Personal Account"))
    expect(flow.app.captureCharFrame()).not.toContain("fixture@example.test")
    expect(flow.calls.map((call) => call.path)).toContain("/api/rpc/kilocode.gateway/profile")
  } finally {
    flow.app.renderer.destroy()
  }
})

test("waits for the refreshed Kilo catalog before continuing", async () => {
  const hold = Promise.withResolvers<void>()
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    catalogHold: hold.promise,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.events.includes("organization.set"))
    await Bun.sleep(50)
    // The provider sync is still held, so the connection has not reported a provider yet.
    expect(flow.done()).toBe(0)
    hold.resolve()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.id()).toBe("kilo")
    const window = flow.events.slice(flow.events.indexOf("organization.set"), flow.events.indexOf("connected"))
    // `connected` already synced before the picker, so the picker's own refresh is the only load after the selection.
    expect(window.filter((event) => event === "/api/model")).toHaveLength(1)
    expect(window.filter((event) => event === "/api/provider")).toHaveLength(1)
  } finally {
    hold.resolve()
    flow.app.renderer.destroy()
  }
})

test("does not continue when the model catalog refresh fails", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    catalogFail: true,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.toast()?.message === "Organization selected, but failed to refresh models")
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("reloads the picker with a fresh account version after a stale rejection", async () => {
  const hold = Promise.withResolvers<void>()
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profile: { organizationID: "acme", accountVersion: "v1" },
    nextVersion: "v2",
    profileHold: hold.promise,
    set: (attempt) => (attempt === 1 ? "stale" : "ok"),
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.profiles() === 2)
    await flow.app.waitForFrame((frame) => frame.includes("Fetching organizations..."))
    // While the reload is pending there is no choice to submit.
    flow.app.mockInput.pressEnter()
    await Bun.sleep(50)
    expect(flow.attempts()).toBe(1)
    hold.resolve()
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(
      flow.calls.filter((call) => call.path.endsWith("organization.set")).map((call) => call.body),
    ).toEqual([
      { input: { organizationID: "acme", accountVersion: "v1" } },
      { input: { organizationID: "acme", accountVersion: "v2" } },
    ])
  } finally {
    hold.resolve()
    flow.app.renderer.destroy()
  }
})

test("offers a retry when the issuer context is unavailable", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profile: { organizations: [], hasPersonalAccount: false, contextStatus: "unavailable" },
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Couldn't load Kilo accounts"))
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("stops without a retry when the profile read rejects the sign-in", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profileRejected: true,
  })
  try {
    await flow.app.waitFor(() => flow.toast()?.variant === "error")
    expect(flow.toast()?.message).toContain("Kilo rejected your sign-in")
    expect(flow.app.captureCharFrame()).not.toContain("Couldn't load Kilo accounts")
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("does not offer a retry when Kilo rejects the sign-in", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profile: { organizations: [], hasPersonalAccount: false, contextStatus: "credential_rejected" },
  })
  try {
    await flow.app.waitFor(() => flow.toast()?.variant === "error")
    expect(flow.toast()?.message).toContain("Kilo rejected your sign-in")
    expect(flow.app.captureCharFrame()).not.toContain("Couldn't load Kilo accounts")
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("names a policy conflict when no organization is selectable", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profile: { organizations: [], hasPersonalAccount: false, contextStatus: "conflict" },
  })
  try {
    await flow.app.waitFor(() => flow.toast()?.variant === "error")
    expect(flow.toast()?.message).toContain("restricted by more than one organization")
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("names a locked sign-in when no organization is selectable", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profile: { organizations: [], hasPersonalAccount: false, contextStatus: "locked_elsewhere" },
  })
  try {
    await flow.app.waitFor(() => flow.toast()?.variant === "error")
    expect(flow.toast()?.message).toContain("restricted to another organization's sign-in")
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("stops the connection when the sign-in has no selectable account", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profile: { organizations: [], hasPersonalAccount: false, contextStatus: "available" },
  })
  try {
    await flow.app.waitFor(() => flow.toast()?.variant === "error")
    expect(flow.toast()?.message).toContain("no selectable organization or personal account")
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("does not continue when the refreshed catalog lacks the Kilo provider", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    catalogEmpty: true,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(
      () => flow.toast()?.message === "Organization selected, but its Kilo model catalog is unavailable",
    )
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("keeps the picker open when the failure does not carry the committed payload", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    set: () => "uncommitted",
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitForFrame((frame) => frame.includes("selection rejected"))
    expect(flow.done()).toBe(0)
    expect(flow.app.captureCharFrame()).toContain("Select Account (fixture@example.test)")
  } finally {
    flow.app.renderer.destroy()
  }
})

test("binds the selection to the displayed account version", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profile: { organizationID: "acme", accountVersion: "v-acme" },
    set: () => "rejected",
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitForFrame((frame) => frame.includes("selection rejected"))
    expect(flow.done()).toBe(0)
    expect(flow.calls.at(-1)).toEqual({
      path: "/api/rpc/kilocode.gateway/organization.set",
      body: { input: { organizationID: "acme", accountVersion: "v-acme" } },
    })
  } finally {
    flow.app.renderer.destroy()
  }
})

test("offers a retry when the Kilo account list fails to load", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profileFailures: 1,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Couldn't load Kilo accounts"))
    expect(flow.done()).toBe(0)
    flow.app.mockInput.pressEnter()
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("closes the account list failure without connecting", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    profileFailures: 99,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Couldn't load Kilo accounts"))
    flow.app.mockInput.pressArrow("right")
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => !flow.open())
    await flow.app.waitForFrame((frame) => !frame.includes("Couldn't load Kilo accounts"))
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("keeps the committed account and warns when finishing the switch fails", async () => {
  const hold = Promise.withResolvers<void>()
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    set: () => "warning",
    catalogHold: hold.promise,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.toast()?.variant === "warning")
    expect(flow.toast()?.message).toBe("Organization selected, but its model catalog is unavailable")
    hold.resolve()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.calls.at(-1)).toEqual({
      path: "/api/rpc/kilocode.gateway/organization.set",
      body: { input: { organizationID: "acme" } },
    })
  } finally {
    hold.resolve()
    flow.app.renderer.destroy()
  }
})

// #16995: a refused selection keeps the picker with the reason in it, so the user can retry or pick another account.
test("keeps the picker with the refusal and retries the selection", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    set: (attempt) => (attempt === 1 ? "rejected" : "ok"),
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitForFrame(
      (frame) => frame.includes("selection rejected") && frame.includes("Choose an account to try again."),
    )
    expect(flow.done()).toBe(0)
    expect(flow.open()).toBe(true)
    expect(flow.app.captureCharFrame()).toContain("Select Account (fixture@example.test)")
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.attempts()).toBe(2)
  } finally {
    flow.app.renderer.destroy()
  }
})

// #16995: the switch shows its progress, a second Enter starts nothing, and Esc aborts only the pending change.
test("shows the pending switch, ignores a second Enter, and Esc cancels back to the picker", async () => {
  const hold = Promise.withResolvers<void>()
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    hold: hold.promise,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.attempts() === 1)
    await flow.app.waitForFrame(
      (frame) => frame.includes("Authorizing Acme") && frame.includes("Complete sign-in in your browser"),
    )
    flow.app.mockInput.pressEnter()
    await Bun.sleep(50)
    expect(flow.attempts()).toBe(1)
    flow.app.mockInput.pressEscape()
    await flow.app.waitFor(() => flow.aborted() === 1)
    await flow.app.waitForFrame(
      (frame) => frame.includes("Select Account (fixture@example.test)") && !frame.includes("Authorizing"),
    )
    expect(flow.open()).toBe(true)
    expect(flow.done()).toBe(0)
    // Without a change in flight, Esc closes the picker and stops the connection.
    flow.app.mockInput.pressEscape()
    await flow.app.waitFor(() => !flow.open())
    expect(flow.done()).toBe(0)
  } finally {
    hold.resolve()
    flow.app.renderer.destroy()
  }
})

// #16995: Esc during the switch leaves the picker usable, so the next choice goes through.
test("selects again after cancelling a pending switch", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    set: (attempt) => (attempt === 1 ? "hang" : "ok"),
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.attempts() === 1)
    flow.app.mockInput.pressEscape()
    await flow.app.waitFor(() => flow.aborted() === 1)
    await flow.app.waitForFrame(
      (frame) => frame.includes("Select Account (fixture@example.test)") && !frame.includes("Authorizing"),
    )
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.attempts()).toBe(2)
  } finally {
    flow.app.renderer.destroy()
  }
})

// #16995: /connect on a signed-in managed account refuses the sign-in (`already_signed_in`), so it continues with
// Select Account instead of the dead-end error.
test("opens Select Account when /connect finds the managed account already signed in", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    connectRefused: true,
  })
  try {
    await flow.app.waitForFrame((frame) => frame.includes("Select Account (fixture@example.test)"))
    flow.app.mockInput.pressEnter()
    await flow.app.waitFor(() => flow.done() === 1)
    expect(flow.calls).toEqual([
      { path: "/api/rpc/kilocode.gateway/profile", body: undefined },
      { path: "/api/rpc/kilocode.gateway/organization.set", body: { input: { organizationID: "acme" } } },
    ])
  } finally {
    flow.app.renderer.destroy()
  }
})

test("reports the refused /connect when the managed account is not signed in", async () => {
  const flow = await renderConnect({
    auth: { server: "uts" },
    status: async () => ({ status: "complete" }),
    connectRefused: true,
    uts: { state: "signed_out" },
  })
  try {
    await flow.app.waitFor(() => flow.toast()?.variant === "error")
    await flow.app.waitFor(() => !flow.open())
    expect(flow.app.captureCharFrame()).not.toContain("Select Account")
    expect(flow.calls).toEqual([])
    expect(flow.done()).toBe(0)
  } finally {
    flow.app.renderer.destroy()
  }
})

test("keeps Environment only for a v1-described integration without connect methods", async () => {
  const app = await renderDialog([
    {
      id: "openai",
      name: "OpenAI",
      methods: [],
      connections: [{ type: "credential", method: "key", id: "cred_env_key", label: "OPENAI_API_KEY" }],
    },
  ])
  try {
    const row = app
      .captureCharFrame()
      .split("\n")
      .find((line) => line.includes("OpenAI / Codex"))
    expect(row).toContain("Environment only")
    expect(row).not.toContain("ChatGPT login or API key")
  } finally {
    app.renderer.destroy()
  }
})

test("maps each Kilo catalog failure to the v1 message", () => {
  expect(failedDescription(undefined)).toBeUndefined()
  expect(failedDescription({ kind: "unauthorized" })).toBe("(Credentials rejected - sign in again)")
  expect(failedDescription({ kind: "network" })).toBe("(Couldn't reach the provider - check your connection)")
  expect(failedDescription({ kind: "http", status: 503 })).toBe("(Provider error (HTTP 503))")
  // KILO_API_KEY refused locally or rejected by the Gateway: the reason names the key, short enough not to truncate.
  expect(failedDescription({ kind: "unauthenticated", credential: "key" })).toBe("(KILO_API_KEY not accepted — check it)")
  expect(failedDescription({ kind: "unauthorized", status: 401, credential: "key" })).toBe(
    "(KILO_API_KEY not accepted — check it)",
  )
  expect(failedDescription({ kind: "schema" })).toBe("(Unexpected response from the provider)")
  expect(failedDescription({ kind: "organization_missing" })).toBe(
    "(Selected team is no longer available - use /teams)",
  )
  expect(failedDescription({ kind: "unauthenticated" })).toBe("(Not signed in - sign in to continue)")
  expect(failedDescription({ kind: "scope_conflict" })).toBe(
    "(Selected team conflicts with the Kilo token - use /teams)",
  )
  // A signed-in account that must select an organization is not a rejected credential.
  expect(failedDescription({ kind: "personal_unavailable" })).toBe("(Select an organization to continue - use /teams)")
})

// The visible rows that start with one of the names, in screen order.
function lines(frame: string, names: string[]) {
  return frame
    .split("\n")
    .map((line) => line.trim())
    .flatMap((line) => names.find((name) => line === name || line.startsWith(`${name} `)) ?? [])
}

async function renderDialog(
  list: IntegrationInfo[],
  failure?: { kind: string; status?: number },
  onKey?: (request: Request) => Promise<void>,
) {
  const calls = createFetch(async (url, request) => {
    const directory = url.searchParams.get("location[directory]") ?? process.cwd()
    const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
    if (url.pathname === "/api/integration") return json({ location, data: list })
    if (url.pathname === "/api/model" || url.pathname === "/api/provider") return json({ location, data: [] })
    if (url.pathname.endsWith("/connect/key") && onKey) {
      await onKey(request)
      return new Response(null, { status: 204 })
    }
    if (url.pathname === "/api/rpc/kilocode.gateway/models")
      return failure
        ? json({ _tag: "RpcError", type: "failed", message: "catalog failed", data: failure }, { status: 400 })
        : json({ output: [] })
    return undefined
  }, createEventStream())

  function Probe() {
    const data = useData()
    const dialog = useDialog()
    onMount(() => {
      void data.location.integration.sync().then(() => dialog.replace(() => <DialogIntegration />))
    })
    return null
  }

  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig()}>
          <Keymap.Provider>
            <ToastProvider>
              <ClientProvider api={createApi(calls.fetch)}>
                <DataProvider directory={process.cwd()}>
                  <LocationProvider>
                    <ThemeProvider mode="dark" source={emptyThemeSource}>
                      <DialogProvider>
                        <Probe />
                      </DialogProvider>
                    </ThemeProvider>
                  </LocationProvider>
                </DataProvider>
              </ClientProvider>
            </ToastProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 100, height: 40, kittyKeyboard: true },
  )
  app.renderer.start()
  await app.waitForFrame((frame) => frame.includes("Connect an integration"))
  return app
}

// The managed Kilo sign-in: the OAuth attempt, its terminal status, and the gateway RPCs of a signed-in account.
async function renderConnect(input: {
  auth: { server: string }
  status: () => Promise<unknown>
  reconnect?: boolean
  reconnected?: boolean
  privacy?: boolean
  profile?: {
    organizations?: { id: string; name: string; role?: string }[]
    hasPersonalAccount?: boolean
    organizationID?: string | null
    accountVersion?: string
    contextStatus?: string
  }
  nextVersion?: string
  profileFailures?: number
  profileRejected?: boolean
  profileHold?: Promise<void>
  set?: (
    attempt: number,
    organizationID: string | null,
  ) => "ok" | "warning" | "rejected" | "uncommitted" | "stale" | "hang"
  hold?: Promise<void>
  /** The managed sign-in refuses `/connect` because the account is already signed in. */
  connectRefused?: boolean
  /** The managed status `authStatus` reports; signed in by default. */
  uts?: Record<string, unknown>
  catalogHold?: Promise<void>
  catalogEmpty?: boolean
  catalogFail?: boolean
}) {
  const calls: { path: string; body?: unknown }[] = []
  const events: string[] = []
  const profile = {
    email: "fixture@example.test",
    organizations: input.profile?.organizations ?? [{ id: "acme", name: "Acme", role: "owner" }],
    hasPersonalAccount: input.profile?.hasPersonalAccount ?? true,
    organizationID: input.profile?.organizationID ?? null,
    ...(input.profile?.accountVersion ? { accountVersion: input.profile.accountVersion } : {}),
    ...(input.profile?.contextStatus ? { contextStatus: input.profile.contextStatus } : {}),
  }
  let toast: ToastContext | undefined
  let dialogContext: ReturnType<typeof useDialog> | undefined
  let done = 0
  let connected: string | undefined
  let selected: string | null = null
  let attempts = 0
  let profiles = 0
  let aborted = 0
  let held = false
  const requests = createFetch(async (url, request) => {
    const directory = url.searchParams.get("location[directory]") ?? process.cwd()
    const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
    if (url.pathname === "/api/integration")
      return json({
        location,
        data: [
          {
            id: "kilo",
            name: "Kilo Gateway",
            methods: [{ type: "oauth", id: "kilo-device", label: "Kilo Gateway (Device Authorization)" }],
            connections: [],
          },
        ],
      })
    if (url.pathname === "/api/model" || url.pathname === "/api/provider") {
      events.push(url.pathname)
      if (held && input.catalogHold) await input.catalogHold
      if (held && input.catalogFail && url.pathname === "/api/model") return new Response(null, { status: 500 })
      if (!held || input.catalogEmpty === true) return json({ location, data: [] })
      return json({
        location,
        data:
          url.pathname === "/api/provider"
            ? [{ id: "kilo", name: "Kilo Gateway", integrationID: "kilo" }]
            : [{ providerID: "kilo", id: "kilo-auto/frontier", name: "Kilo Auto Frontier", status: "active" }],
      })
    }
    if (url.pathname === "/api/rpc/kilocode.gateway/models") return json({ output: [] })
    if (url.pathname === "/api/rpc/kilocode.privacy/get") return json({ output: { enabled: input.privacy === true } })
    if (url.pathname === "/api/rpc/kilocode.gateway/authStatus") {
      return json({
        output: {
          authenticated: true,
          organizationID: selected,
          ...input.auth,
          uts: input.uts ?? {
            state: "signed_in",
            displayName: "Fixture",
            ...(input.reconnected ? { reconnected: true } : {}),
          },
        },
      })
    }
    if (url.pathname === "/api/rpc/kilocode.gateway/profile") {
      profiles++
      calls.push({ path: url.pathname, body: undefined })
      if (profiles <= (input.profileFailures ?? 0))
        return json({ _tag: "RpcError", type: "failed", message: "profile unavailable" }, { status: 400 })
      if (input.profileRejected)
        return json({ _tag: "RpcError", type: "unauthorized", message: "Invalid token" }, { status: 400 })
      if (profiles > 1 && input.profileHold) await input.profileHold
      return json({
        output:
          profiles > 1 && input.nextVersion ? { ...profile, accountVersion: input.nextVersion } : profile,
      })
    }
    if (url.pathname === "/api/rpc/kilocode.gateway/organization.set") {
      attempts++
      held = true
      events.push("organization.set")
      const body = await request.json()
      calls.push({ path: url.pathname, body })
      request.signal.addEventListener("abort", () => {
        aborted++
      })
      if (input.hold) await input.hold
      const outcome = input.set?.(attempts, body.input.organizationID) ?? "ok"
      // A switch that never answers until the client aborts it, e.g. a sign-in left open in the browser.
      if (outcome === "hang") {
        const aborted = Promise.withResolvers<Response>()
        request.signal.addEventListener("abort", () => aborted.resolve(new Response(null, { status: 499 })))
        return aborted.promise
      }
      if (outcome === "rejected")
        return json({ _tag: "RpcError", type: "failed", message: "selection rejected" }, { status: 400 })
      selected = body.input.organizationID
      if (outcome === "warning")
        return json(
          {
            _tag: "RpcError",
            type: "failed",
            message: "Organization selected, but its model catalog is unavailable",
            data: { committed: true },
          },
          { status: 400 },
        )
      if (outcome === "uncommitted")
        return json(
          {
            _tag: "RpcError",
            type: "failed",
            message: "selection rejected",
            data: { committed: false },
          },
          { status: 400 },
        )
      if (outcome === "stale")
        return json(
          {
            _tag: "RpcError",
            type: "failed",
            message: "That Kilo account is not the account this profile expects.",
            data: { reason: "account_mismatch" },
          },
          { status: 400 },
        )
      return json({ output: {} })
    }
    if (request.method === "POST" && url.pathname === "/api/integration/kilo/connect/oauth" && input.connectRefused)
      return json(
        {
          _tag: "InvalidRequestError",
          kind: "integration_authorization",
          message: "A Kilo personal account is already signed in.",
        },
        { status: 400 },
      )
    if (request.method === "POST" && url.pathname === "/api/integration/kilo/connect/oauth")
      return json({
        location,
        data: {
          attemptID: "att_test",
          url: "https://kilo.example.test/authorize",
          instructions: "Authorize Kilo in your browser.",
          mode: "auto",
          time: { created: Date.now(), expires: Date.now() + 60_000 },
        },
      })
    if (url.pathname === "/api/integration/kilo/connect/oauth/att_test/confirm")
      return json({ confirmationRequired: false, displayName: "Fixture" })
    if (url.pathname === "/api/integration/kilo/connect/oauth/att_test")
      return json({ location, data: await input.status() })
    return undefined
  }, createEventStream())

  function Capture() {
    toast = useToast()
    return null
  }

  function Probe() {
    const data = useData()
    const dialog = useDialog()
    dialogContext = dialog
    onMount(() => {
      void data.location.integration
        .sync()
        .then(() =>
          dialog.replace(() => (
            <DialogIntegration
              integrationID="kilo"
              autoConnect
              reconnect={input.reconnect}
              onConnected={(id) => {
                events.push("connected")
                connected = id
                done++
              }}
            />
          )),
        )
    })
    return null
  }

  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig()}>
          <Keymap.Provider>
            <ToastProvider>
              <ClientProvider api={createApi(requests.fetch)}>
                <DataProvider directory={process.cwd()}>
                  <LocationProvider>
                    <ThemeProvider mode="dark" source={emptyThemeSource}>
                      <DialogProvider>
                        <Capture />
                        <Probe />
                      </DialogProvider>
                    </ThemeProvider>
                  </LocationProvider>
                </DataProvider>
              </ClientProvider>
            </ToastProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 100, height: 40, kittyKeyboard: true },
  )
  app.renderer.start()
  return {
    app,
    calls,
    events,
    toast: () => toast?.currentToast,
    done: () => done,
    id: () => connected,
    attempts: () => attempts,
    profiles: () => profiles,
    open: () => (dialogContext?.stack.length ?? 0) > 0,
    aborted: () => aborted,
  }
}
