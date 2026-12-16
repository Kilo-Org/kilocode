/** @jsxImportSource @opentui/solid */
import { InputRenderable, TextareaRenderable } from "@opentui/core"
import type { FormFields, LocationRef } from "@opencode/client"
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onMount } from "solid-js"
import { DialogIntegration } from "../../../src/component/dialog-integration"
import { ConfigProvider } from "../../../src/config"
import { ClientProvider } from "../../../src/context/client"
import { DataProvider, useData } from "../../../src/context/data"
import { Keymap } from "../../../src/context/keymap"
import { LocationProvider, useLocation } from "../../../src/context/location"
import { ThemeProvider } from "../../../src/context/theme"
import { DialogProvider, useDialog } from "../../../src/ui/dialog"
import { ToastProvider } from "../../../src/ui/toast"
import { emptyThemeSource } from "../../fixture/fixture"
import { createApi, createEventStream, createFetch, json } from "../../fixture/tui-client"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

test("renders account management with an uncategorized add row and marks the active credential", async () => {
  const fixture = await renderIntegration()

  try {
    const frame = fixture.app.captureCharFrame()
    const lines = frame.split("\n")

    expect(frame.indexOf("Add account")).toBeLessThan(frame.indexOf("Connected accounts"))
    expect(frame.indexOf("Connected accounts")).toBeLessThan(frame.indexOf("Personal"))
    expect(frame.indexOf("Personal")).toBeLessThan(frame.indexOf("Work"))
    expect(lines.find((line) => line.includes("Personal"))).toContain("\u25cf")
    expect(lines.find((line) => line.includes("Work"))).not.toContain("\u25cf")
    expect(frame).not.toContain("OPENAI_API_KEY")
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("opens the key connection prompt from the initially focused add account row", async () => {
  const fixture = await renderIntegration()

  try {
    fixture.app.mockInput.pressEnter()
    await fixture.app.waitForFrame((frame) => frame.includes("API key") && !frame.includes("Connected accounts"))

    expect(fixture.requests).toEqual([])
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("skips hidden authentication fields and sends their defaults", async () => {
  const fixture = await renderIntegration(undefined, [
    { type: "string", key: "server", title: "Console URL", hidden: true, default: "https://example.com/console" },
    { type: "string", key: "optional", hidden: true },
  ])

  try {
    fixture.app.mockInput.pressEnter()
    await fixture.app.waitFor(() => fixture.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    expect(fixture.app.captureCharFrame()).not.toContain("Console URL")
    await fixture.app.mockInput.typeText("test-key")
    fixture.app.mockInput.pressEnter()
    await fixture.app.waitFor(() => fixture.requests.length === 1)
    expect(fixture.requests).toEqual([
      {
        method: "POST",
        path: "/api/integration/openai/connect/key",
        body: { key: "test-key", answer: { server: "https://example.com/console" } },
      },
    ])
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("switches the selected account with enter and keeps the reactive account manager open", async () => {
  const fixture = await renderIntegration()

  try {
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressEnter()

    await fixture.app.waitForFrame((frame) => {
      const line = frame.split("\n").find((entry) => entry.includes("Work"))
      return frame.includes("Connected accounts") && line?.includes("\u25cf") === true
    })

    expect(fixture.requests).toEqual([{ method: "POST", path: "/api/credential/cred_work/activate" }])
    expect(fixture.accounts.map((account) => account.id)).toEqual(["cred_work", "cred_personal"])
    const frame = fixture.app.captureCharFrame()
    expect(frame.indexOf("Personal")).toBeLessThan(frame.indexOf("Work"))
    expect(fixture.reads.integration).toBe(1)
    expect(fixture.reads.model).toBeGreaterThan(0)
    expect(fixture.reads.provider).toBeGreaterThan(0)
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("does not refetch when selecting the already-active account", async () => {
  const fixture = await renderIntegration()

  try {
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressEnter()

    expect(fixture.requests).toEqual([])
    expect(fixture.reads.model).toBe(0)
    expect(fixture.reads.provider).toBe(0)
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("renames the selected account through a prefilled prompt and reopens the account manager", async () => {
  const fixture = await renderIntegration()

  try {
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressKey("r", { ctrl: true })
    await fixture.app.waitFor(() => fixture.app.renderer.currentFocusedEditor instanceof TextareaRenderable)

    const textarea = fixture.app.renderer.currentFocusedEditor
    if (!(textarea instanceof TextareaRenderable)) throw new Error("expected focused rename prompt")
    expect(textarea.plainText).toBe("Work")

    await fixture.app.mockInput.typeText(" Account")
    fixture.app.mockInput.pressEnter()
    await fixture.app.waitForFrame((frame) => frame.includes("Connected accounts") && frame.includes("Work Account"))

    expect(fixture.requests).toEqual([
      { method: "PATCH", path: "/api/credential/cred_work", body: { label: "Work Account" } },
    ])
    expect(fixture.accounts.find((account) => account.id === "cred_work")?.label).toBe("Work Account")
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("requires delete confirmation and preserves the account manager when another credential remains", async () => {
  const fixture = await renderIntegration()

  try {
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressKey("d", { ctrl: true })

    expect(fixture.requests).toEqual([])

    fixture.app.mockInput.pressKey("d", { ctrl: true })
    await fixture.app.waitForFrame((frame) => frame.includes("Connected accounts") && !frame.includes("Work"))

    expect(fixture.requests).toEqual([{ method: "DELETE", path: "/api/credential/cred_work" }])
    expect(fixture.accounts).toEqual([{ type: "credential", method: "key", id: "cred_personal", label: "Personal" }])
    expect(fixture.reads.model).toBe(0)
    expect(fixture.reads.provider).toBe(0)
    expect(fixture.app.captureCharFrame()).toContain("Add account")
    expect(fixture.app.captureCharFrame()).toContain("Personal")
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("renames the account label rather than its delete-confirmation message", async () => {
  const fixture = await renderIntegration()

  try {
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressKey("d", { ctrl: true })
    await fixture.app.waitForFrame((frame) => frame.includes("again to confirm"))

    fixture.app.mockInput.pressKey("r", { ctrl: true })
    await fixture.app.waitFor(() => fixture.app.renderer.currentFocusedEditor instanceof TextareaRenderable)

    const textarea = fixture.app.renderer.currentFocusedEditor
    if (!(textarea instanceof TextareaRenderable)) throw new Error("expected focused rename prompt")
    expect(textarea.plainText).toBe("Work")
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("marks the remaining account active after deleting the active credential", async () => {
  const fixture = await renderIntegration()

  try {
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressKey("d", { ctrl: true })
    fixture.app.mockInput.pressKey("d", { ctrl: true })

    await fixture.app.waitForFrame((frame) => {
      const line = frame.split("\n").find((entry) => entry.includes("Work"))
      return !frame.includes("Personal") && line?.includes("\u25cf") === true
    })

    expect(fixture.requests).toEqual([{ method: "DELETE", path: "/api/credential/cred_personal" }])
    expect(fixture.accounts).toEqual([{ type: "credential", method: "key", id: "cred_work", label: "Work" }])
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("hides account rename and delete actions while the add account row is selected", async () => {
  const fixture = await renderIntegration()

  try {
    expect(fixture.app.captureCharFrame()).not.toContain("rename")
    expect(fixture.app.captureCharFrame()).not.toContain("delete")

    fixture.app.mockInput.pressKey("r", { ctrl: true })
    fixture.app.mockInput.pressKey("d", { ctrl: true })
    fixture.app.mockInput.pressKey("d", { ctrl: true })

    expect(fixture.requests).toEqual([])
    expect(fixture.app.renderer.currentFocusedEditor).toBeInstanceOf(InputRenderable)
    expect(fixture.app.captureCharFrame()).toContain("Connected accounts")

    fixture.app.mockInput.pressArrow("down")
    await fixture.app.waitForFrame((frame) => frame.includes("rename") && frame.includes("delete"))

    fixture.app.mockInput.pressArrow("up")
    await fixture.app.waitForFrame((frame) => !frame.includes("rename") && !frame.includes("delete"))
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("uses the active location for integration data without scoping credential requests", async () => {
  const location = { directory: "/remote/project" }
  const fixture = await renderIntegration(location)

  try {
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressArrow("down")
    fixture.app.mockInput.pressEnter()

    await fixture.app.waitFor(() => fixture.requests.length === 1)
    expect(fixture.locations).toContainEqual(location)
    expect(fixture.locations.at(-1)).toEqual(location)
    expect(fixture.credentialQueries).toEqual([""])
  } finally {
    fixture.app.renderer.destroy()
  }
})

test("leaves MCP integrations out of the connect menu", async () => {
  await using fixture = await renderMenu()
  await fixture.app.waitForFrame((frame) => frame.includes("OpenAI"))

  const frame = fixture.app.captureCharFrame()
  expect(frame).not.toContain("Linear")
  expect(frame).not.toContain("MCP")
})

test("still offers an MCP integration when the MCP dialog asks for it", async () => {
  await using fixture = await renderMenu("linear")
  await fixture.app.waitForFrame((frame) => frame.includes("Linear"))

  expect(fixture.app.captureCharFrame()).not.toContain("OpenAI")
})

test("search matches integrations by ID as well as name", async () => {
  await using fixture = await renderMenu()
  await fixture.app.waitForFrame(
    (frame) => frame.includes("OpenAI") && fixture.app.renderer.currentFocusedRenderable instanceof InputRenderable,
  )

  await fixture.app.mockInput.typeText("google")
  await fixture.app.waitForFrame((frame) => !frame.includes("OpenAI"))
  const frame = fixture.app.captureCharFrame()
  expect(frame).toContain("Gemini API key")
  expect(frame).toContain("Google AI Ultra plan")
})

async function renderMenu(integrationID?: string) {
  const calls = createFetch(async (url, request) => {
    if (url.pathname !== "/api/integration") return undefined
    const directory = decodeURIComponent(request.headers.get("x-opencode-directory") ?? process.cwd())
    return json({
      location: { directory, project: { id: "proj_test", directory, canonical: directory } },
      data: [
        { id: "openai", name: "OpenAI", methods: [{ type: "key", label: "API key" }], connections: [] },
        { id: "google", name: "Gemini API key", methods: [{ type: "key", label: "Gemini API key" }], connections: [] },
        {
          id: "google-ai-plan",
          name: "Google AI Ultra plan",
          methods: [{ type: "oauth", id: "google", label: "Sign in with Google (AI Ultra)" }],
          connections: [],
        },
        {
          id: "linear",
          name: "Linear",
          methods: [{ type: "oauth", id: "mcp", label: "Sign in" }],
          connections: [],
          metadata: { source: "mcp" },
        },
      ],
    })
  })

  function Probe() {
    const data = useData()
    const dialog = useDialog()
    onMount(() => {
      void data.location.integration
        .sync()
        .then(() => dialog.replace(() => <DialogIntegration integrationID={integrationID} />))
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
    { width: 100, height: 30, kittyKeyboard: true },
  )
  app.renderer.start()

  return {
    app,
    [Symbol.asyncDispose]: async () => app.renderer.destroy(),
  }
}

async function renderIntegration(activeLocation?: LocationRef, form?: FormFields) {
  const events = createEventStream()
  const requests: Array<{ method: string; path: string; body?: unknown }> = []
  const locations: LocationRef[] = []
  const credentialQueries: string[] = []
  const reads = { integration: 0, model: 0, provider: 0 }
  let accounts = [
    { type: "credential" as const, method: "key" as const, id: "cred_personal", label: "Personal" },
    { type: "credential" as const, method: "key" as const, id: "cred_work", label: "Work" },
  ]

  const calls = createFetch(async (url, request) => {
    const directory =
      url.searchParams.get("location[directory]") ??
      decodeURIComponent(request.headers.get("x-opencode-directory") ?? process.cwd())
    const requestedLocation = { directory }
    const location = {
      ...requestedLocation,
      project: { id: "proj_test", directory, canonical: directory },
    }

    if (url.pathname === "/api/integration") {
      locations.push(requestedLocation)
      reads.integration++
      return json({
        location,
        data: [
          {
            id: "openai",
            name: "OpenAI",
            methods: [{ type: "key", label: "API key", form }],
            connections: [...accounts, { type: "env", name: "OPENAI_API_KEY" }],
          },
        ],
      })
    }

    if (request.method === "POST" && url.pathname === "/api/integration/openai/connect/key") {
      requests.push({ method: request.method, path: url.pathname, body: await request.json() })
      return new Response(null, { status: 204 })
    }

    if (url.pathname === "/api/model") {
      reads.model++
      return json({ location, data: [] })
    }

    if (url.pathname === "/api/provider") {
      reads.provider++
      return json({ location, data: [] })
    }

    if (request.method === "POST" && /^\/api\/credential\/[^/]+\/activate$/.test(url.pathname)) {
      credentialQueries.push(url.search)
      const id = url.pathname.split("/")[3]
      const active = accounts.find((account) => account.id === id)
      if (!active) throw new Error(`unknown credential: ${id}`)
      accounts = [active, ...accounts.filter((account) => account.id !== id)]
      requests.push({ method: request.method, path: url.pathname })
      events.emit({
        id: `evt_switched_${id}`,
        created: Date.now(),
        type: "credential.switched",
        data: { integrationID: "openai", credentialID: id },
      })
      return new Response(null, { status: 204 })
    }

    if (request.method === "PATCH" && /^\/api\/credential\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/")[3]
      const body = (await request.json()) as { label: string }
      accounts = accounts.map((account) => (account.id === id ? { ...account, label: body.label } : account))
      requests.push({ method: request.method, path: url.pathname, body })
      events.emit({
        id: `evt_updated_${id}`,
        created: Date.now(),
        type: "credential.updated",
        data: { integrationID: "openai", credentialID: id },
      })
      return new Response(null, { status: 204 })
    }

    if (request.method === "DELETE" && /^\/api\/credential\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/")[3]
      const active = accounts[0]?.id === id
      accounts = accounts.filter((account) => account.id !== id)
      requests.push({ method: request.method, path: url.pathname })
      events.emit({
        id: `evt_deleted_${id}`,
        created: Date.now(),
        type: "credential.updated",
        data: { integrationID: "openai", credentialID: id },
      })
      if (active)
        events.emit({
          id: `evt_switched_${id}`,
          created: Date.now(),
          type: "credential.switched",
          data: { integrationID: "openai", credentialID: accounts[0]?.id ?? null },
        })
      return new Response(null, { status: 204 })
    }

    return undefined
  }, events)

  function Probe() {
    const data = useData()
    const dialog = useDialog()
    const location = useLocation()
    onMount(() => {
      location.set(activeLocation)
      void data.location.integration
        .sync(activeLocation)
        .then(() => dialog.replace(() => <DialogIntegration integrationID="openai" autoConnect />))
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
    { width: 100, height: 30, kittyKeyboard: true },
  )

  app.renderer.start()
  await app.waitForFrame(
    (frame) => frame.includes("Add account") && frame.includes("Personal") && frame.includes("Work"),
  )
  await app.waitFor(() => app.renderer.currentFocusedEditor instanceof InputRenderable)

  return {
    app,
    reads,
    requests,
    locations,
    credentialQueries,
    get accounts() {
      return accounts
    },
  }
}

test("leaves a blank row between the OAuth title and its instructions under new designs", async () => {
  await using fixture = await renderOAuth({ paste: true, newDesigns: true })
  const frame = await fixture.app.waitForFrame((frame) => frame.includes("Redirect URL"))
  const lines = frame.split("\n")
  const title = lines.findIndex((line) => line.includes("opensend") && line.includes("esc"))

  expect(lines[title + 1]?.trim()).toBe("")
  expect(lines[title + 2]).toContain("Authorize opensend in your browser.")
})

test("keeps the OAuth paste prompt layout without new designs", async () => {
  await using fixture = await renderOAuth({ paste: true, newDesigns: false })
  const frame = await fixture.app.waitForFrame((frame) => frame.includes("Redirect URL"))
  const lines = frame.split("\n")
  const title = lines.findIndex((line) => line.includes("opensend") && line.includes("esc"))

  expect(lines[title + 1]?.trim()).toBe("")
  expect(lines[title + 2]).toContain("Authorize opensend in your browser.")
  expect(frame.split("Authorize opensend in your browser.").length).toBe(2)
})

// kilocode_change start
const heldReconnect = { status: "confirm", confirmation: { email: "fixture@example.test" } }

test("a late Reconnect status does not replace the next dialog", async () => {
  const sent = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<unknown>()
  await using fixture = await renderOAuth({
    newDesigns: true,
    status: () => {
      sent.resolve()
      return answer.promise
    },
  })
  await sent.promise
  await fixture.app.waitForFrame((frame) => frame.includes("Waiting for authorization"))
  fixture.replace()
  answer.resolve(heldReconnect)
  await fixture.app.waitForFrame((frame) => frame.includes("Unrelated dialog"))
  await fixture.app.renderOnce()
  expect(fixture.app.captureCharFrame()).not.toContain("fixture@example.test")
})

test("a late confirmation cannot close a different dialog", async () => {
  const sent = Promise.withResolvers<void>()
  const confirm = Promise.withResolvers<void>()
  await using fixture = await renderOAuth({
    newDesigns: true,
    status: async () => heldReconnect,
    confirm: () => {
      sent.resolve()
      return confirm.promise
    },
  })
  await fixture.app.waitForFrame((frame) => frame.includes("fixture@example.test"))
  fixture.app.mockInput.pressEnter()
  await sent.promise
  expect(fixture.app.captureCharFrame()).toContain("fixture@example.test")
  fixture.replace()
  await fixture.app.waitFor(() => fixture.cancellations() === 1)
  confirm.resolve()
  await fixture.app.waitForFrame((frame) => frame.includes("Unrelated dialog"))
  await fixture.app.renderOnce()
  expect(fixture.app.captureCharFrame()).toContain("Unrelated dialog")
})

test("Reconnect offers only cleanup retry when sign-in succeeded but the old token remains", async () => {
  const completed = Promise.withResolvers<string | undefined>()
  await using fixture = await renderOAuth({
    newDesigns: true,
    managed: true,
    status: async () => heldReconnect,
    confirm: async () => {},
    onConnected: completed.resolve,
  })
  await fixture.app.waitForFrame((frame) => frame.includes("fixture@example.test"))
  fixture.app.mockInput.pressEnter()
  const pending = await fixture.app.waitForFrame((frame) => frame.includes("Finish reconnecting to Kilo"))
  expect(pending).not.toContain("Connected kilo")
  expect(pending).toContain("Retry")
  fixture.app.mockInput.pressEnter()
  expect(await completed.promise).toBe("kilo")
  expect(fixture.refreshed()).toEqual(new Set(["/api/model", "/api/provider"]))
  expect(fixture.cancellations()).toBe(0)
  expect(fixture.enrollments()).toBe(1)
  expect(fixture.cleanupRetries()).toBe(1)
})
// kilocode_change end

// kilocode_change start
async function renderOAuth(input: {
  paste?: true
  newDesigns: boolean
  status?: () => Promise<unknown>
  confirm?: () => Promise<void>
  managed?: boolean
  onConnected?: (providerID?: string) => void
}) {
  let replace: () => void = () => {
    throw new Error("OAuth fixture dialog is not mounted")
  }
  const integrationID = input.managed ? "kilo" : "opensend"
  const oauth = `/api/integration/${integrationID}/connect/oauth`
  let enrollments = 0
  let cleanupRetries = 0
  let cancellations = 0
  const refreshed = new Set<string>()
  // kilocode_change end
  const calls = createFetch(async (url, request) => {
    const directory = decodeURIComponent(request.headers.get("x-opencode-directory") ?? process.cwd())
    const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
    // kilocode_change start
    if (url.pathname === "/api/rpc/kilocode.gateway/authStatus" ||
        url.pathname === "/api/rpc/kilocode.gateway/auth.retryLegacyCleanup") {
      if (url.pathname.endsWith("/auth.retryLegacyCleanup")) cleanupRetries++
      const cleanupPending = cleanupRetries === 0
      return json({ output: {
        authenticated: true,
        organizationID: null,
        server: "uts",
        legacyAccount: cleanupPending,
        uts: { state: "signed_in", displayName: "Fixture", cleanupPending },
      } })
    }
    // kilocode_change end
    // kilocode_change start
    if (input.onConnected && (url.pathname === "/api/model" || url.pathname === "/api/provider")) {
      if (cleanupRetries) refreshed.add(url.pathname)
      return json({ location, data: url.pathname === "/api/provider" ? [{ id: "kilo" }] : [] })
    }
    // kilocode_change end
    if (url.pathname === "/api/integration")
      return json({
        location,
        data: [
          {
            id: integrationID, // kilocode_change
            name: integrationID, // kilocode_change
            methods: [{ type: "oauth", id: "mcp", label: "opensend" }],
            connections: [],
            metadata: { source: "mcp" },
          },
        ],
      })
    // kilocode_change start
    if (request.method === "POST" && url.pathname === oauth) {
      enrollments++
      // kilocode_change end
      return json({
        location,
        data: {
          attemptID: "att_test",
          url: "https://opensend.example.com/api/auth/oauth2/authorize?response_type=code",
          instructions: "Authorize opensend in your browser. This window will close automatically.",
          mode: "auto",
          ...(input.paste ? { paste: true } : {}),
          time: { created: Date.now(), expires: Date.now() + 60_000 },
        },
      })
    } // kilocode_change
    // kilocode_change start
    if (request.method === "DELETE" && url.pathname === `${oauth}/att_test`) {
      cancellations++
      return new Response(null, { status: 204 })
    }
    // kilocode_change end
    // kilocode_change start
    if (url.pathname === `${oauth}/att_test/confirm` && input.confirm) {
      await input.confirm()
      return json({ confirmationRequired: false, displayName: "Fixture" })
    }
    // kilocode_change end
    if (url.pathname === `${oauth}/att_test`) // kilocode_change
      return json({ location, data: input.status ? await input.status() : { status: "pending" } }) // kilocode_change
    return undefined
  })

  function Probe() {
    const data = useData()
    const dialog = useDialog()
    replace = () => dialog.replace(() => <text>Unrelated dialog</text>) // kilocode_change
    onMount(() => {
      void data.location.integration
        .sync()
        // kilocode_change start
        .then(() =>
          dialog.replace(() => (
            <DialogIntegration integrationID={integrationID} autoConnect onConnected={input.onConnected} />
          )),
        )
        // kilocode_change end
    })
    return null
  }

  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ experimental: { "new-designs": input.newDesigns } })}>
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
    { width: 100, height: 30, kittyKeyboard: true },
  )
  app.renderer.start()

  return {
    app,
    replace: () => replace(), // kilocode_change
    enrollments: () => enrollments, // kilocode_change
    cleanupRetries: () => cleanupRetries, // kilocode_change
    cancellations: () => cancellations, // kilocode_change
    refreshed: () => refreshed, // kilocode_change
    [Symbol.asyncDispose]: async () => app.renderer.destroy(),
  }
}
