import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"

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

const { render } = await import("solid-js/web")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { resolveTemplate } = await import("../../webview-ui/src/context/language-utils")
const { dict } = await import("../../webview-ui/src/i18n/en")
const { V2Scope } = await import("../../webview-ui/src/v2/client")
const { createProfile } = await import("../../webview-ui/src/v2/profile")
const { default: ProfileView, accountChoices } = await import(
  "../../webview-ui/src/components/profile/ProfileView"
)

const language = {
  locale: () => "en" as const,
  setLocale: () => undefined,
  userOverride: () => "" as const,
  t: (key: string, params?: Record<string, string | number | boolean | undefined>) =>
    resolveTemplate((dict as Record<string, string>)[key] ?? key, params),
}

const sampleProfile: KiloGatewayRpc.Profile = {
  email: "user@example.test",
  name: "Test User",
  organizations: [],
  hasPersonalAccount: true,
  organizationID: null,
}

type Scenario = {
  authStatus: () => Promise<KiloGatewayRpc.AuthStatus>
  profile: () => Promise<KiloGatewayRpc.Profile>
  balance?: () => Promise<KiloGatewayRpc.Balance | null>
}

type OrgInput = { organizationID: string | null; accountVersion?: string }

let scenario: Scenario = {
  authStatus: async () => ({ authenticated: false, organizationID: null, server: "https://api.kilo.ai" }),
  profile: async () => sampleProfile,
}

let profileCalls = 0
let usageRefreshCalls = 0
const listeners = new Set<(event: { location?: { directory?: string } }) => void>()
// The organization switch stub: every call is recorded, and a scenario decides how it settles.
const orgCalls: OrgInput[] = []
const orgSignals: Array<AbortSignal | undefined> = []
let orgSet: (input: OrgInput, options?: { signal?: AbortSignal }) => Promise<unknown> = async () => ({})
// A scenario's switch settles as `organization.set` did; a pending device challenge passes through as returned.
const startResult = (value: unknown) =>
  typeof value === "object" && value !== null && "status" in value ? value : { status: "completed" }
let orgComplete: (input: { attemptID: string }, options?: { signal?: AbortSignal }) => Promise<unknown> = async () => ({})
const orgCancels: (string | undefined)[] = []
const opened: { url: string; external: boolean | undefined }[] = []
const logoutCalls: number[] = []
let logoutSet: () => Promise<unknown> = async () => ({})

const gatewayRpc = {
  authStatus: () => scenario.authStatus(),
  profile: () => {
    profileCalls++
    return scenario.profile()
  },
  balance: () => scenario.balance?.() ?? Promise.resolve({ balance: 4.25 }),
  kiloPass: async () => null,
  "organization.start": (input: OrgInput, options?: { location?: unknown; signal?: AbortSignal }) => {
    orgCalls.push(input)
    orgSignals.push(options?.signal)
    return orgSet(input, { signal: options?.signal }).then(startResult)
  },
  "organization.complete": (input: { attemptID: string }, options?: { location?: unknown; signal?: AbortSignal }) =>
    orgComplete(input, { signal: options?.signal }),
  "organization.cancel": async (input: { attemptID?: string }) => {
    orgCancels.push(input.attemptID)
    return {}
  },
  "auth.logout": () => {
    logoutCalls.push(1)
    return logoutSet()
  },
}

const usageRpc = {
  get: async () => ({ items: [], fetchedAt: 0 }),
  refresh: async () => {
    usageRefreshCalls++
    return { items: [], fetchedAt: 0 }
  },
}

const scope = {
  directory: "/repo",
  api: {
    rpc: (def: { id: string }) => (def.id === "kilocode.gateway" ? gatewayRpc : usageRpc),
    integration: { oauth: {} },
  },
  data: {
    on: (type: string, handler: (event: { location?: { directory?: string } }) => void) => {
      if (type === "provider.updated") listeners.add(handler)
      return () => listeners.delete(handler)
    },
  },
  report: (error: unknown) => {
    throw error
  },
  open: (url: string, external?: boolean) => {
    opened.push({ url, external })
  },
}

let control: ReturnType<typeof createProfile> | undefined

const View = () => {
  const profile = createProfile()
  control = profile
  return <ProfileView profile={profile} />
}

const root = document.createElement("div")
document.body.append(root)

const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
  await window.happyDOM.waitUntilComplete()
}

const dispose = render(
  () => (
    <LanguageContext.Provider value={language}>
      <V2Scope value={scope as never}>
        <View />
      </V2Scope>
    </LanguageContext.Provider>
  ),
  root,
)

const text = () => root.textContent ?? ""
const button = (label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === label)
const trigger = () => root.querySelector<HTMLElement>('[data-slot="select-select-trigger"]')
const triggerText = () =>
  trigger()?.querySelector('[data-slot="select-select-trigger-value"]')?.textContent?.trim() ?? ""
const alertText = () => root.querySelector('[role="alert"]')?.textContent?.trim()
const accountItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="select-select-item"]')].find(
    (node) => node.textContent?.trim() === label,
  )
const press = (node: HTMLElement) => {
  node.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }))
  node.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, button: 0 }))
  node.click()
}
const startSwitch = async (label: string) => {
  const picker = trigger()
  assert.ok(picker, "the account selector is shown")
  picker.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }))
  await settle()
  const item = accountItem(label)
  assert.ok(item, "the account option is listed: " + label)
  press(item)
  await settle()
}
const chooseAccount = startSwitch

