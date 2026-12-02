/** Marker the web sign-in page sends instead of an API key. */
export const IDE_ENROLLMENT_HANDOFF = "ide-enrollment"

/**
 * True when a `vscode://kilocode.kilo-code/kilocode` link asks the extension to
 * start its own sign-in flow (the web page no longer embeds a credential).
 */
export function isIdeEnrollmentHandoff(path: string, query: string): boolean {
  return path === "/kilocode" && new URLSearchParams(query).get("handoff") === IDE_ENROLLMENT_HANDOFF
}
