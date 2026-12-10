import { expect, test } from "bun:test"
import { Terminal } from "@xterm/headless"
import { createScreenWriter } from "../src/terminal-activity/writer"

// Hold each write at the parser boundary so replay and live chunks can arrive before it completes.
function fixture() {
  const terminal = new Terminal({ allowProposedApi: true })
  const writes: { data: string | Uint8Array; done?: () => void }[] = []
  const writer = createScreenWriter({
    reset: () => terminal.reset(),
    write: (data, done) => writes.push({ data, done }),
  })
  return {
    writer,
    writes,
    line() {
      const buffer = terminal.buffer.active
      return buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true)
    },
    async parse() {
      const next = writes.shift()
      if (!next) throw new Error("No pending xterm write")
      await new Promise<void>((resolve) => terminal.write(next.data, resolve))
      next.done?.()
    },
    [Symbol.dispose]() {
      writer.dispose()
      terminal.dispose()
    },
  }
}

test("live output arriving during attachment replay is parsed in order before the screen is ready", async () => {
  using screen = fixture()
  screen.writer.write("replay\x1b[")
  screen.writer.write("2K\r")
  screen.writer.write("live")
  expect(screen.writes).toHaveLength(1)
  expect(screen.writer.ready()).toBe(false)
  await screen.parse()
  expect(screen.writer.ready()).toBe(false)
  await screen.parse()
  expect(screen.writer.ready()).toBe(true)
  expect(screen.line()).toBe("live")
})

test("overflow while parsing keeps only a bounded batch of fresh output and resets a partial OSC", async () => {
  using screen = fixture()
  screen.writer.write("stale\x1b]777;unfinished")
  const chunk = "x".repeat(8192)
  for (let i = 0; i < 128; i++) screen.writer.write(chunk)
  screen.writer.write("\r\nfresh")
  expect(screen.writes).toHaveLength(1)
  await screen.parse()
  expect(screen.writer.ready()).toBe(false)
  expect(screen.writes).toHaveLength(1)
  expect(screen.writes[0].data.length).toBeLessThanOrEqual(64 * 1024 + 1)
  await screen.parse()
  expect(screen.writer.ready()).toBe(true)
  expect(screen.line()).toBe("fresh")
})

test("oversized replay never reaches xterm and readiness recovers only after subsequent output", async () => {
  using screen = fixture()
  screen.writer.write("x".repeat(2 * 1024 * 1024))
  screen.writer.write("")
  expect(screen.writes).toHaveLength(0)
  expect(screen.writer.ready()).toBe(false)
  screen.writer.write("new")
  expect(screen.writer.ready()).toBe(false)
  await screen.parse()
  expect(screen.writer.ready()).toBe(true)
  expect(screen.line()).toBe("new")
})

test("dispose ignores subsequent writes and never flushes pending replay from a late callback", async () => {
  using screen = fixture()
  screen.writer.write("stale")
  screen.writer.write("x".repeat(2 * 1024 * 1024))
  screen.writer.write("pending")
  screen.writer.dispose()
  screen.writer.write("after close")
  await screen.parse()
  expect(screen.writes).toHaveLength(0)
  expect(screen.writer.ready()).toBe(false)
})
