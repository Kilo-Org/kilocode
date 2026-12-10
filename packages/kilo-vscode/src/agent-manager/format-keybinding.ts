import { formatKeybinding, type Binding } from "../keybinding-format"
import type { AgentManagerKeybindingsMessage, HostChords } from "../../webview-ui/agent-manager/chords"

/** Agent Manager command prefix for keybinding extraction. */
const AM_PREFIX = "kilo-code.v2.agentManager."

/** Context key that reports focus inside the side terminal instead of the tab area. */
const SIDE_TERMINAL_FOCUSED = "kilo-code.v2.agentManager.sideTerminalFocused"

/** Forward raw bindings, not the last display label for each command. A command can have several keys. */
export function buildHostChords(bindings: Binding[], mac: boolean): HostChords {
  const keys = (side: boolean) => {
    const context: Record<string, boolean> = {
      "activeWebviewPanelId == 'kilo-code.v2.agentManagerPanel'": true,
      "kilo-code.v2.sidebarFocused": false,
      [SIDE_TERMINAL_FOCUSED]: side,
      terminalFocus: false, // VS Code's integrated terminal, not the embedded one.
      isMac: mac,
      isLinux: !mac && process.platform === "linux",
      isWindows: !mac && process.platform === "win32",
    }
    return [...new Set(bindings.flatMap((binding) => {
      if (!binding.command.startsWith(AM_PREFIX)) return []
      const key = (mac ? (binding.mac ?? binding.key) : binding.key)?.trim().toLowerCase()
      if (!key || /\s/.test(key) || !matchesPanelContext(binding.when, context)) return []
      return [key]
    }))]
  }
  return { main: keys(false), side: keys(true) }
}

// Only project contexts we can determine here. Unknown workbench contexts must not swallow a shell key.
function matchesPanelContext(when: string | undefined, context: Record<string, boolean>): boolean {
  if (!when) return true
  // The contributed Run binding checks the native terminal. That group is true in a webview.
  return when.replace(/\s*&&\s*\(isMac \|\| !terminalFocus\)/, "").split("||").some((group) =>
    group.split("&&").every((part) => {
      const term = part.trim().replace(/\s*==\s*/, " == ")
      const negate = term.startsWith("!")
      const name = negate ? term.slice(1).trim() : term
      return Object.hasOwn(context, name) && context[name] !== negate
    }),
  )
}

/** Global commands whose keybindings are forwarded to the webview. */
const GLOBAL_KEYBINDINGS: Record<string, string> = {
  "kilo-code.v2.toggleAutoApprove": "toggleAutoApprove",
  "kilo-code.v2.cycleAgentMode": "cycleAgentMode",
  "kilo-code.v2.cyclePreviousAgentMode": "cyclePreviousAgentMode",
  "kilo-code.v2.settingsSearch": "settingsSearch",
}

/** [binding name, command suffix, key after the cmd/ctrl modifier] */
const FALLBACKS: Array<[string, string, string]> = [
  ["search", "search", "shift+f"],
  ["runScript", "runScript", "e"],
  ["toggleDiff", "toggleDiff", "d"],
  ["showShortcuts", "showShortcuts", "shift+/"],
  ["previousTerminal", "previousTerminal", "shift+["],
  ["nextTerminal", "nextTerminal", "shift+]"],
  ["newTerminalCenter", "newTerminalTab", "shift+t"],
  ["newTerminalTerminal", "newSideTerminal", "t"],
]

function addBinding(bindings: Record<string, string>, name: string, value: string, when?: string): void {
  if (name === "newTerminalTab" && when?.includes(`!${SIDE_TERMINAL_FOCUSED}`)) {
    bindings.newTerminalCenter = value
    return
  }
  if (name === "newSideTerminal" && when?.includes(SIDE_TERMINAL_FOCUSED)) {
    bindings.newTerminalTerminal = value
    return
  }
  if (name === "newTerminalTab" || name === "newSideTerminal") return
  bindings[name] = value
}

function addRawBinding(
  bindings: Record<string, string>,
  kb: { command: string; key?: string; mac?: string; when?: string },
  mac: boolean,
): void {
  const raw = mac ? (kb.mac ?? kb.key) : kb.key
  if (!raw) return
  const value = formatKeybinding(raw, mac)
  const name = GLOBAL_KEYBINDINGS[kb.command]
  if (name) {
    bindings[name] = value
    return
  }
  // `agentManager.open` is the panel toggle, not an action inside the panel.
  if (kb.command === `${AM_PREFIX}open`) {
    bindings.agentManagerOpen = value
    return
  }
  if (kb.command.startsWith(AM_PREFIX)) {
    addBinding(bindings, kb.command.slice(AM_PREFIX.length), value, kb.when)
  }
}

/**
 * Build a keybinding map from VS Code's raw `contributes.keybindings` array.
 * Returns a record of action name → formatted shortcut string.
 */
export function buildKeybindingMap(
  keybindings: Array<{ command: string; key?: string; mac?: string; when?: string }>,
  mac: boolean,
): Record<string, string> {
  const bindings: Record<string, string> = {}

  for (const kb of keybindings) {
    addRawBinding(bindings, kb, mac)
  }

  // Ensure fallback bindings are present when the command is missing from a
  // cached packageJSON (extension not fully reloaded). A command the user
  // unbound has a key-less entry, so its fallback is not added.
  const removed = new Set(keybindings.filter((kb) => !kb.key && !kb.mac).map((kb) => kb.command))
  for (const [name, command, key] of FALLBACKS) {
    if (bindings[name] || removed.has(AM_PREFIX + command)) continue
    bindings[name] = formatKeybinding(mac ? `cmd+${key}` : `ctrl+${key}`, mac)
  }

  return bindings
}

export function keybindingsMessage(raw: Binding[], mac: boolean): AgentManagerKeybindingsMessage {
  return { type: "agentManager.keybindings", bindings: buildKeybindingMap(raw, mac), chords: buildHostChords(raw, mac) }
}
