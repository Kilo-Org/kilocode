export type TerminalKeyEvent = Pick<KeyboardEvent, "defaultPrevented" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">

export interface TerminalKeyHandlerDeps {
  mac: boolean
  hasSelection: () => boolean
  onCopy: () => void
  onSelectAll: () => void
  sendInput: (data: string) => void
}

/**
 * Custom key event handler for ghostty-web's `attachCustomKeyEventHandler`.
 *
 * ghostty-web treats a `true` return value as "consumed": it calls
 * `event.preventDefault()` and skips PTY encoding while letting the event
 * bubble up to VS Code's keybinding handler. Returning `false`
 * lets ghostty-web handle the key normally.
 */
export function createTerminalKeyHandler(deps: TerminalKeyHandlerDeps): (event: TerminalKeyEvent) => boolean {
  return (event) => {
    if (event.defaultPrevented) return true

    if (deps.mac) {
      // ghostty-web skips `ctrl+KeyV` to allow native paste on non-Mac platforms;
      // on macOS Ctrl+V belongs to the shell/editor (e.g., Vim visual block, quoted-insert).
      if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.code === "KeyV") {
        deps.sendInput("\x16")
        return true
      }

      if (event.metaKey && !event.ctrlKey && !event.altKey) {
        return handleMacMetaKey(event, deps)
      }
      return false
    }

    if (event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && event.code === "KeyC") {
      if (deps.hasSelection()) {
        deps.onCopy()
        return true
      }
    }

    return false
  }
}

function handleMacMetaKey(event: TerminalKeyEvent, deps: TerminalKeyHandlerDeps): boolean {
  if (!event.shiftKey && event.code === "KeyC") {
    if (deps.hasSelection()) deps.onCopy()
    return true
  }

  if (!event.shiftKey && event.code === "KeyA") {
    deps.onSelectAll()
    return true
  }

  return false
}
