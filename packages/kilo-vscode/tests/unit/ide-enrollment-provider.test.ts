import { afterEach, describe, expect, it } from "bun:test"
import { KiloProvider } from "../../src/KiloProvider"
import { KiloConnectionService } from "../../src/services/cli-backend/connection-service"

const resources: { dispose(): void }[] = []

afterEach(() => {
  for (const resource of resources.splice(0).reverse()) resource.dispose()
})

function attach(options: { connectionState?: string } = {}) {
  const connection = new KiloConnectionService({} as never)
  resources.push(connection)
  const provider = new KiloProvider({} as never, connection, undefined, {})
  resources.push(provider)

  const gate = Promise.withResolvers<void>()
  const internal = provider as unknown as {
    initConnectionPromise: Promise<void>
    connectionState: string
    syncWebviewState: (reason: string) => Promise<void>
  }
  internal.initConnectionPromise = Promise.resolve()
  internal.connectionState = options.connectionState ?? "connected"
  internal.syncWebviewState = () => gate.promise

  const pending = Promise.withResolvers<(message: Record<string, unknown>) => Promise<void>>()
  const sent: unknown[] = []
  const webview = {
    postMessage: async (message: unknown) => sent.push(message),
    onDidReceiveMessage: (handler: (message: Record<string, unknown>) => Promise<void>) => {
      pending.resolve(handler)
      return { dispose: () => {} }
    },
  }
  provider.attachToWebview(webview as never)
  return { provider, sent, receive: pending.promise, release: gate.resolve }
}

describe("enrollment deep link readiness", () => {
  it("shows the sign-in view at the webview handshake while the profile read is pending", async () => {
    const { provider, sent, receive, release } = attach()

    const shown = provider.showSignIn()
    expect(sent).not.toContainEqual({ type: "navigate", view: "profile" })

    const handle = await receive
    const handled = handle({ type: "webviewReady" })

    await shown
    expect(sent).toContainEqual({ type: "navigate", view: "profile" })

    release()
    await handled
  })

  it("answers a sign-in click while the backend is still connecting", async () => {
    const { sent, receive } = attach({ connectionState: "connecting" })

    const handle = await receive
    await handle({ type: "login" })

    expect(sent).toContainEqual({
      type: "deviceAuthFailed",
      error: "The Kilo backend is still starting. Retry in a moment.",
    })
  })

  it("answers a reconnect click while the backend is still connecting", async () => {
    const { sent, receive } = attach({ connectionState: "connecting" })

    const handle = await receive
    await handle({ type: "reconnectKilo" })

    expect(sent).toContainEqual({
      type: "deviceAuthFailed",
      error: "The Kilo backend is still starting. Retry in a moment.",
    })
  })
})
