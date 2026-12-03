import { describe, expect, it } from "bun:test"
import {
  IDE_ENROLLMENT_HANDOFF,
  handleIdeEnrollmentUri,
  isIdeEnrollmentHandoff,
  showSignInWhenReady,
} from "../../src/ide-enrollment"

function deferred() {
  const { promise, resolve } = Promise.withResolvers<void>()
  return { promise, resolve }
}

describe("IDE enrollment handoff", () => {
  it("accepts every path the web sign-in page emits", () => {
    // URLs produced by getExtensionUrl for source=vscode (with and without a path).
    expect(isIdeEnrollmentHandoff("/kilocode", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(true)
    expect(isIdeEnrollmentHandoff("/kilocode/profile", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(true)
  })

  it("ignores other paths and links without the marker", () => {
    expect(isIdeEnrollmentHandoff("/kilocode/s/abc", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(false)
    expect(isIdeEnrollmentHandoff("/kilocode/switch", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(false)
    expect(isIdeEnrollmentHandoff("/kilocode/model", `handoff=${IDE_ENROLLMENT_HANDOFF}`)).toBe(false)
    expect(isIdeEnrollmentHandoff("/kilocode", "")).toBe(false)
    expect(isIdeEnrollmentHandoff("/kilocode", "handoff=other")).toBe(false)
  })

  it("opens the sign-in view without starting authorization", async () => {
    const calls: string[] = []
    const provider = {
      focus: async () => {
        calls.push("focus")
      },
      showSignIn: async () => {
        calls.push("showSignIn")
      },
      login: async () => {
        calls.push("login")
      },
    }

    const handled = await handleIdeEnrollmentUri(
      { path: "/kilocode/profile", query: `handoff=${IDE_ENROLLMENT_HANDOFF}` },
      provider,
    )

    expect(handled).toBe(true)
    expect(calls).toEqual(["focus", "showSignIn"])
  })

  it("leaves unrelated URIs to the caller", async () => {
    const provider = { focus: async () => {}, showSignIn: async () => {}, login: async () => {} }
    let called = false
    provider.showSignIn = async () => {
      called = true
    }

    expect(await handleIdeEnrollmentUri({ path: "/kilocode/s/abc", query: "handoff=ide-enrollment" }, provider)).toBe(
      false,
    )
    expect(called).toBe(false)
  })

  it("shows the sign-in view at the webview handshake while the backend settles", async () => {
    const webview = deferred()
    const backend = deferred()
    const shown: string[] = []
    const coldStart = handleIdeEnrollmentUri(
      { path: "/kilocode", query: `handoff=${IDE_ENROLLMENT_HANDOFF}` },
      {
        focus: async () => {},
        showSignIn: () =>
          showSignInWhenReady({
            waitForWebview: () => webview.promise,
            waitForBackend: () => backend.promise,
            showSignInView: () => shown.push("signInView"),
          }),
      },
    )

    await Promise.resolve()
    expect(shown).toEqual([])

    webview.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(shown).toEqual(["signInView"])

    backend.resolve()
    await coldStart
    expect(shown).toEqual(["signInView"])
  })
})
