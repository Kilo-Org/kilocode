export interface HostChords {
  main: string[]
  side: string[]
}

export interface AgentManagerKeybindingsMessage {
  type: "agentManager.keybindings"
  bindings: Record<string, string>
  chords?: HostChords
}

type Chord = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">

const punctuation: Record<string, string> = {
  BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'",
  Backquote: "`", Comma: ",", Period: ".", Slash: "/", Minus: "-", Equal: "=",
}

/** Match a single VS Code keybinding, without treating extra modifiers as a match. */
export function matchesHostChord(event: Chord, bindings: readonly string[], mac: boolean): boolean {
  if (!bindings.length) return false
  const key = event.key.toLowerCase().replace(/^arrow/, "").replace(/^ $/, "space")
  const physical = punctuation[event.code] ?? /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code)?.[1]?.toLowerCase()
  const modifiers = [event.ctrlKey && "ctrl", event.metaKey && (mac ? "cmd" : "win"), event.shiftKey && "shift", event.altKey && "alt"].filter(Boolean)
  return bindings.some((raw) => {
    const parts = raw.split("+")
    const boundKey = parts.pop()
    return parts.length === modifiers.length && modifiers.every((mod) => parts.includes(String(mod))) &&
      (boundKey === key || boundKey === physical || boundKey === `[${event.code.toLowerCase()}]`)
  })
}
