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
import { ToastProvider } from "../../src/ui/toast"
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

// D312: a Reconnect resolves as its own flow and keeps the account it was started for, whatever the server label.
test("skips the account picker for a Reconnect when the status is not the managed server label", async () => {
  const flow = await renderConnect({
    reconnect: true,
    auth: { server: "https://api.kilo.ai" },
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
  expect(failedDescription({ kind: "schema" })).toBe("(Unexpected response from the provider)")
  expect(failedDescription({ kind: "organization_missing" })).toBe(
    "(Selected team is no longer available - use /teams)",
  )
  expect(failedDescription({ kind: "unauthenticated" })).toBe("(Not signed in - sign in to continue)")
  expect(failedDescription({ kind: "scope_conflict" })).toBe(
    "(Selected team conflicts with the Kilo token - use /teams)",
  )
  expect(failedDescription({ kind: "personal_unavailable" })).toBe("(No personal account - select a team with /teams)")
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
}) {
  const calls: { path: string; body?: unknown }[] = []
  let done = 0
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
    if (url.pathname === "/api/model" || url.pathname === "/api/provider") return json({ location, data: [] })
    if (url.pathname === "/api/rpc/kilocode.gateway/models") return json({ output: [] })
    if (url.pathname === "/api/rpc/kilocode.gateway/authStatus")
      return json({
        output: {
          authenticated: true,
          organizationID: null,
          ...input.auth,
          uts: { state: "signed_in", displayName: "Fixture" },
        },
      })
    if (url.pathname === "/api/rpc/kilocode.gateway/profile") {
      calls.push({ path: url.pathname, body: undefined })
      return json({
        output: {
          email: "fixture@example.test",
          organizations: [{ id: "acme", name: "Acme", role: "owner" }],
          hasPersonalAccount: true,
          organizationID: null,
        },
      })
    }
    if (url.pathname === "/api/rpc/kilocode.gateway/organization.set") {
      calls.push({ path: url.pathname, body: await request.json() })
      return json({ output: null })
    }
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

  function Probe() {
    const data = useData()
    const dialog = useDialog()
    onMount(() => {
      void data.location.integration
        .sync()
        .then(() =>
          dialog.replace(() => (
            <DialogIntegration
              integrationID="kilo"
              autoConnect
              reconnect={input.reconnect}
              onConnected={() => {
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
  return { app, calls, done: () => done }
}
