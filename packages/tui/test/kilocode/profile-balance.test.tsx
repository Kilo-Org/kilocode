/** @jsxImportSource @opentui/solid */ // kilocode_change - new file
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onCleanup } from "solid-js"
import { DialogKiloProfile } from "@/kilocode/components/dialog-kilo-profile"
import { TuiConfigProvider } from "../../src/config"
import { ClipboardProvider } from "../../src/context/clipboard"
import { KVProvider } from "../../src/context/kv"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { DialogProvider } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { wait } from "../cli/cmd/tui/sync-fixture"

const profile = {
  email: "test@example.invalid",
  name: "Fixture",
  organizations: [{ id: "fixture-org", name: "Fixture Organization", role: "member" }],
}

async function render(
  currentOrgId: string | null,
  opts: { profile?: typeof profile; policyOrganization?: boolean } = {},
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, JSON.stringify({ animations_enabled: false }))
  const config = createTuiResolvedConfig()
  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    onCleanup(registerOpencodeKeymap(keymap, renderer, config))
    return (
      <TestTuiContexts paths={{ home: tmp.path, state: tmp.path, worktree: tmp.path }}>
        <ClipboardProvider value={{}}>
          <OpencodeKeymapProvider keymap={keymap}>
            <TuiConfigProvider config={config}>
              <ToastProvider>
                <KVProvider>
                  <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
                    <DialogProvider>
                      <DialogKiloProfile
                        profile={opts.profile ?? profile}
                        balance={{ balance: 12.3 }}
                        currentOrgId={currentOrgId}
                        policyOrganization={opts.policyOrganization}
                      />
                    </DialogProvider>
                  </ThemeProvider>
                </KVProvider>
              </ToastProvider>
            </TuiConfigProvider>
          </OpencodeKeymapProvider>
        </ClipboardProvider>
      </TestTuiContexts>
    )
  }
  const app = await testRender(() => <Harness />, { width: 100, height: 30 })
  try {
    await wait(() => app.captureCharFrame().includes("Balance") || app.captureCharFrame().includes("balance"))
    return app.captureCharFrame()
  } finally {
    app.renderer.destroy()
  }
}

test("profile dialog labels the managed balance as personal while a team is active", async () => {
  const frame = await render("fixture-org")
  expect(frame).toContain("Personal balance")
  expect(frame).toContain("$12.30")
})

test("profile dialog labels the balance plainly on the personal account", async () => {
  const frame = await render(null)
  expect(frame).toContain("Balance: $12.30")
  expect(frame).not.toContain("Personal balance")
})

test("profile dialog tells an organization-only account to select an organization", async () => {
  const frame = await render(null, {
    profile: { ...profile, hasPersonalAccount: false } as typeof profile,
    policyOrganization: true,
  })
  expect(frame).toContain("Organization policy")
  expect(frame).toContain("Select an organization")
  expect(frame).toContain("Personal access is disabled.")
  expect(frame).not.toContain("Personal Account")
})

test("profile dialog attributes the organization policy instead of a personal account when personal is disabled", async () => {
  const frame = await render("fixture-org", {
    profile: { ...profile, hasPersonalAccount: false } as typeof profile,
    policyOrganization: true,
  })
  expect(frame).toContain("Fixture Organization (member)")
  expect(frame).toContain("Organization policy")
  expect(frame).toContain("Personal access is disabled.")
  expect(frame).not.toContain("Personal Account")
})

test("profile dialog shows an unavailable account when the selected organization is absent", async () => {
  const frame = await render("missing-org", {
    profile: { ...profile, hasPersonalAccount: false } as typeof profile,
    policyOrganization: true,
  })
  expect(frame).toContain("Team: Unavailable account")
  expect(frame).not.toContain("Select an organization")
  expect(frame).not.toContain("Personal Account")
})

test("profile dialog shows an unavailable account for a policy account with no selection and no organizations", async () => {
  const frame = await render(null, {
    profile: { ...profile, hasPersonalAccount: false, organizations: [] } as unknown as typeof profile,
    policyOrganization: true,
  })
  expect(frame).toContain("Team: Unavailable account")
  expect(frame).not.toContain("No organization selected")
  expect(frame).not.toContain("Select an organization")
  expect(frame).not.toContain("Personal Account")
})
