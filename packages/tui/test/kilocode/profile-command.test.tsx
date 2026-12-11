/** @jsxImportSource @opentui/solid */ // kilocode_change - new file
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onCleanup, Show } from "solid-js"
import { registerKiloCommands } from "@/kilocode/kilo-commands"
import { TuiConfigProvider } from "../../src/config"
import { ArgsProvider } from "../../src/context/args"
import { ClipboardProvider } from "../../src/context/clipboard"
import { ExitProvider } from "../../src/context/exit"
import { KVProvider } from "../../src/context/kv"
import { PermissionProvider } from "../../src/context/permission"
import { ProjectProvider } from "../../src/context/project"
import { SDKProvider, useSDK } from "../../src/context/sdk"
import { SyncProvider, useSync } from "../../src/context/sync"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { DialogProvider } from "../../src/ui/dialog"
import { Toast, ToastProvider } from "../../src/ui/toast"
import { wait } from "../cli/cmd/tui/sync-fixture"
import { tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { createFetch, directory, eventSource, json } from "../fixture/tui-sdk"

test("/profile runs when the catalog never connected kilo", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, JSON.stringify({ animations_enabled: false }))
  const seen = { profile: 0 }
  const calls = createFetch((url) => {
    if (url.pathname === "/provider")
      return json({ all: [{ id: "kilo", name: "Kilo Gateway" }], default: {}, connected: [] })
    if (url.pathname === "/provider/auth") return json({})
    if (url.pathname === "/kilo/profile") {
      seen.profile++
      return json({
        profile: { email: "test@example.invalid", name: "Fixture", organizations: [], hasPersonalAccount: true },
        balance: { balance: 5 },
        currentOrgId: null,
      })
    }
    return undefined
  })
  const config = createTuiResolvedConfig()
  let dispatch: ((name: string) => void) | undefined

  function Register() {
    registerKiloCommands(useSDK)
    return (
      <box>
      <text>profile-ready</text>
        <Toast />
      </box>
    )
  }

  function Ready() {
    const sync = useSync()
    return (
      <Show when={sync.status === "complete"}>
        <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
          <DialogProvider>
            <Register />
          </DialogProvider>
        </ThemeProvider>
      </Show>
    )
  }

  function Harness() {
    const renderer = useRenderer()
    const created = createDefaultOpenTuiKeymap(renderer)
    dispatch = (name) => created.dispatchCommand(name)
    onCleanup(registerOpencodeKeymap(created, renderer, config))
    return (
      <TestTuiContexts paths={{ home: tmp.path, state: tmp.path, worktree: tmp.path }}>
        <ClipboardProvider value={{}}>
          <OpencodeKeymapProvider keymap={created}>
            <TuiConfigProvider config={config}>
              <ArgsProvider>
                <KVProvider>
                  <ToastProvider>
                    <SDKProvider
                      url="http://127.0.0.1:4096"
                      directory={directory}
                      fetch={calls.fetch}
                      events={eventSource()}
                    >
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
    await wait(() => app.captureCharFrame().includes("profile-ready"))
    dispatch?.("kilo.profile")
    await wait(() => app.captureCharFrame().includes("test@example.invalid"))
    expect(seen.profile).toBe(1)
    expect(app.captureCharFrame()).toContain("Balance: $5.00")
  } finally {
    app.renderer.destroy()
  }
})
