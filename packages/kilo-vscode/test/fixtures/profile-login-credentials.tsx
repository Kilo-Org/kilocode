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

// Dynamic imports: these UI modules must load after happy-dom installs the browser globals above.
const { render } = await import("solid-js/web")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { resolveTemplate } = await import("../../webview-ui/src/context/language-utils")
const { dict } = await import("../../webview-ui/src/i18n/en")
const { V2Scope } = await import("../../webview-ui/src/v2/client")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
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

/** Synthetic server credentials, built at runtime; the login must never copy them into the view state. */
const credentials = {
  access_token: ["ey" + "JhbGciOiJIUzI1NiJ9", "synthetic", "access"].join("."),
  refresh_token: "kilo_pat_" + "synthetic_refresh",
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value)
  else if (Array.isArray(value)) for (const item of value) strings(item, out)
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.push(key)
      strings(item, out)
    }
  }
  return out
}

const gatewayRpc = {
  authStatus: async () => ({ authenticated: false, organizationID: null, server: "https://api.kilo.ai" }),
  profile: async () => ({ email: "", name: "", organizations: [], hasPersonalAccount: true, organizationID: null }),
  balance: async () => null,
  kiloPass: async () => null,
}

const usageRpc = {
  get: async () => ({ items: [], fetchedAt: 0 }),
  refresh: async () => ({ items: [], fetchedAt: 0 }),
}

let attempts = 0
const integrationOauth = {
  connect: async () => {
    attempts++
    return {
      data: {
        attemptID: "synthetic-attempt",
        url: "https://example.test/device?code=ABCD-1234",
        instructions: "Open URL and enter code: ABCD-1234",
        time: { expires: Date.now() + 600_000 },
        ...credentials,
      },
    }
  },
  status: async () => ({ data: { status: "pending" } }),
  cancel: async () => undefined,
}

const scope = {
  directory: "/repo",
  api: {
    rpc: (def: { id: string }) => (def.id === "kilocode.gateway" ? gatewayRpc : usageRpc),
    integration: { oauth: integrationOauth },
    credential: { remove: async () => undefined },
  },
  data: {
    on: () => () => undefined,
    location: {
      integration: {
        sync: async () => undefined,
        list: () => [{ id: "kilo", methods: [{ id: "device", type: "oauth" }], connections: [] }],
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
  await settle()
  control!.login()
  await settle()

  assert.equal(attempts, 1, "the login calls the server OAuth connect once")
  const state = control!.auth()
  assert.equal(state.status, "pending", "the device authorization is pending")
  assert.equal(state.code, "ABCD-1234", "the typed code comes from the verification URL")
  assert.equal(state.verificationUrl, "https://example.test/device?code=ABCD-1234")

  const stateFields = strings(state)
  assert.deepEqual(
    stateFields.filter((field) => CREDENTIAL_NAME.test(field)),
    [],
    "the device state carries no credential-shaped field",
  )
  assert.deepEqual(
    stateFields.filter((field) => CREDENTIAL_VALUE.test(field)),
    [],
    "the device state carries no credential-shaped value",
  )

  const text = root.textContent ?? ""
  assert.equal(text.includes("ABCD-1234"), true, "the view shows the typed code")
  assert.equal(text.includes(credentials.access_token), false, "the view does not show the access credential")
  assert.equal(text.includes(credentials.refresh_token), false, "the view does not show the refresh credential")

  // Load-bearing control: the same scan finds the synthetic credentials in the fixture result.
  const fixture = strings(credentials)
  assert.equal(fixture.filter((field) => CREDENTIAL_NAME.test(field)).length, 2)
  assert.equal(fixture.filter((field) => CREDENTIAL_VALUE.test(field)).length, 2)
} finally {
  control?.cancel()
  dispose()
  root.remove()
  await window.happyDOM.close()
}
