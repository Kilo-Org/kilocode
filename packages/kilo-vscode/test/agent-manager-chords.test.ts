import { describe, expect, it } from "bun:test"
import { buildHostChords } from "../src/agent-manager/format-keybinding"
import { mergeUserKeybindings } from "../src/keybinding-format"
import { matchesHostChord } from "../webview-ui/agent-manager/chords"
import manifest from "../package.json"

const prefix = "kilo-code.v2.agentManager."
const key = (key: string, code: string, modifiers: Partial<KeyboardEvent> = {}) => ({
  key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...modifiers,
})

describe("Agent Manager host chords", () => {
  it("reserves only the platform binding with exact modifiers", () => {
    const mac = buildHostChords(manifest.contributes.keybindings, true)
    const other = buildHostChords(manifest.contributes.keybindings, false)
    for (const letter of ["d", "e", "w"]) {
      const code = `Key${letter.toUpperCase()}`
      expect(matchesHostChord(key(letter, code, { ctrlKey: true }), mac.main, true)).toBe(false)
      expect(matchesHostChord(key(letter, code, { ctrlKey: true }), other.main, false)).toBe(true)
      expect(matchesHostChord(key(letter, code, { metaKey: true }), mac.main, true)).toBe(true)
    }
    expect(matchesHostChord(key("e", "KeyE", { metaKey: true, shiftKey: true }), mac.main, true)).toBe(false)
    expect(matchesHostChord(key("Enter", "Enter", { shiftKey: true }), mac.main, true)).toBe(false)
    expect(matchesHostChord(key("v", "KeyV", { metaKey: true }), mac.main, true)).toBe(false)
    expect(matchesHostChord(key("?", "Slash", { metaKey: true, shiftKey: true }), mac.main, true)).toBe(true)
  })

  it("uses user unbindings and remaps, preserving secondary and side-only bindings", () => {
    const raw = mergeUserKeybindings(manifest.contributes.keybindings, [
      { command: `-${prefix}showTerminal`, key: "cmd+/" },
      { command: `${prefix}showTerminal`, key: "ctrl+alt+u" },
      { command: `${prefix}newSideTerminal`, key: "ctrl+alt+s", when: `${prefix}sideTerminalFocused` },
      { command: `${prefix}newSideTerminal`, key: "ctrl+alt+j", when: "editorTextFocus" },
    ], true)
    const chords = buildHostChords(raw, true)
    expect(chords.main).not.toContain("cmd+/")
    expect(chords.main).toContain("ctrl+alt+u")
    expect(chords.main).toContain("cmd+f")
    expect(chords.main).toContain("cmd+shift+f")
    expect(chords.main).not.toContain("ctrl+alt+s")
    expect(chords.side).toContain("ctrl+alt+s")
    expect(chords.side).not.toContain("ctrl+alt+j")
  })
})
