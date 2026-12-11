import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { Profile } from "../../webview-ui/src/v2/profile"

const window = new Window({ url: "http://localhost" })
Object.defineProperty(window, "origin", { value: window.location.origin })
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLHeadElement: window.HTMLHeadElement,
  SVGElement: window.SVGElement,
  ShadowRoot: window.ShadowRoot,
  CustomEvent: window.CustomEvent,
  MessageEvent: window.MessageEvent,
  PointerEvent: window.PointerEvent,
  MouseEvent: window.MouseEvent,
  Event: window.Event,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  IntersectionObserver: window.IntersectionObserver,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
})

// Dynamic imports: these modules must load after happy-dom installs the browser globals above.
const { render } = await import("solid-js/web")
const { OpenCode } = await import("@opencode/client")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { resolveTemplate } = await import("../../webview-ui/src/context/language-utils")
const { dict } = await import("../../webview-ui/src/i18n/en")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { V2Scope } = await import("../../webview-ui/src/v2/client")
const { createProfile } = await import("../../webview-ui/src/v2/profile")
const { default: ProfileView } = await import("../../webview-ui/src/components/profile/ProfileView")

const language = {
  locale: () => "en" as const,
  setLocale: () => undefined,
  userOverride: () => "" as const,
  t: (key: string, params?: Record<string, string | number | boolean | undefined>) =>
    resolveTemplate((dict as Record<string, string>)[key] ?? key, params),
}

const CREDENTIAL_NAME = /^(access_?token|refresh_?token|authorization|bearer|secret|credential)$/i
const CREDENTIAL_VALUE = /^(ey[A-Za-z0-9_-]{10,}\.|Bearer\s|kilo_pat_|sk-)/

/** Synthetic server credentials, built at runtime; the OAuth endpoint returns them below the client. */
const credentials = {
  access_token: ["ey" + "JhbGciOiJIUzI1NiJ9", "synthetic", "access"].join("."),
  refresh_token: "kilo_pat_" + "synthetic_refresh",
}
const VALUES = Object.values(credentials)

function containsCredential(text: string) {
  return VALUES.some((value) => text.includes(value))
}

type Recorded = { method: string; path: string; query: string; body: string }
const requests: Recorded[] = []
const rawBodies: string[] = []
/** Held until the pending state has been asserted; then the next poll reports complete. */
let released = false

const attempt = {
  attemptID: "synthetic-attempt",
  url: "https://example.test/device?code=ABCD-1234",
  instructions: "Open URL and enter code: ABCD-1234",
  mode: "auto",
}
const time = () => ({ created: Date.now(), expires: Date.now() + 600_000 })
const json = (body: unknown) => {
  rawBodies.push(JSON.stringify(body))
  return Response.json(body)
}

/** The real webview client, pointed at a stand-in that serves the actual OAuth routes. */
const api = OpenCode.make({
  baseUrl: "http://kilo.invalid",
  fetch: async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const body = request.method === "POST" ? await request.text() : ""
    requests.push({ method: request.method, path: url.pathname, query: url.search, body })
    if (url.pathname === "/api/integration/kilo/connect/oauth")
      return json({ location: { directory: "/repo" }, data: { ...attempt, time: time() }, ...credentials })
    if (url.pathname === "/api/integration/kilo/connect/oauth/synthetic-attempt") {
      if (request.method === "DELETE") return new Response(null, { status: 204 })
      return json({
        location: { directory: "/repo" },
        data: { status: released ? "complete" : "pending", time: time() },
        ...credentials,
      })
    }
    return new Response(null, { status: 404 })
  },
})

const sampleProfile = {
  email: "user@example.test",
  name: "Test User",
  organizations: [],
  hasPersonalAccount: true,
  organizationID: null,
}
let signedIn = false
const gatewayRpc = {
  authStatus: async () => ({
    authenticated: signedIn,
    organizationID: null,
    server: "https://api.kilo.ai",
    method: "oauth",
  }),
  profile: async () => {
    if (!signedIn) throw { type: "unauthorized", message: "Not signed in" }
    return sampleProfile
  },
  balance: async () => null,
  kiloPass: async () => null,
}
const usageRpc = {
  get: async () => ({ items: [], fetchedAt: 0 }),
  refresh: async () => ({ items: [], fetchedAt: 0 }),
}
/** The gateway/usage RPCs are separate from the OAuth boundary under test. */
const scopedApi = Object.assign(Object.create(api) as typeof api, {
  rpc: (definition: { id: string }) => (definition.id === "kilocode.gateway" ? gatewayRpc : usageRpc),
})

