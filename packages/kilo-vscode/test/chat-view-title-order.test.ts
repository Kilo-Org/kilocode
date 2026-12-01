import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..")

type MenuEntry = { command: string; group: string; when: string }

const VIEW = "view == kilo-code.v2.chat"
const ORDER = [
  "kilo-code.v2.newSession",
  "kilo-code.v2.history",
  "kilo-code.v2.agentManager.open",
  "kilo-code.v2.profile",
  "kilo-code.v2.marketplace",
  "kilo-code.v2.settings",
]

const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  contributes: { menus: { "view/title": MenuEntry[] } }
}

/** The ORDER commands of one menu group, for the chat in or outside the Secondary Side Bar. */
function entries(group: string, secondary: boolean) {
  const located = `${VIEW} && viewLocation ${secondary ? "==" : "!="} auxiliarybar`
  return manifest.contributes.menus["view/title"]
    .filter((entry) => entry.when === VIEW || entry.when === located)
    .filter((entry) => entry.group.startsWith(`${group}@`) && ORDER.includes(entry.command))
    .map((entry) => ({ command: entry.command, index: Number(entry.group.split("@")[1]) }))
}

describe("chat view title", () => {
  it("keeps the sidebar button order new session, history, agent manager, profile, marketplace, settings", () => {
    const buttons = entries("navigation", false)
    expect(buttons.map((entry) => entry.command)).toEqual(ORDER)
    expect(buttons.map((entry) => entry.index)).toEqual(ORDER.map((_, index) => index))
    expect(entries("actions", false)).toEqual([])
  })

  // The Secondary Side Bar fits three title buttons at its default width, and VS Code hides the first ones when more
  // are contributed. The other three are entries of the overflow menu there.
  it("shows new session, history and agent manager as the only buttons in the Secondary Side Bar", () => {
    expect(entries("navigation", true).map((entry) => entry.command)).toEqual(ORDER.slice(0, 3))
    const menu = entries("actions", true)
    expect(menu.map((entry) => entry.command)).toEqual(ORDER.slice(3))
    expect(menu.map((entry) => entry.index)).toEqual([0, 1, 2])
  })
})
