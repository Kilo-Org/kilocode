/** Marker the web sign-in page sends instead of an API key. */
export const IDE_ENROLLMENT_HANDOFF = "ide-enrollment"

/**
 * Paths the web sign-in page can emit. It appends an optional single-segment
 * path such as `/kilocode/profile`; the switch/model links are separate.
 */
function isEnrollmentPath(path: string): boolean {
  return path === "/kilocode" || /^\/kilocode\/(?!switch$|model$)[^/]+$/.test(path)
}

/**
 * True when a `vscode://kilocode.kilo-code/kilocode…` link asks the extension
 * to show its own sign-in view (the web page no longer embeds a credential).
 */
export function isIdeEnrollmentHandoff(path: string, query: string): boolean {
  return isEnrollmentPath(path) && new URLSearchParams(query).get("handoff") === IDE_ENROLLMENT_HANDOFF
}

export interface IdeEnrollmentHost {
  /** Focus the Kilo view, resolving once the view exists. */
  focus(): Promise<void>
  /** Show the sign-in view, resolving once it is visible. */
  showSignIn(): Promise<void>
}

/**
 * Route an enrollment deep link. Returns false for every other URI so the
 * caller can keep its existing handling. Opens the sign-in view only; it does
 * not start authorization, so a pending attempt is left untouched.
 */
export async function handleIdeEnrollmentUri(
  uri: { path: string; query: string },
  host: IdeEnrollmentHost,
): Promise<boolean> {
  if (!isIdeEnrollmentHandoff(uri.path, uri.query)) return false
  await host.focus()
  await host.showSignIn()
  return true
}

export interface SignInViewHost {
  waitForWebview(): Promise<void>
  waitForBackend(): Promise<void>
  showSignInView(): void
}

/**
 * Reveal the sign-in view as soon as the webview handshake completes; the
 * backend settles separately so a slow remote profile read cannot drop the
 * deep link.
 */
export async function showSignInWhenReady(host: SignInViewHost): Promise<void> {
  await host.waitForWebview()
  host.showSignInView()
  await host.waitForBackend()
}