try {
  // 1. Nobody signed in: plain signed-out copy with the login button.
  await settle()
  assert.equal(text().includes("Not logged in"), true, "signed out shows Not logged in")
  assert.ok(button("Login with Kilo Code"), "signed out offers the login button")

  // 2. Rejected OAuth login: explained as expired, with the login button.
  scenario = {
    authStatus: async () => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      method: "oauth",
    }),
    profile: async () => {
      throw { type: "unauthorized", message: "Invalid token" }
    },
  }
  control!.refresh()
  await settle()
  assert.equal(
    text().includes("Your Kilo login has expired or was revoked."),
    true,
    "rejected OAuth login is explained",
  )
  assert.equal(text().includes("Not logged in"), false, "rejected OAuth login replaces Not logged in")
  assert.ok(button("Login with Kilo Code"), "rejected OAuth login offers the login button")

  // 3. Rejected API key login: plain signed-out copy, NOT expired.
  scenario = {
    authStatus: async () => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      method: "key",
    }),
    profile: async () => {
      throw { type: "unauthorized", message: "Invalid token" }
    },
  }
  control!.refresh()
  await settle()
  assert.equal(text().includes("Not logged in"), true, "rejected API key shows Not logged in")
  assert.equal(text().includes("Your Kilo login has expired or was revoked."), false, "API key is not called expired")

  // 4. Outage without a loaded account: shows unavailable + Retry, not Login.
  scenario = {
    authStatus: async () => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      method: "oauth",
    }),
    profile: async () => {
      throw { type: "failed", message: "Profile fetch failed with status 500" }
    },
  }
  control!.refresh()
  await settle()
  assert.equal(text().includes("Couldn't load your Kilo profile."), true, "outage is not reported as signed out")
  assert.equal(button("Login with Kilo Code"), undefined, "outage does not show Login button")
  const retry = button("Retry")
  assert.ok(retry, "outage offers Retry")
  const callsBeforeRetry = profileCalls
  retry.click()
  await settle()
  assert.equal(profileCalls, callsBeforeRetry + 1, "Retry calls rpc.profile again")

  // 5. Successful read loads the account and clears status.
  scenario = {
    authStatus: async () => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      method: "oauth",
    }),
    profile: async () => sampleProfile,
  }
  control!.refresh()
  await settle()
  assert.equal(text().includes("Test User"), true, "loaded account shows user name")
  assert.equal(text().includes("Couldn't refresh your profile."), false, "no stale notice on healthy read")

  // 6. Outage over a known account keeps the account visible and shows the stale notice.
  scenario = {
    authStatus: async () => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      method: "oauth",
    }),
    profile: async () => {
      throw { type: "failed", message: "Profile fetch failed with status 500" }
    },
  }
  control!.refresh()
  await settle()
  assert.equal(text().includes("Test User"), true, "outage keeps the last known account")
  assert.equal(text().includes("Couldn't refresh your profile."), true, "outage over a known account shows stale notice")

  // 7. Next successful read clears the stale notice.
  scenario = {
    authStatus: async () => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      method: "oauth",
    }),
    profile: async () => sampleProfile,
  }
  control!.refresh()
  await settle()
  assert.equal(text().includes("Test User"), true, "recovered read keeps account visible")
  assert.equal(text().includes("Couldn't refresh your profile."), false, "recovered read clears stale notice")
  // 8. The active team is filtered out of the selectable list: Personal stays reachable to switch back.
  scenario = {
    authStatus: async () => ({
      authenticated: true,
      organizationID: "org-old",
      server: "https://api.kilo.ai",
      method: "oauth",
    }),
    profile: async () => ({
      ...sampleProfile,
      organizations: [],
      hasPersonalAccount: true,
      organizationID: "org-old",
      organizationName: "Old Team",
    }),
  }
  control!.refresh()
  await settle()
  assert.equal(text().includes("Old Team"), true, "the selector trigger names the filtered active team")
  const selector = root.querySelector<HTMLElement>('[data-component="select"]')
  assert.ok(selector, "a filtered active team still exposes the account selector")
  assert.deepEqual(
    accountChoices([], true, "org-old", "Personal Account"),
    [{ value: "personal", label: "Personal Account" }],
    "Personal stays a choice for a filtered active team",
  )
  assert.deepEqual(accountChoices([], false, "org-old", "Personal Account"), [], "no choices without Personal")

  // 9. An org-only account with no selection yet must not claim its only team is selected: that fallback also
  //    dropped the click which authorizes it, trapping the user. Choosing the team switches with the shown version.
  const locked = "org-locked"
  const beta = "org-beta"
  const account = {
    organizations: [{ id: locked, name: "Locked Team", role: "member" }] as KiloGatewayRpc.Profile["organizations"],
    personal: false,
    organizationID: null as string | null,
    version: "v-locked",
  }
  const profileOf = async (): Promise<KiloGatewayRpc.Profile> => ({
    ...sampleProfile,
    organizations: account.organizations,
    hasPersonalAccount: account.personal,
    organizationID: account.organizationID,
    accountVersion: account.version,
  })
  const managed = async (): Promise<KiloGatewayRpc.AuthStatus> => ({
    authenticated: true,
    organizationID: account.organizationID,
    server: "uts",
    uts: { state: "signed_in", displayName: "Test User", version: account.version },
  })
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  orgCalls.length = 0
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-" + (input.organizationID ?? "personal")
    return {}
  }
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Select an account", "an org-only account is not shown as already selected")
  await chooseAccount("Locked Team")
  const chosen = orgCalls.at(-1)
  assert.equal(chosen?.organizationID, locked, "choosing the required team switches to it")
  assert.equal(chosen?.accountVersion, "v-locked", "the switch carries the account version the picker showed")
  assert.equal(triggerText(), "Locked Team", "the authorized team becomes the selection")

  // 10. A refused switch shows the server's message and a Retry that repeats the same choice.
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  orgCalls.length = 0
  const refused = "This account is restricted to its required organization."
  orgSet = async () => {
    throw { type: "failed", message: refused }
  }
  control!.refresh()
  await settle()
  await chooseAccount("Beta Team")
  assert.equal(alertText(), refused, "a refused switch shows the server's message")
  assert.equal(triggerText(), "Locked Team", "a refused switch keeps the current account")
  const retrySwitch = button("Retry")
  assert.ok(retrySwitch, "a failed switch offers Retry while the target is still offered")
  const attempts = orgCalls.length
  retrySwitch.click()
  await settle()
  assert.equal(orgCalls.length, attempts + 1, "Retry repeats the switch")
  assert.equal(orgCalls.at(-1)?.organizationID, beta, "Retry targets the failed choice")

  // 11. A failure whose target is no longer offered explains it and hides Retry.
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  orgCalls.length = 0
  orgSet = async () => {
    account.organizations = [{ id: locked, name: "Locked Team", role: "member" }]
    throw { type: "failed", message: "The selected organization is no longer available." }
  }
  control!.refresh()
  await settle()
  await chooseAccount("Beta Team")
  assert.equal(alertText(), "The selected organization is no longer available.", "the refusal stays explained")
  assert.equal(button("Retry"), undefined, "a target no longer offered cannot be retried")
  assert.equal(triggerText(), "Locked Team", "the current account is unchanged")

  // 12. A committed switch moves the account and still names what remains, with no Retry for the live choice.
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  orgCalls.length = 0
  const committedMessage = "Organization selected, but its model catalog is unavailable"
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-org-beta"
    throw { type: "failed", message: committedMessage, data: { committed: true } }
  }
  control!.refresh()
  await settle()
  await chooseAccount("Beta Team")
  assert.equal(triggerText(), "Beta Team", "a committed switch shows the new selection")
  assert.equal(alertText(), committedMessage, "a committed switch still names what remains")
  assert.equal(button("Retry"), undefined, "a committed switch does not offer Retry")

  // 13. The selector is disabled while a switch is in flight and usable again once it settles.
  const pending = Promise.withResolvers<unknown>()
  orgSet = () => pending.promise
  orgCalls.length = 0
  account.organizationID = locked
  account.version = "v-org-locked"
  control!.refresh()
  await settle()
  trigger()!.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }))
  await settle()
  const betaItem = accountItem("Beta Team")
  assert.ok(betaItem, "the Beta Team option is listed")
  press(betaItem)
  await settle()
  assert.equal(trigger()?.hasAttribute("disabled"), true, "the selector is disabled while the switch runs")
  pending.resolve({})
  await settle()
  assert.equal(trigger()?.hasAttribute("disabled"), false, "the selector is usable again")

  // 14. A server event and a profile refresh while the switch is in flight neither unlock the selector nor drop
  //     the switch's own result; the switch stays the one attempt it started.
  const inflight = Promise.withResolvers<unknown>()
  orgCalls.length = 0
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  orgSet = async (input) => {
    await inflight.promise
    account.organizationID = input.organizationID
    account.version = "v-org-beta"
    return {}
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  assert.equal(trigger()?.hasAttribute("disabled"), true, "the switch is in flight")
  account.version = "v-org-locked"
  control!.refresh()
  await settle()
  assert.equal(trigger()?.hasAttribute("disabled"), true, "a profile refresh does not unlock the selector")
  for (const listener of listeners) listener({ location: { directory: "/repo" } })
  await settle()
  assert.equal(trigger()?.hasAttribute("disabled"), true, "a server event does not unlock the selector")
  assert.equal(orgCalls.length, 1, "no second switch is accepted while one is in flight")
  inflight.resolve({})
  await settle()
  assert.equal(triggerText(), "Beta Team", "the in-flight switch still lands")
  assert.equal(trigger()?.hasAttribute("disabled"), false, "the selector is usable after the switch lands")

  // 15. A confirmed sign-out drops the in-flight attempt with its result: a refusal that settles after another
  //     account signed in never shows on that account.
  const late = Promise.withResolvers<unknown>()
  orgCalls.length = 0
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  orgSet = async () => {
    await late.promise
    throw { type: "failed", message: "The selected organization is no longer available." }
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  scenario = {
    authStatus: async () => ({
      authenticated: false,
      organizationID: null,
      server: "uts",
      uts: { state: "signed_out", version: null },
    }),
    profile: profileOf,
    balance: async () => null,
  }
  control!.refresh()
  await settle()
  assert.equal(text().includes("Not logged in"), true, "the sign-out is shown")
  account.organizations = [{ id: "org-other", name: "Other Team", role: "member" }]
  account.organizationID = "org-other"
  account.version = "v-other"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Other Team", "another account signed in")
  late.reject(new Error("refused"))
  await settle()
  assert.equal(alertText(), undefined, "a late refusal from the signed-out account never shows")
  assert.equal(triggerText(), "Other Team", "the new account keeps its selection")

  // 16. A refusal made by account A never shows on account B that replaced it while the call was pending.
  const replaced = Promise.withResolvers<unknown>()
  orgCalls.length = 0
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  orgSet = async () => {
    await replaced.promise
    throw { type: "failed", message: refused }
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  const otherProfile = async (): Promise<KiloGatewayRpc.Profile> => ({
    ...sampleProfile,
    email: "other@example.test",
    organizations: [{ id: "org-other", name: "Other Team", role: "member" }],
    organizationID: "org-other",
    accountVersion: "v-other",
  })
  const otherStatus = async (): Promise<KiloGatewayRpc.AuthStatus> => ({
    authenticated: true,
    organizationID: "org-other",
    server: "uts",
    uts: { state: "signed_in", displayName: "Other", version: "v-other" },
  })
  scenario = { authStatus: otherStatus, profile: otherProfile, balance: async () => ({ balance: 4.25, accountVersion: "v-other" }) }
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Other Team", "another account replaced the requester")
  replaced.reject(new Error("refused"))
  await settle()
  assert.equal(alertText(), undefined, "the previous account's refusal never shows on the new account")

  // 17. A committed switch warning survives an unavailable refresh, never offers Retry, and clears on sign-out.
  orgCalls.length = 0
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-org-beta"
    throw { type: "failed", message: committedMessage, data: { committed: true } }
  }
  control!.refresh()
  await settle()
  await chooseAccount("Beta Team")
  assert.equal(alertText(), committedMessage, "the committed warning is shown")
  assert.equal(button("Retry"), undefined, "a committed switch never offers a mutation Retry")
  scenario = {
    authStatus: managed,
    profile: async () => {
      throw { type: "failed", message: "Profile fetch failed" }
    },
    balance: async () => null,
  }
  control!.refresh()
  await settle()
  assert.equal(alertText(), committedMessage, "the committed warning survives an unavailable refresh")
  assert.equal(button("Retry"), undefined, "a retained committed warning offers no Retry")
  scenario = {
    authStatus: async () => ({
      authenticated: false,
      organizationID: null,
      server: "uts",
      uts: { state: "signed_out", version: null },
    }),
    profile: profileOf,
    balance: async () => null,
  }
  control!.refresh()
  await settle()
  assert.equal(alertText(), undefined, "signing out clears the committed warning")

  // 18. Signing out closes the picker to new switches while it is in flight.
  const closing = Promise.withResolvers<unknown>()
  orgCalls.length = 0
  logoutCalls.length = 0
  logoutSet = () => closing.promise
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  button("Log Out")!.click()
  await settle()
  assert.equal(logoutCalls.length, 1, "sign-out started")
  assert.equal(trigger()?.hasAttribute("disabled"), true, "the picker is closed while signing out")
  trigger()!.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }))
  await settle()
  assert.equal(accountItem("Beta Team"), undefined, "no switch menu opens while signing out")
  assert.equal(orgCalls.length, 0, "no switch is dispatched while signing out")
  scenario = {
    authStatus: async () => ({
      authenticated: false,
      organizationID: null,
      server: "uts",
      uts: { state: "signed_out", version: null },
    }),
    profile: profileOf,
    balance: async () => null,
  }
  closing.resolve({})
  await settle()
  assert.equal(text().includes("Not logged in"), true, "the sign-out completes")

  // 19. A hostile or legacy organization ID cannot collide with Personal or the placeholder.
  account.organizations = [
    { id: "personal", name: "Collision Team", role: "member" },
    { id: "unselected", name: "Placeholder Team", role: "member" },
  ]
  account.personal = true
  account.organizationID = null
  account.version = "v-collide"
  orgCalls.length = 0
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-collide-2"
    return {}
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Personal Account", "Personal is not confused with an organization id 'personal'")
  await chooseAccount("Collision Team")
  assert.equal(orgCalls.at(-1)?.organizationID, "personal", "the colliding id switches as a team")
  await settle()
  assert.equal(triggerText(), "Collision Team", "the colliding team is selected")

  // 20. A transport or decoding error never becomes the alert text; the translated fallback is shown.
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  orgCalls.length = 0
  orgSet = async () => {
    throw new Error("UnexpectedStatus: 502: text/html")
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await chooseAccount("Beta Team")
  assert.equal(alertText(), "Couldn't switch your Kilo account.", "a transport error shows the translated fallback")
  assert.equal(text().includes("UnexpectedStatus"), false, "raw transport text never reaches the alert")

  // 21. A refused first switch on an org-only account that has not selected yet still explains the refusal and
  //     offers a Retry that repeats it: the unselected origin must match the picker's representation exactly.
  account.organizations = [{ id: beta, name: "Beta Team", role: "member" }]
  account.personal = false
  account.organizationID = null
  account.version = "v-org-only"
  orgCalls.length = 0
  orgSet = async () => {
    throw { type: "failed", message: refused }
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Select an account", "the org-only account starts unselected")
  await chooseAccount("Beta Team")
  assert.equal(alertText(), refused, "an org-only account sees the refusal")
  const retryOnly = button("Retry")
  assert.ok(retryOnly, "an org-only account can retry the first switch")
  const tries = orgCalls.length
  retryOnly.click()
  await settle()
  assert.equal(orgCalls.length, tries + 1, "Retry repeats the first switch")

  // 22. A committed switch whose very first follow-up profile read fails keeps its warning, then survives recovery.
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.personal = true
  account.organizationID = locked
  account.version = "v-org-locked"
  orgCalls.length = 0
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-org-beta"
    // The first read after the mutation sees the new auth version but cannot read the profile.
    scenario = {
      authStatus: managed,
      profile: async () => {
        throw { type: "failed", message: "Profile fetch failed" }
      },
      balance: async () => null,
    }
    throw { type: "failed", message: committedMessage, data: { committed: true } }
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await chooseAccount("Beta Team")
  assert.equal(alertText(), committedMessage, "the committed warning survives a failed first read")
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  assert.equal(alertText(), committedMessage, "the warning survives recovery")
  assert.equal(button("Retry"), undefined, "a committed switch never offers Retry")

  // 23. A refusal is fenced by the account version, not only the display email: two accounts can share an email.
  const swap = Promise.withResolvers<unknown>()
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-same"
  orgCalls.length = 0
  orgSet = async () => {
    await swap.promise
    throw { type: "failed", message: refused }
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  // A replacement account with the same email and a different version signs in.
  account.organizations = [{ id: "org-other", name: "Other Team", role: "member" }]
  account.organizationID = "org-other"
  account.version = "v-other"
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Other Team", "the replacement account is shown")
  swap.reject(new Error("refused"))
  await settle()
  assert.equal(alertText(), undefined, "a refusal fenced by version never shows on the replacement account")

  // 24. A second sign-out cannot start while the first one's refresh is still running.
  let gateReads = false
  const readGate = Promise.withResolvers<void>()
  const logoutGate = Promise.withResolvers<unknown>()
  logoutCalls.length = 0
  logoutSet = () => logoutGate.promise
  account.organizations = [{ id: locked, name: "Locked Team", role: "member" }]
  account.organizationID = locked
  account.version = "v-org-locked"
  scenario = {
    authStatus: async () => {
      if (gateReads) await readGate.promise
      return {
        authenticated: true,
        organizationID: account.organizationID,
        server: "uts",
        uts: { state: "signed_in", displayName: "Test User", version: account.version },
      }
    },
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  button("Log Out")!.click()
  await settle()
  assert.equal(logoutCalls.length, 1, "the first sign-out started")
  gateReads = true
  logoutGate.resolve({})
  await settle()
  button("Log Out")!.click()
  await settle()
  assert.equal(logoutCalls.length, 1, "a second sign-out cannot start while the first refresh runs")
  readGate.resolve()
  await settle()
  assert.equal(logoutCalls.length, 1, "the second click never reaches the logout call")

  // 25. A committed warning belongs to the account that switched: another account replacing it clears it.
  const replacedCommit = Promise.withResolvers<unknown>()
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  orgCalls.length = 0
  orgSet = async () => {
    await replacedCommit.promise
    throw { type: "failed", message: committedMessage, data: { committed: true } }
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  scenario = {
    authStatus: otherStatus,
    profile: otherProfile,
    balance: async () => ({ balance: 4.25, accountVersion: "v-other" }),
  }
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Other Team", "another account replaced the switcher")
  replacedCommit.resolve({})
  await settle()
  assert.equal(alertText(), undefined, "a committed warning never shows on the replacing account")

  // 26. The switch settles while a provider refresh holds data cleared: the warning is rendered at once.
  const commitGate = Promise.withResolvers<unknown>()
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  let held = 0
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-org-locked"
  orgCalls.length = 0
  orgSet = async () => {
    await commitGate.promise
    account.organizationID = beta
    account.version = "v-org-beta"
    throw { type: "failed", message: committedMessage, data: { committed: true, accountVersion: "v-org-beta" } }
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  scenario = {
    authStatus: managed,
    profile: async () => {
      const gate = gates[held++]
      if (gate) await gate.promise
      return profileOf()
    },
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  await startSwitch("Beta Team")
  commitGate.resolve({})
  await settle()
  // The switch's refresh now awaits its first profile read; the provider event must NOT clear data (no flash)
  // and must not kick off a duplicate refresh while the post-switch refresh is already in flight.
  for (const listener of listeners) listener({ location: { directory: "/repo" } })
  await settle()
  assert.equal(text().includes("Not logged in"), false, "the provider event during a switch does not flash signed out")
  assert.equal(triggerText(), "Locked Team", "the previous account stays visible while the new org loads")
  gates[0]!.resolve()
  await settle()
  assert.equal(triggerText(), "Beta Team", "the committed account swaps in atomically")
  assert.equal(alertText(), committedMessage, "the warning renders on the committed account")
  gates[1]!.resolve()
  await settle()
  assert.equal(alertText(), committedMessage, "the warning remains after any follow-up settles")
  scenario = {
    authStatus: otherStatus,
    profile: otherProfile,
    balance: async () => ({ balance: 4.25, accountVersion: "v-other" }),
  }
  control!.refresh()
  await settle()
  assert.equal(alertText(), undefined, "the replacing account retires the committed warning")

  // 28. A committed switch whose follow-up auth read fails keeps the pre-switch account visible and warned.
  const failCommit = Promise.withResolvers<unknown>()
  let failReads = false
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-a1"
  orgCalls.length = 0
  orgSet = async () => {
    await failCommit.promise
    account.organizationID = beta
    account.version = "v-a2"
    failReads = true
    throw { type: "failed", message: committedMessage, data: { committed: true, accountVersion: "v-a2" } }
  }
  scenario = {
    authStatus: async () => {
      if (failReads) throw { type: "failed", message: "authStatus unavailable" }
      return managed()
    },
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  failCommit.resolve({})
  await settle()
  assert.equal(alertText(), committedMessage, "a failed auth read keeps the committed warning")
  failReads = false
  control!.refresh()
  await settle()
  assert.equal(alertText(), committedMessage, "the warning stays once the committed account is read")

  // 27. A committed warning is fenced by the published version when two accounts share an email.
  const versioned = Promise.withResolvers<unknown>()
  const sameEmailProfile = async (): Promise<KiloGatewayRpc.Profile> => ({
    ...sampleProfile,
    email: "same@example.test",
    organizations: [{ id: "org-other", name: "Other Team", role: "member" }],
    organizationID: "org-other",
    accountVersion: "v-b1",
  })
  const sameEmailStatus = async (): Promise<KiloGatewayRpc.AuthStatus> => ({
    authenticated: true,
    organizationID: "org-other",
    server: "uts",
    uts: { state: "signed_in", displayName: "Same", version: "v-b1" },
  })
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-a1"
  orgCalls.length = 0
  orgSet = async () => {
    await versioned.promise
    throw { type: "failed", message: committedMessage, data: { committed: true, accountVersion: "v-a2" } }
  }
  scenario = {
    authStatus: managed,
    profile: async () => ({
      ...sampleProfile,
      email: "same@example.test",
      organizations: account.organizations,
      hasPersonalAccount: account.personal,
      organizationID: account.organizationID,
      accountVersion: account.version,
    }),
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  scenario = {
    authStatus: sameEmailStatus,
    profile: sameEmailProfile,
    balance: async () => ({ balance: 4.25, accountVersion: "v-b1" }),
  }
  control!.refresh()
  await settle()
  assert.equal(triggerText(), "Other Team", "the same-email replacement is shown")
  versioned.resolve({})
  await settle()
  assert.equal(alertText(), undefined, "a committed warning fenced by version never shows on the replacement")
  scenario = {
    authStatus: otherStatus,
    profile: otherProfile,
    balance: async () => ({ balance: 4.25, accountVersion: "v-other" }),
  }
  control!.refresh()
  await settle()
  assert.equal(alertText(), undefined, "the replacing account retires the committed warning")

  // 29. Non-blocking approval keeps the previous org active, shows Waiting + Cancel, and cancelling aborts
  //     the in-flight organization.set and drops any late result without error.
  const pendingBrowser = Promise.withResolvers<unknown>()
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-cancel-1"
  orgCalls.length = 0
  orgSignals.length = 0
  orgSet = async (_input, options) => {
    assert.ok(options?.signal, "organization.set receives an AbortSignal")
    await pendingBrowser.promise
    return {}
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  assert.equal(triggerText(), "Locked Team", "the previous org stays active while waiting for browser approval")
  assert.equal(text().includes("Not logged in"), false, "pending approval does not flash signed out")
  assert.equal(text().includes("Waiting for browser approval…"), true, "pending row names the browser wait")
  const cancelOrg = button("Cancel")
  assert.ok(cancelOrg, "pending row offers a Cancel action")
  assert.equal(orgSignals.at(-1)?.aborted, false, "signal is active before cancel")
  cancelOrg.click()
  await settle()
  assert.equal(orgSignals.at(-1)?.aborted, true, "Cancel aborts the in-flight organization.set signal")
  assert.equal(text().includes("Waiting for browser approval…"), false, "Cancel clears the waiting row")
  assert.equal(trigger()?.hasAttribute("disabled"), false, "Cancel unlocks the selector immediately")
  assert.equal(triggerText(), "Locked Team", "Cancel keeps the previous org active")
  assert.equal(alertText(), undefined, "Cancel shows no error")
  // A late rejection or resolution after Cancel is dropped cleanly.
  pendingBrowser.reject({ type: "failed", message: "late browser failure" })
  await settle()
  assert.equal(alertText(), undefined, "a late failure after Cancel is dropped")
  assert.equal(triggerText(), "Locked Team", "the previous org stays active after a late callback")

  // 30. Switching orgs does not publish null (no flash) and does not double-refresh, regardless of whether
  //     provider.updated arrives during organization.set or right after it returns.
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.organizationID = locked
  account.version = "v-nodup-1"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  // (a) provider.updated arrives during organization.set (normal server ordering).
  let sawNullDuringSwitch = false
  const profileCallsBeforeA = profileCalls
  const usageCallsBeforeA = usageRefreshCalls
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-nodup-2"
    for (const listener of listeners) listener({ location: { directory: "/repo" } })
    if (control!.data() === null) sawNullDuringSwitch = true
    await settle()
    if (control!.data() === null) sawNullDuringSwitch = true
    return {}
  }
  await chooseAccount("Beta Team")
  assert.equal(sawNullDuringSwitch, false, "switching orgs via provider.updated never publishes null")
  assert.equal(triggerText(), "Beta Team", "the new org is displayed")
  assert.equal(profileCalls - profileCallsBeforeA, 1, "switching orgs refreshes profile exactly once (not twice)")
  assert.equal(usageRefreshCalls - usageCallsBeforeA, 1, "switching orgs refreshes usage exactly once (not twice)")

  // (b) provider.updated arrives right after organization.set returns while the post-switch refresh runs:
  //     Cancel disappears immediately on entering `reconciling`, no null flash occurs, and same-switch
  //     provider.updated triggers no duplicate profile/usage refresh.
  const holdRead = Promise.withResolvers<void>()
  const profileCallsBeforeB = profileCalls
  const usageCallsBeforeB = usageRefreshCalls
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-nodup-3"
    return {}
  }
  scenario = {
    authStatus: managed,
    profile: async () => {
      await holdRead.promise
      return profileOf()
    },
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  await startSwitch("Locked Team")
  // organization.set already resolved; post-RPC reconciliation is running -> Cancel is hidden, selector stays disabled.
  assert.equal(control!.orgSwitch().kind, "reconciling", "post-RPC sync enters non-cancellable reconciling phase")
  assert.equal(button("Cancel"), undefined, "Cancel is hidden once organization.set returns")
  assert.equal(trigger()?.hasAttribute("disabled"), true, "selector stays disabled during reconciliation")
  control!.cancelOrganization()
  assert.equal(control!.orgSwitch().kind, "reconciling", "cancelOrganization is a no-op during reconciling")
  for (const listener of listeners) listener({ location: { directory: "/repo" } })
  await settle()
  assert.equal(control!.data() === null, false, "late provider.updated never publishes null during switch")
  assert.equal(triggerText(), "Beta Team", "previous org stays visible until new org data arrives")
  holdRead.resolve()
  await settle()
  assert.equal(triggerText(), "Locked Team", "new org swaps in atomically")
  assert.equal(profileCalls - profileCallsBeforeB, 1, "same-switch provider.updated does not trigger a second profile refresh")
  assert.equal(usageRefreshCalls - usageCallsBeforeB, 1, "same-switch provider.updated does not trigger a second usage refresh")

  // 31. A newer external account change arriving during a post-switch refresh is NOT swallowed:
  //     the first read captures and publishes stale v-ext-1, and the retained AuthStatus triggers the follow-up to v-ext-2.
  const holdFirst = Promise.withResolvers<void>()
  let firstRead = true
  let firstAuthCalls = 0
  const callsBeforeExt = profileCalls
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-ext-1"
    return {}
  }
  scenario = {
    authStatus: async () => {
      const call = ++firstAuthCalls
      // Calls 1 & 3 belong to the first read (v-ext-1); call 2 is the external provider.updated probe (v-ext-2);
      // calls 4+ belong to the follow-up refresh triggered solely by the retained pendingStatus.
      const org = call === 1 || call === 3 ? beta : locked
      const version = call === 1 || call === 3 ? "v-ext-1" : "v-ext-2"
      return {
        authenticated: true,
        organizationID: org,
        server: "uts",
        uts: { state: "signed_in", displayName: "Test User", version },
      }
    },
    profile: async () => {
      if (firstRead) {
        firstRead = false
        const stale = await profileOf()
        await holdFirst.promise
        return stale
      }
      return profileOf()
    },
    balance: async () => ({ balance: 4.25, accountVersion: firstAuthCalls <= 3 ? "v-ext-1" : "v-ext-2" }),
  }
  await startSwitch("Beta Team")
  // While the post-switch refresh for v-ext-1 is held, an external client switches to Locked Team (v-ext-2)
  // and provider.updated observes v-ext-2.
  account.organizationID = locked
  account.version = "v-ext-2"
  for (const listener of listeners) listener({ location: { directory: "/repo" } })
  await settle()
  holdFirst.resolve()
  await settle()
  assert.equal(profileCalls - callsBeforeExt, 2, "first read published v-ext-1 and retained status triggered follow-up")
  assert.equal(triggerText(), "Locked Team", "retained external AuthStatus observation updates to Locked Team")
  // 32. Pending Waiting + Cancel card remains visible and usable even if showAccounts() becomes false mid-switch.
  const pendingHidden = Promise.withResolvers<unknown>()
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.personal = true
  account.organizationID = locked
  account.version = "v-hide-1"
  orgSignals.length = 0
  orgSet = async () => {
    await pendingHidden.promise
    return {}
  }
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  await startSwitch("Beta Team")
  // Now a refresh returns an account with no selectable orgs and no personal account -> showAccounts() becomes false.
  account.organizations = []
  account.personal = false
  account.organizationID = null
  account.version = "v-hide-2"
  control!.refresh()
  await settle()
  assert.equal(trigger(), null, "the account selector card is hidden when showAccounts() is false")
  assert.equal(text().includes("Waiting for browser approval…"), true, "waiting card stays visible when showAccounts() is false")
  // Even when a transient failure clears the snapshot into unavailable (`data() === null`), Cancel stays visible.
  account.version = "v-hide-3"
  scenario = {
    authStatus: managed,
    profile: async () => {
      throw { type: "failed", message: "Profile fetch failed" }
    },
    balance: async () => null,
  }
  control!.refresh()
  await settle()
  assert.equal(control!.data(), null, "unavailable refresh cleared the snapshot")
  assert.equal(
    text().includes("Waiting for browser approval…"),
    true,
    "waiting card stays visible even when account snapshot is unavailable",
  )
  const hiddenCancel = button("Cancel")
  assert.ok(hiddenCancel, "Cancel remains clickable even when snapshot is unavailable")
  hiddenCancel.click()
  await settle()
  assert.equal(orgSignals.at(-1)?.aborted, true, "Cancel still aborts the in-flight organization.set")
  assert.equal(text().includes("Waiting for browser approval…"), false, "Cancel dismisses the waiting card")
  pendingHidden.reject({ type: "failed", message: "cancelled" })
  await settle()

  // 33. An empty snapshot (`data() === null`) after an unavailable provider refresh during organization.set is NOT
  //     treated as a moved account version: post-switch sync still runs refresh() to recover the switched org.
  account.organizations = [
    { id: locked, name: "Locked Team", role: "member" },
    { id: beta, name: "Beta Team", role: "member" },
  ]
  account.personal = true
  account.organizationID = locked
  account.version = "v-empty-1"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  let failOnce = true
  scenario = {
    authStatus: managed,
    profile: async () => {
      if (failOnce) {
        failOnce = false
        throw { type: "failed", message: "transient profile failure" }
      }
      return profileOf()
    },
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  let clearedBeforeSetReturn = false
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-empty-2"
    for (const listener of listeners) listener({ location: { directory: "/repo" } })
    await settle()
    // Record the observed null snapshot into a flag so the assertion runs in the test body (not inside switchTo catch).
    clearedBeforeSetReturn = control!.data() === null
    return {}
  }
  await chooseAccount("Beta Team")
  await settle()
  assert.equal(clearedBeforeSetReturn, true, "transient provider refresh cleared data() to null before set returned")
  assert.equal(triggerText(), "Beta Team", "empty snapshot was not treated as moved; post-switch refresh recovered Beta Team")

  // 34. A stale retained pendingStatus observation is fenced when a newer manual refresh supersedes it.
  const holdSwitchRead = Promise.withResolvers<void>()
  let blockNextProfile = true
  account.organizationID = locked
  account.version = "v-fence-1"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  orgSet = async (input) => {
    account.organizationID = input.organizationID
    account.version = "v-fence-2"
    return {}
  }
  scenario = {
    authStatus: managed,
    profile: async () => {
      if (blockNextProfile) {
        blockNextProfile = false
        await holdSwitchRead.promise
      }
      return profileOf()
    },
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  await startSwitch("Beta Team")
  // An external provider.updated observes v-fence-stale while postSwitchRefresh is held.
  account.organizationID = locked
  account.version = "v-fence-stale"
  for (const listener of listeners) listener({ location: { directory: "/repo" } })
  await settle()
  // Before postSwitchRefresh resolves, a newer manual refresh publishes v-fence-3 (bumping applied/published).
  account.organizationID = beta
  account.version = "v-fence-3"
  control!.refresh()
  await settle()
  const usageAfterManual = usageRefreshCalls
  assert.equal(control!.data()?.profile.accountVersion, "v-fence-3", "manual refresh won")
  // Now release the old postSwitchRefresh: its retained v-fence-stale observation is fenced and dropped
  // (neither triggering loadUsage/applyAccountStatus nor switching to Locked Team).
  holdSwitchRead.resolve()
  await settle()
  assert.equal(usageRefreshCalls, usageAfterManual, "stale retained observation was fenced and did not run applyAccountStatus")
  assert.equal(triggerText(), "Beta Team", "stale retained observation did not switch back to Locked Team")
  assert.equal(control!.data()?.profile.accountVersion, "v-fence-3", "newer manual publication stays intact")

  // 35. An SSO organization approved through the device flow: the prefilled page opens in the user's own browser,
  //     the card shows the code until approval, and approval lands the switch. Cancel abandons a second attempt.
  account.organizationID = locked
  account.version = "v-device-1"
  scenario = {
    authStatus: managed,
    profile: profileOf,
    balance: async () => ({ balance: 4.25, accountVersion: account.version }),
  }
  control!.refresh()
  await settle()
  const challenge = {
    status: "pending",
    attemptID: "attempt-device",
    kind: "device",
    url: "https://issuer.example.test/device",
    completeUrl: "https://issuer.example.test/device#user_code=WXYZ-2345",
    code: "WXYZ-2345",
    expiresAt: Date.now() + 600_000,
  }
  const approval = Promise.withResolvers<void>()
  const completed: string[] = []
  orgSet = async () => challenge
  orgComplete = async (input) => {
    completed.push(input.attemptID)
    await approval.promise
    account.organizationID = beta
    account.version = "v-device-2"
    return {}
  }
  opened.length = 0
  await chooseAccount("Beta Team")
  await settle()
  assert.deepEqual(opened, [{ url: challenge.completeUrl, external: true }], "the prefilled page opens externally")
  assert.ok(text().includes("WXYZ-2345"), "the card shows the device code")
  assert.deepEqual(completed, ["attempt-device"], "the webview waits for exactly this attempt")
  assert.equal(trigger()?.hasAttribute("disabled"), true, "the selector stays locked while approval is pending")
  approval.resolve()
  await settle()
  assert.equal(triggerText(), "Beta Team", "the approved switch lands")
  assert.ok(!text().includes("WXYZ-2345"), "the card is gone after approval")

  account.organizationID = locked
  account.version = "v-device-3"
  control!.refresh()
  await settle()
  let aborted = false
  orgCancels.length = 0
  orgSet = async () => ({ ...challenge, attemptID: "attempt-device-2" })
  orgComplete = (_input, options) =>
    new Promise((_resolve, reject) =>
      options?.signal?.addEventListener("abort", () => {
        aborted = true
        reject(new DOMException("aborted", "AbortError"))
      }),
    )
  await chooseAccount("Beta Team")
  await settle()
  assert.ok(text().includes("WXYZ-2345"), "the second attempt shows its card")
  const cancelChallenge = button("Cancel")
  assert.ok(cancelChallenge, "the device card offers Cancel")
  cancelChallenge.click()
  await settle()
  assert.deepEqual(orgCancels, ["attempt-device-2"], "Cancel abandons the server's attempt")
  assert.equal(aborted, true, "Cancel aborts the pending wait")
  assert.ok(!text().includes("WXYZ-2345"), "the card is gone after Cancel")
  assert.equal(triggerText(), "Locked Team", "the current account stays selected")

  // An expired device challenge renders 0:00 and disables Open Browser and Copy while keeping Cancel active.
  orgCancels.length = 0
  orgSet = async () => ({ ...challenge, attemptID: "attempt-expired", expiresAt: Date.now() - 1000 })
  orgComplete = (_input, options) => {
    const deferred = Promise.withResolvers<never>()
    options?.signal?.addEventListener("abort", () => deferred.reject(new DOMException("aborted", "AbortError")))
    return deferred.promise
  }
  await chooseAccount("Beta Team")
  await settle()
  assert.ok(text().includes("0:00"), "expired challenge shows 0:00 countdown")
  assert.equal(button("Open Browser")?.hasAttribute("disabled"), true, "expired challenge disables Open Browser")
  assert.equal(button("Click to copy")?.hasAttribute("disabled"), true, "expired challenge disables Copy")
  const cancelExpired = button("Cancel")
  assert.ok(cancelExpired, "expired challenge renders Cancel")
  assert.equal(cancelExpired.hasAttribute("disabled"), false, "expired challenge keeps Cancel enabled")
  cancelExpired.click()
  await settle()
  assert.deepEqual(orgCancels, ["attempt-expired"], "Cancel still abandons an expired challenge")
} finally {
  dispose()
  root.remove()
  await window.happyDOM.close()
}