const scope = {
  directory: "/repo",
  api: scopedApi,
  data: {
    on: () => () => undefined,
    location: {
      integration: {
        sync: async () => undefined,
        list: () => [
          {
            id: "kilo",
            methods: [
              { id: "loopback", type: "oauth", label: "Kilo Gateway (Browser Sign-In)" },
              { id: "device", type: "oauth", label: "Kilo Gateway (Device Authorization)" },
            ],
            connections: [],
          },
        ],
      },
    },
  },
  report: (error: unknown) => {
    throw error
  },
  open: () => undefined,
}

let control: Profile | undefined
const View = () => {
  const profile = createProfile()
  control = profile
  return <ProfileView profile={profile} />
}

const root = document.createElement("div")
document.body.append(root)

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
  await window.happyDOM.waitUntilComplete()
}
const delay = (ms: number) => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}
const waitFor = async (predicate: () => boolean, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the signed-in profile")
    await delay(20)
  }
}

const dispose = render(
  () => (
    <DialogProvider>
      <LanguageContext.Provider value={language}>
        <V2Scope value={scope as never}>
          <View />
        </V2Scope>
      </LanguageContext.Provider>
    </DialogProvider>
  ),
  root,
)

try {
  // The real client decodes the endpoint response before any view sees it; the synthetic
  // credentials in the raw body must not survive that boundary.
  const decoded = await api.integration.oauth.connect({
    integrationID: "kilo",
    location: { directory: "/repo" },
    methodID: "device",
  })
  assert.equal(decoded.data.attemptID, "synthetic-attempt")
  // The client relays the body it received; the credentials really are below the boundary under test.
  assert.equal(containsCredential(JSON.stringify(decoded)), true, "the raw client result carried the credentials")
  assert.equal(JSON.stringify(decoded.data).includes("ABCD-1234"), true, "the client result carries the typed code")

  await settle()
  // Snapshot the log immediately before the UI login so only its own requests are asserted.
  requests.length = 0
  control!.login()
  await settle()

  const connect = requests.find((request) => request.path === "/api/integration/kilo/connect/oauth" && request.body)
  assert.ok(connect, "the login connects through the real OAuth route")
  assert.equal(connect.method, "POST")
  assert.match(connect.body, /"methodID":"device"/, "the listed method is the one connected")
  assert.equal(decodeURIComponent(connect.query).includes("/repo"), true, "the workspace directory is bound")

  const state = control!.auth()
  assert.equal(state.status, "pending", "the device authorization is pending")
  if (state.status !== "pending") throw new Error("Expected pending device authorization")
  assert.equal(state.challenge.code, "ABCD-1234", "the typed code comes from the verification URL")
  assert.equal(containsCredential(JSON.stringify(state)), false, "the device state carries no credential")
  assert.equal(containsCredential(root.textContent ?? ""), false, "the pending view carries no credential")

  // Controlled completion: hold pending until asserted, then release and wait for the profile.
  released = true
  signedIn = true
  await waitFor(() => control!.auth().status === "idle" && control!.data()?.profile.name === "Test User", 6_000)
  await settle()

  const statusRequests = requests.filter(
    (request) => request.path === "/api/integration/kilo/connect/oauth/synthetic-attempt",
  )
  assert.ok(statusRequests.length > 0, "the attempt ID returned by connect is the one polled")
  assert.equal(decodeURIComponent(statusRequests[0]!.query).includes("/repo"), true, "the poll binds the workspace")

  assert.equal(control!.auth().status, "idle", "the completed attempt settles")
  assert.equal(control!.data()?.profile.name, "Test User", "the signed-in profile loads")
  assert.equal((root.textContent ?? "").includes("Test User"), true, "the view shows the signed-in profile")
  assert.equal(containsCredential(JSON.stringify(control!.auth())), false, "the settled state carries no credential")
  assert.equal(containsCredential(JSON.stringify(control!.data())), false, "the profile carries no credential")
  assert.equal(containsCredential(root.textContent ?? ""), false, "the signed-in view carries no credential")

  // Load-bearing controls: the endpoint bodies did carry both values, and the scanner finds the shape.
  assert.equal(containsCredential(rawBodies.join("\n")), true, "the raw endpoint responses carried the credentials")
  const fixture = Object.entries(credentials).flat()
  assert.equal(fixture.filter((field) => CREDENTIAL_NAME.test(field)).length, 2)
  assert.equal(fixture.filter((field) => CREDENTIAL_VALUE.test(field)).length, 2)
} finally {
  control?.cancel()
  dispose()
  root.remove()
  await window.happyDOM.close()
}
