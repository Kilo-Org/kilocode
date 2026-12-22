import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { PermissionRequest } from "../../webview-ui/src/types/messages"

const window = new Window()
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  customElements: window.customElements,
  Event: window.Event,
  MutationObserver: window.MutationObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})

const { render } = await import("solid-js/web")
const { createSignal } = await import("solid-js")
const { SessionContext } = await import("../../webview-ui/src/context/session")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { ConfigContext } = await import("../../webview-ui/src/context/config")
const { PermissionDock } = await import("../../webview-ui/src/components/chat/PermissionDock")

const request: PermissionRequest = {
  id: "permission-approval",
  sessionID: "session-1",
  toolName: "edit",
  patterns: ["demo.txt"],
  always: ["*"],
  args: {},
}
const session = { currentSessionID: () => request.sessionID }
const language = { t: (key: string) => key }
const config = {
  config: () => ({ permission: {} }),
  globalConfig: () => ({ permission: {} }),
  mergedGlobalConfig: () => ({ permission: {} }),
  workspaceConfig: () => ({ permission: {} }),
  homeDir: () => "/home/me",
}
const policy = {
  provenance: "organization_policy" as const,
  capabilities: { always: false, automatic: false },
  revalidation: { revision: 7 },
}
const manual = {
  provenance: "organization_manual" as const,
  capabilities: { always: true, automatic: false },
  revalidation: { revision: 7 },
}
const local = {
  provenance: "local" as const,
  capabilities: { always: true, automatic: true },
  revalidation: { revision: 7 },
}
type Mode =
  | "organizationPolicy"
  | "organizationManual"
  | "localRevalidation"
  | "pureLocal"
  | "legacyManaged"
  | "capabilityDenied"
  | "update"
const cases: Array<{ mode: Mode; request: PermissionRequest }> = [
  { mode: "organizationPolicy", request: { ...request, managed: { revision: 7 }, approval: policy } },
  { mode: "organizationManual", request: { ...request, managed: { revision: 7 }, approval: manual } },
  { mode: "localRevalidation", request: { ...request, approval: local } },
  { mode: "pureLocal", request },
  { mode: "legacyManaged", request: { ...request, managed: { revision: 7 } } },
  {
    mode: "capabilityDenied",
    request: {
      ...request,
      approval: { provenance: "local", capabilities: { always: false, automatic: true } },
    },
  },
  { mode: "update", request: { ...request, approval: local } },
]

for (const item of cases) {
  const root = document.createElement("div")
  document.body.append(root)
  const calls: Array<{ response: string; approved: string[] }> = []
  const [live, setLive] = createSignal(item.request)
  const dispose = render(
    () => (
      <SessionContext.Provider value={session as never}>
        <LanguageContext.Provider value={language as never}>
          <ConfigContext.Provider value={config as never}>
            <PermissionDock
              request={live()}
              responding={false}
              onDecide={(_id, response, approved) => {
                calls.push({ response, approved })
              }}
            />
          </ConfigContext.Provider>
        </LanguageContext.Provider>
      </SessionContext.Provider>
    ),
    root,
  )
  const row = () => root.querySelector('[data-slot="permission-rule-row"]')
  const hints = () =>
    Array.from(root.querySelectorAll('[data-slot="permission-hint"]')).map((element) => element.textContent ?? "")
  const hasHint = (key: string) => hints().includes(key)
  const hasOrganizationHint = () => hasHint("ui.permission.managedApproval") || hasHint("ui.permission.manualApproval")
  try {
    if (item.mode === "organizationPolicy") {
      assert.equal(row(), null)
      assert(hasHint("ui.permission.managedApproval"))
    }
    if (item.mode === "organizationManual") {
      assert(row())
      assert(hasHint("ui.permission.manualApproval"))
      assert(!hasHint("ui.permission.managedApproval"))
    }
    if (item.mode === "localRevalidation" || item.mode === "pureLocal") {
      assert(row())
      assert(!hasOrganizationHint())
    }
    if (item.mode === "legacyManaged") {
      assert.equal(row(), null)
      assert(hasHint("ui.permission.managedApproval"))
    }
    if (item.mode === "capabilityDenied") {
      assert.equal(row(), null)
      assert(!hasOrganizationHint())
    }
    if (item.mode === "update") {
      assert(row())
      assert(!hasOrganizationHint())
      setLive({ ...item.request, managed: { revision: 7 }, approval: policy })
      assert.equal(row(), null)
      assert(hasHint("ui.permission.managedApproval"))
      const button = root.querySelector<HTMLButtonElement>('[data-slot="permission-actions"] button:first-child')
      assert(button)
      button.click()
      assert.deepEqual(calls, [{ response: "once", approved: [] }])
    }
  } finally {
    dispose()
    root.remove()
  }
}

await window.happyDOM.close()
