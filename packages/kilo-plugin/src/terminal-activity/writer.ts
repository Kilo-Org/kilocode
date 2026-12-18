import type { Terminal } from "@xterm/headless"

// At most one batch in xterm and one waiting for its parse callback, measured in UTF-16 code units.
const MAX_BATCH = 64 * 1024

export function createScreenWriter(terminal: Pick<Terminal, "write" | "reset">) {
  let pending = ""
  let writing = false
  let needsReset = false
  let disposed = false

  function flush() {
    if (disposed || writing || !pending) return
    // xterm.reset() clears the screen but leaves an incomplete OSC/CSI in its parser. CAN aborts it.
    const data = needsReset ? "\x18" + pending : pending
    pending = ""
    writing = true
    try {
      if (needsReset) terminal.reset()
      needsReset = false
      terminal.write(data, () => {
        writing = false
        flush()
      })
    } catch {
      // Observation must never interrupt the PTY if its private emulator cannot accept a batch.
      writing = false
      needsReset = true
    }
  }

  return {
    write(chunk: string) {
      if (disposed || !chunk) return
      if (pending.length + chunk.length > MAX_BATCH) {
        pending = ""
        needsReset = true
      }
      if (chunk.length > MAX_BATCH) return
      pending += chunk
      flush()
    },
    ready() {
      return !disposed && !writing && !needsReset
    },
    dispose() {
      disposed = true
      pending = ""
    },
  }
}
