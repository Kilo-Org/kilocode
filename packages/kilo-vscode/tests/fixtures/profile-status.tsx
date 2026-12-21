import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { ExtensionMessage, ProfileData, WebviewMessage } from "../../webview-ui/src/types/messages"

const window = new Window({ url: "https://kilo.test" })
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

const posted: WebviewMessage[] = []
Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (message: WebviewMessage) => posted.push(message),
    getState: () => undefined,
    setState: () => {},
  }),
})

// Providers must load after the browser globals above exist, so these modules
// cannot be static imports: they capture `window`/`document` at module scope.
const { render } = await import("solid-js/web")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { useServer, ServerProvider } = await import("../../webview-ui/src/context/server")
const { LanguageProvider } = await import("../../webview-ui/src/context/language")
const { default: ProfileView } = await import("../../webview-ui/src/components/profile/ProfileView")
const { post } = await import("../../webview-ui/src/utils/webview-message")

const View = () => {
  const server = useServer()
  return (
    <ProfileView
      profileData={server.profileData()}
      profileStatus={server.profileStatus()}
      profileLoading={server.profileLoading()}
      deviceAuth={server.deviceAuth()}
      onReconnect={server.startReconnect}
      onConfirmReconnect={server.confirmReconnect}
      onLogin={server.startLogin}
    />
  )
}

const root = document.createElement("div")
document.body.append(root)

const dispose = render(
  () => (
    <VSCodeProvider>
      <ServerProvider>
        <LanguageProvider>
          <DialogProvider>
            <View />
          </DialogProvider>
        </LanguageProvider>
      </ServerProvider>
    </VSCodeProvider>
  ),
  root,
)

const settle = () => window.happyDOM.waitUntilComplete()

const push = async (message: ExtensionMessage) => {
  post(message, window)
  await settle()
}

const profile: ProfileData = {
  profile: { email: "user@example.test", name: "Test User" },
  balance: null,
  kiloPass: null,
  currentOrgId: null,
}

const text = () => root.textContent ?? ""
const button = (label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === label)

try {
  // Before the initial profile read settles, show loading instead of falsely flashing "Not logged in".
  await settle()
  const loadingNotice = root.querySelector('[role="status"]')
  assert(loadingNotice?.textContent?.includes("Loading..."), "initial mount renders a status loading region")
  assert.equal(text().includes("Not logged in"), false, "initial mount does not flash signed-out copy")
  assert.equal(button("Login with Kilo Code"), undefined, "initial mount does not show Login button prematurely")

  // Disconnecting or erroring clears loading so the view never stalls, and reconnecting re-arms loading.
  await push({ type: "connectionState", state: "disconnected" })
  assert.equal(text().includes("Loading..."), false, "disconnected clears the loading state")
  await push({ type: "connectionState", state: "connecting" })
  assert.equal(text().includes("Loading..."), true, "reconnecting re-arms loading when no profile is shown")
  await push({ type: "connectionState", state: "error", error: "backend crashed" })
  assert.equal(text().includes("Loading..."), false, "connection error clears the loading state")
  await push({ type: "connectionState", state: "connecting" })
  assert.equal(text().includes("Loading..."), true, "reconnecting after error re-arms loading")

  // Nobody signed in: the plain signed-out copy with the login button.
  await push({ type: "profileData", data: null })
  assert.equal(text().includes("Not logged in"), true, "a missing profile reads as signed out")
  assert(button("Login with Kilo Code"), "signed out offers the login")

  // Kilo rejected the stored login: say so, and still offer the login.
  await push({ type: "profileStatus", status: "expired" })
  assert.equal(text().includes("Your Kilo login has expired or was revoked."), true, "a rejected login is explained")
  assert.equal(text().includes("Not logged in"), false, "a rejected login replaces the signed-out copy")
  assert(button("Login with Kilo Code"), "a rejected login offers the login")

  // A read that could not complete without a known account: offer a retry, not a login.
  await push({ type: "profileData", data: null })
  await push({ type: "profileStatus", status: "unavailable" })
  assert.equal(text().includes("Couldn't load your Kilo profile."), true, "an outage is not reported as signed out")
  assert.equal(button("Login with Kilo Code"), undefined, "an outage does not ask the user to sign in")
  const retry = button("Retry")
  assert(retry, "an outage offers a retry")
  retry.click()
  await settle()
  assert.equal(posted.at(-1)?.type, "refreshProfile", "Retry reads the profile again")
  const unavailableLogout = button("Log Out")
  assert(unavailableLogout, "an unavailable profile also offers a Log Out escape hatch")
  unavailableLogout.click()
  await settle()
  assert.equal(posted.at(-1)?.type, "logout", "Log Out on unavailable profile posts logout to the host")

  // A known account survives a read that could not complete, with a notice.
  await push({ type: "profileData", data: profile })
  await push({ type: "profileStatus", status: "unavailable" })
  assert.equal(text().includes("Test User"), true, "an outage keeps the last known account")
  assert.equal(text().includes("Couldn't refresh your profile."), true, "an outage over a known account is noted")

  // The next successful read clears the notice.
  await push({ type: "profileData", data: profile })
  assert.equal(text().includes("Couldn't refresh your profile."), false, "a successful read clears the notice")

  // Account-conflict sign-in errors offer Log Out alongside Retry and clear once sign-out settles.
  await push({ type: "profileData", data: null })
  await push({
    type: "deviceAuthFailed",
    reason: "already_signed_in",
    error: "Already signed in to Kilo. Refresh your profile or sign out before signing in again.",
  })
  assert.equal(text().includes("Already signed in to Kilo."), true, "the already-signed-in refusal is shown")
  const logoutBtn = button("Log Out")
  assert(logoutBtn, "already_signed_in offers a Log Out escape hatch")
  logoutBtn.click()
  await settle()
  assert.equal(posted.at(-1)?.type, "logout", "Log Out sends the logout message to the host")

  await push({ type: "profileData", data: null })
  await push({ type: "deviceAuthCancelled" })
  assert.equal(text().includes("Already signed in to Kilo."), false, "confirmed logout clears the stale error card")
  assert(button("Login with Kilo Code"), "confirmed logout returns to the Login button")

  // Reconnect account mismatch also offers Log Out so the user can switch accounts.
  await push({
    type: "deviceAuthFailed",
    reason: "account_mismatch",
    error:
      "That Kilo account does not match the account saved on this device. Reconnect with the same account, or sign out first.",
  })
  assert(button("Log Out"), "account_mismatch offers Log Out")

  // Ordinary transient sign-in failures do not show a spurious Log Out button.
  await push({
    type: "deviceAuthFailed",
    reason: "unavailable",
    error: "Kilo sign-in is temporarily unavailable. Try again.",
  })
  assert.equal(button("Log Out"), undefined, "transient unavailability does not offer Log Out")
} finally {
  dispose()
  root.remove()
  await window.happyDOM.close()
}
