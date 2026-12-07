import { afterEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { commands, window } from "vscode"
import { chatPlacement } from "../src/chat-placement"

type Container = { id: string }
type Menu = { command: string; alt?: string; when?: string; group?: string }

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as {
  engines: { vscode: string }
  activationEvents: string[]
  contributes: {
    viewsContainers: { activitybar: Container[]; secondarySidebar: Container[] }
    views: Record<string, { type?: string; id: string; name: string; when?: string }[]>
    viewsWelcome?: unknown[]
    commands: { command: string; icon?: string }[]
    menus: Record<string, Menu[]>
  }
}
const CHAT = "kilo-code.v2.chat"
const DEFAULT =
  "kilo-code.v2.chat.defaultViewLocation && workbench.view.extension.kilo-code-v2.defaultViewContainerLocation"
const MOVED =
  "!kilo-code.v2.chat.defaultViewLocation || !workbench.view.extension.kilo-code-v2.defaultViewContainerLocation"

const original = {
  execute: commands.executeCommand,
  register: commands.registerCommand,
  item: window.createStatusBarItem,
}
const patch = (target: object, key: string, value: unknown) => {
  ;(target as Record<string, unknown>)[key] = value
}

afterEach(() => {
  patch(commands, "executeCommand", original.execute)
  patch(commands, "registerCommand", original.register)
  patch(window, "createStatusBarItem", original.item)
})

function activate(state = new Map<string, unknown>()) {
  const executed: unknown[][] = []
  const registered = new Map<string, (...args: unknown[]) => unknown>()
  const item = { name: "", text: "", tooltip: "", command: undefined as unknown, shown: false, dispose: () => {} }
  patch(commands, "executeCommand", async (...args: unknown[]) => void executed.push(args))
  patch(commands, "registerCommand", (id: string, run: (...args: unknown[]) => unknown) => {
    registered.set(id, run)
    return { dispose: () => {} }
  })
  patch(window, "createStatusBarItem", () => ({ ...item, show: () => void (item.shown = true) }))
  const focus = async () => {}
  chatPlacement({
    context: {
      globalState: {
        keys: () => [...state.keys()],
        get: (key: string) => state.get(key),
        update: async (key: string, value: unknown) => void state.set(key, value),
        setKeysForSync: () => {},
      },
    },
    focus,
  })
  return { executed, registered, item, focus, state }
}

describe("chat placement", () => {
  it("shows the chat once after install without taking focus", () => {
    const first = activate()
    expect(first.executed).toEqual([[`${CHAT}.focus`, { preserveFocus: true }]])

    expect(activate(first.state).executed).toEqual([])
  })

  it("opens the sidebar chat when hidden, and opens a tab when the sidebar chat is already visible", () => {
    const run = activate()
    expect(run.registered.get("kilo-code.v2.openChat")).toBe(run.focus)
    expect(manifest.contributes.menus["editor/title"]).toContainEqual({
      command: "kilo-code.v2.openChat",
      alt: "kilo-code.v2.openInTab",
      when: "!kilo-code.v2.chatVisible",
      group: "navigation",
    })
    expect(manifest.contributes.menus["editor/title"]).toContainEqual({
      command: "kilo-code.v2.openInTab",
      when: "kilo-code.v2.chatVisible && activeWebviewPanelId != kilo-code.v2.chatPanel",
      group: "navigation",
    })
    expect(manifest.contributes.commands.find((item) => item.command === "kilo-code.v2.openChat")?.icon).toBe(
      "$(kilo-v2-logo)",
    )
    expect(manifest.contributes.commands.find((item) => item.command === "kilo-code.v2.openInTab")?.icon).toBe(
      "$(kilo-v2-logo)",
    )
  })

  it("moves the chat into the Activity Bar container and back into its own", async () => {
    const primary = manifest.contributes.viewsContainers.activitybar[0].id
    const secondary = manifest.contributes.viewsContainers.secondarySidebar[0].id
    expect(manifest.contributes.views[secondary].map((view) => view.id)).toEqual([CHAT])
    const run = activate(new Map([["kilo-code.v2.chatRevealed", true]]))

    await run.registered.get("kilo-code.v2.moveChatToPrimarySideBar")?.()
    expect(run.executed).toEqual([
      ["vscode.moveViews", { viewIds: [CHAT], destinationId: `workbench.view.extension.${primary}` }],
      ["workbench.action.closeAuxiliaryBar"],
    ])

    run.executed.length = 0
    await run.registered.get("kilo-code.v2.moveChatToSecondarySideBar")?.()
    expect(run.executed).toEqual([
      ["vscode.moveViews", { viewIds: [CHAT], destinationId: `workbench.view.extension.${secondary}` }],
      [`workbench.view.extension.${secondary}.resetViewContainerLocation`],
    ])
  })
})

describe("chat placement manifest", () => {
  // VS Code 1.104 and 1.105 reject the contribution as a proposed API, and older versions ignore it.
  it("requires a VS Code that has the Secondary Side Bar contribution", () => {
    const [major, minor] = manifest.engines.vscode.replace(/^\D+/, "").split(".").map(Number)
    expect(major > 1 || minor >= 106).toBe(true)
  })

  it("offers the move that applies to where the chat is", () => {
    const when = (menu: string, command: string) =>
      manifest.contributes.menus[menu].find((item) => item.command === command)?.when
    expect(when("commandPalette", "kilo-code.v2.moveChatToPrimarySideBar")).toBe(DEFAULT)
    expect(when("commandPalette", "kilo-code.v2.moveChatToSecondarySideBar")).toBe(MOVED)
    expect(when("view/title", "kilo-code.v2.moveChatToPrimarySideBar")).toBe(`view == ${CHAT} && ${DEFAULT}`)
    expect(when("view/title", "kilo-code.v2.moveChatToSecondarySideBar")).toBe(`view == ${CHAT} && (${MOVED})`)
  })

  // A chat moved into the Activity Bar container fills it, as before the chat had its own container.
  it("renders the Sessions view as a webview only while the chat is in its own container", () => {
    const primary = manifest.contributes.viewsContainers.activitybar[0].id
    expect(manifest.contributes.views[primary]).toEqual([
      { type: "webview", id: "kilo-code.v2.sessions", name: "Sessions", when: "kilo-code.v2.chat.defaultViewLocation" },
    ])
    expect(manifest.contributes.viewsWelcome).toBeUndefined()
  })

  it("exposes Open in Tab in both views and restores chat editor tabs on reload", () => {
    expect(manifest.activationEvents).toContain("onWebviewPanel:kilo-code.v2.chatPanel")
    expect(manifest.contributes.menus["view/title"]).toContainEqual({
      command: "kilo-code.v2.openInTab",
      when: `view == ${CHAT}`,
      group: "layout@0",
    })
    expect(manifest.contributes.menus["view/title"]).toContainEqual({
      command: "kilo-code.v2.openInTab",
      when: "view == kilo-code.v2.sessions",
      group: "layout@0",
    })
    expect(manifest.contributes.menus.commandPalette).toContainEqual({
      command: "kilo-code.v2.chatTab.newSession",
      when: "false",
    })
    expect(manifest.contributes.menus.commandPalette).toContainEqual({
      command: "kilo-code.v2.chatTab.history",
      when: "false",
    })
  })
})
