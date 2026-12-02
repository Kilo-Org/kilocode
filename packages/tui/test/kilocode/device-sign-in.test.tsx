/** @jsxImportSource @opentui/solid */ // kilocode_change - new file
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { afterEach, expect, test } from "bun:test"
import { onCleanup, onMount, Show } from "solid-js"
import { DialogProvider as ConnectDialog } from "../../src/component/dialog-provider"
import { TuiConfigProvider } from "../../src/config"
import { ArgsProvider } from "../../src/context/args"
import { ClipboardProvider } from "../../src/context/clipboard"
import { ExitProvider } from "../../src/context/exit"
import { KVProvider } from "../../src/context/kv"
import { PermissionProvider } from "../../src/context/permission"
import { ProjectProvider } from "../../src/context/project"
import { SDKProvider } from "../../src/context/sdk"
import { SyncProvider, useSync } from "../../src/context/sync"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { Toast, ToastProvider } from "../../src/ui/toast"
import { wait } from "../cli/cmd/tui/sync-fixture"
import { tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { createFetch, directory, eventSource, json } from "../fixture/tui-sdk"

afterEach(() => {
  delete process.env.KILO_CLI_TOKEN_ISSUER
  delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
})

for (const outcome of [
  "approved",
  "denied",
  "dismissed",
  "dismissed before challenge",
  "legacy after dismissing the picker",
  "second refusal before the challenge",
] as const) {
  test(`Kilo device sign-in: ${outcome}`, async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, JSON.stringify({ animations_enabled: false }))
    // The dialog only takes the managed path when the CLI opt-in is on; the legacy case proves
    // that flag off keeps the exact legacy sign-in behavior.
    const legacy = outcome === "legacy after dismissing the picker"
    if (legacy) {
      delete process.env.KILO_CLI_TOKEN_ISSUER
      delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
    } else {
      process.env.KILO_CLI_TOKEN_ISSUER = "uts"
      process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE = "1"
    }
    const authorization = Promise.withResolvers<Response>()
    const callback = Promise.withResolvers<Response>()
    const attemptID = "fixture-attempt"
    const wire: { path: string; method: string; query: string | null; body: unknown; signal: AbortSignal }[] = []
    const calls = createFetch((url) => {
      if (url.pathname === "/provider")
        return json({ all: [{ id: "kilo", name: "Kilo Gateway" }], default: {}, connected: [] })
      if (url.pathname === "/provider/auth")
        return json({ kilo: [{ type: "oauth", label: "Kilo Gateway (Device Authorization)" }] })
      if (url.pathname === "/instance/dispose") return json(true)
      return undefined
    })
    async function fetch(input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (!url.pathname.startsWith("/provider/kilo/oauth") && url.pathname !== "/kilo/profile") {
        return calls.fetch(request)
      }
      wire.push({
        path: url.pathname,
        method: request.method,
        query: url.searchParams.get("attemptID"),
        body: request.body ? await request.json() : undefined,
        signal: request.signal,
      })
      if (url.pathname.endsWith("/authorize")) {
        if (wire.filter((item) => item.path.endsWith("/authorize")).length > 1) {
          return json({ name: "BadRequest", data: { reason: "sign_in_in_progress" } }, { status: 400 })
        }
        return authorization.promise
      }
      if (url.pathname.endsWith("/callback")) return callback.promise
      if (request.method === "DELETE") return json(true)
      if (url.pathname === "/kilo/profile") {
        return json({
          profile: {
            email: "test@example.invalid",
            organizations: [{ id: "fixture-org", name: "Fixture Organization", role: "member" }],
          },
        })
      }
      throw new Error(`Unexpected request: ${url.pathname}`)
    }
    fetch.preconnect = globalThis.fetch.preconnect
    const config = createTuiResolvedConfig()

    function OpenDialog() {
      const dialog = useDialog()
      onMount(() => dialog.replace(() => <ConnectDialog />))
      return <Toast />
    }

    function Ready() {
      const sync = useSync()
      return (
        <Show when={sync.status === "complete"}>
          <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
            <DialogProvider>
              <OpenDialog />
            </DialogProvider>
          </ThemeProvider>
        </Show>
      )
    }

    function Harness() {
      const renderer = useRenderer()
      const keymap = createDefaultOpenTuiKeymap(renderer)
      onCleanup(registerOpencodeKeymap(keymap, renderer, config))
      return (
        <TestTuiContexts paths={{ home: tmp.path, state: tmp.path, worktree: tmp.path }}>
          <ClipboardProvider value={{}}>
            <OpencodeKeymapProvider keymap={keymap}>
              <TuiConfigProvider config={config}>
                <ArgsProvider>
                  <KVProvider>
                    <ToastProvider>
                      <SDKProvider url="http://test" directory={directory} fetch={fetch} events={eventSource()}>
                        <PermissionProvider>
                          <ProjectProvider>
                            <ExitProvider
                              exit={(error) => {
                                throw error
                              }}
                            >
                              <SyncProvider>
                                <Ready />
                              </SyncProvider>
                            </ExitProvider>
                          </ProjectProvider>
                        </PermissionProvider>
                      </SDKProvider>
                    </ToastProvider>
                  </KVProvider>
                </ArgsProvider>
              </TuiConfigProvider>
            </OpencodeKeymapProvider>
          </ClipboardProvider>
        </TestTuiContexts>
      )
    }

    const app = await testRender(() => <Harness />, { width: 100, height: 30 })
    try {
      await wait(() => app.captureCharFrame().includes("Kilo Gateway"))
      app.mockInput.pressEnter()
      await wait(() => wire.length === 1)
      expect(wire[0]).toMatchObject({ path: "/provider/kilo/oauth/authorize", method: "POST", body: { method: 0 } })
      if (outcome === "dismissed before challenge" || legacy) {
        app.mockInput.pressEscape()
        await wait(() => !app.captureCharFrame().includes("Connect a provider"))
      }
      if (outcome === "second refusal before the challenge") {
        // A second selection is refused while the first attempt is still starting.
        app.mockInput.pressEnter()
        await wait(() => wire.filter((item) => item.path.endsWith("/authorize")).length === 2)
        expect(wire[1]).toMatchObject({ path: "/provider/kilo/oauth/authorize", method: "POST", body: { method: 0 } })
        await app.flush()
        // The refusal belongs to the second attempt: the first one keeps the picker and its attempt.
        expect(app.captureCharFrame()).toContain("Connect a provider")
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
      }
      authorization.resolve(
        json({
          attemptID: legacy ? undefined : attemptID,
          method: "auto",
          url: "http://test/device",
          instructions: "Sign-in code",
        }),
      )
      if (legacy) {
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Fixture Organization"))
        expect(wire.map((item) => [item.method, item.path])).toEqual([
          ["POST", "/provider/kilo/oauth/authorize"],
          ["POST", "/provider/kilo/oauth/callback"],
          ["GET", "/kilo/profile"],
        ])
        expect(wire[1].body).toEqual({ method: 0 })
        return
      }
      if (outcome === "second refusal before the challenge") {
        await wait(() => app.captureCharFrame().includes("Waiting for authorization"))
        expect(wire.find((item) => item.path.endsWith("/callback"))).toMatchObject({
          path: "/provider/kilo/oauth/callback",
          method: "POST",
          body: { method: 0, attemptID },
        })
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Signed in to your Kilo personal account"))
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        return
      }
      if (outcome !== "dismissed before challenge") {
        await wait(() => wire.length === 2 && app.captureCharFrame().includes("Waiting for authorization"))
        expect(wire[1]).toMatchObject({
          path: "/provider/kilo/oauth/callback",
          method: "POST",
          body: { method: 0, attemptID },
        })
      }
      if (outcome === "approved") {
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Signed in to your Kilo personal account"))
        expect(wire.map((item) => item.method)).toEqual(["POST", "POST"])
      } else {
        if (outcome === "denied") {
          callback.resolve(
            json({ name: "ProviderAuthOauthCallbackFailed", data: { reason: "denied" } }, { status: 400 }),
          )
          await wait(() => app.captureCharFrame().includes("Kilo sign-in failed."))
        }
        if (outcome === "dismissed") app.mockInput.pressEscape()
        const expected = outcome === "dismissed before challenge" ? ["POST", "DELETE"] : ["POST", "POST", "DELETE"]
        await wait(() => wire.length === expected.length)
        expect(wire.map((item) => item.method)).toEqual(expected)
        expect(wire.at(-1)).toMatchObject({ path: "/provider/kilo/oauth", query: attemptID })
        if (outcome === "dismissed") {
          expect(wire[1].signal.aborted).toBe(true)
          callback.resolve(json(true))
        }
      }
      await app.flush()
      expect(app.captureCharFrame()).not.toContain("Waiting for authorization")
      if (outcome !== "approved") expect(app.captureCharFrame()).not.toContain("Signed in to your Kilo personal account")
    } finally {
      authorization.resolve(json(null))
      callback.resolve(json(false))
      app.renderer.destroy()
    }
  })
}
