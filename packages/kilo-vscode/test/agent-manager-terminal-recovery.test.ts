import { expect, test } from "bun:test"
import { PTY_EXITED, PTY_GONE, TERMINAL_UNAVAILABLE } from "../src/agent-manager/pty-close"
import { createTerminalConnection } from "../webview-ui/agent-manager/terminal/connection"
import { createWriteBatcher } from "../webview-ui/agent-manager/terminal/replay"
import type { InMessage, OutMessage } from "../webview-ui/agent-manager/v2/bridge"

const openType = "agentManager.terminal.socket.open"
const sendType = "agentManager.terminal.socket.send"

function fixture(restartable = true) {
  const messages: OutMessage[] = []
  const output: (string | Uint8Array)[] = []
  const listeners = new Set<(message: InMessage) => void>()
  const emit = (message: InMessage) => [...listeners].forEach((fn) => fn(message))
  const term = { cols: 80, rows: 24, reset: () => (output.length = 0), focus: () => {} }
  let nextSocket: ((msg: Extract<OutMessage, { type: typeof openType }>) => void) | undefined
  let writing = false
  const batcher = createWriteBatcher((data, done) => {
    writing = true
    output.push(data)
    if (typeof data === "string" && data.includes("query")) controller.send("reply")
    writing = false
    done?.()
  }, () => 1, () => {})
  const controller = createTerminalConnection({
    term,
    props: { terminalId: "terminal:stable", restartable },
    vscode: {
      postMessage: (message) => {
        messages.push(message)
        if (message.type === openType) nextSocket?.(message)
      },
      onMessage: (fn) => {
        listeners.add(fn)
        return () => { listeners.delete(fn) }
      },
    },
    t: (key) => key,
    batcher,
    clearActivity: () => {},
    setRecovery: () => {},
    isClosed: () => false,
    isWriting: () => writing,
    shouldFlushEcho: () => true,
    consumeUser: () => !writing,
  })
  return {
    controller,
    messages,
    output,
    next: () => new Promise<Extract<OutMessage, { type: typeof openType }>>((resolve) => { nextSocket = resolve }),
    opened: (socketId: string) => emit({ type: "agentManager.terminal.socket.opened", socketId }),
    frame: (socketId: string, data: string | Uint8Array) =>
      emit({ type: "agentManager.terminal.socket.message", socketId, data }),
    boundary: (socketId: string, cursor: number) =>
      emit({ type: "agentManager.terminal.socket.message", socketId, data: new TextEncoder().encode(`\0{"cursor":${cursor}}`) }),
    closed: (socketId: string, code: number, reason = "") =>
      emit({ type: "agentManager.terminal.socket.closed", socketId, code, reason }),
    sent: () => messages.filter((msg) => msg.type === sendType).map((msg) => msg.data),
  }
}

test("retries the same terminal from its cursor and releases first input exactly once after replay", async () => {
  const f = fixture()
  try {
    const first = f.next()
    f.controller.open()
    const { socketId } = await first
    f.opened(socketId)
    f.frame(socketId, "query")
    f.controller.send("startup-input")
    expect(f.sent()).toEqual([])
    f.boundary(socketId, 5)
    expect(f.sent()).toEqual(["replystartup-input"])
    f.frame(socketId, "😀")
    const next = f.next()
    f.closed(socketId, 1006)
    f.controller.send("\r")
    const again = await next
    expect(again).toMatchObject({ terminalId: "terminal:stable", cursor: 7 })
    expect(again.socketId).not.toBe(socketId)
    f.opened(again.socketId)
    f.frame(again.socketId, "query")
    expect(f.sent()).toHaveLength(1)
    f.boundary(again.socketId, 12)
    f.boundary(again.socketId, 12)
    expect(f.sent()).toEqual(["replystartup-input", "\r"])
    expect(f.messages.some((m) => m.type === "agentManager.terminal.restart")).toBe(false)
  } finally {
    f.controller.dispose()
  }
})

test("confirmed missing PTY drops queued input; only an explicit action starts fresh", async () => {
  const f = fixture()
  try {
    const first = f.next()
    f.controller.open()
    const { socketId } = await first
    f.controller.send("old input")
    f.closed(socketId, PTY_GONE, PTY_EXITED)
    f.controller.send("input while ended")
    expect(f.messages.map((m) => m.type)).toEqual([openType])
    f.controller.recover()
    f.controller.recover()
    expect(f.messages.map((m) => m.type)).toEqual([openType, "agentManager.terminal.restart"])
    const next = f.next()
    f.controller.restarted()
    const again = await next
    expect(again.cursor).toBe(0)
    f.opened(again.socketId)
    f.boundary(again.socketId, 0)
    f.controller.send("new input")
    expect(f.sent()).toEqual(["new input"])
  } finally {
    f.controller.dispose()
  }
})

test("clean socket close retries the PTY and asks before replacing a shell that has exited", async () => {
  const f = fixture()
  try {
    const first = f.next()
    f.controller.open()
    const { socketId } = await first
    f.opened(socketId)
    f.boundary(socketId, 3)
    const retry = f.next()
    f.closed(socketId, 1000)
    f.controller.send("not for the replacement")
    const again = await retry
    expect(again).toMatchObject({ terminalId: "terminal:stable", cursor: 3 })
    f.closed(again.socketId, PTY_GONE, PTY_EXITED)
    expect(f.messages.map((msg) => msg.type)).toEqual([openType, openType])
    f.controller.recover()
    expect(f.messages.at(-1)?.type).toBe("agentManager.terminal.restart")
  } finally {
    f.controller.dispose()
  }
})

test.each([TERMINAL_UNAVAILABLE, PTY_EXITED])("does not offer a replacement for %s without an owned shell tab", async (reason) => {
  const f = fixture(reason === TERMINAL_UNAVAILABLE)
  try {
    const first = f.next()
    f.controller.open()
    f.closed((await first).socketId, PTY_GONE, reason)
    f.controller.send("type")
    f.controller.recover()
    expect(f.messages.map((msg) => msg.type)).toEqual([openType])
  } finally {
    f.controller.dispose()
  }
})

test("detaches with an application close code if replay exceeds its byte budget", async () => {
  const f = fixture()
  try {
    const first = f.next()
    f.controller.open()
    f.frame((await first).socketId, "x".repeat(8 * 1024 * 1024 + 1))
    expect(f.messages.at(-1)).toMatchObject({ type: "agentManager.terminal.socket.close", code: 4009 })
    expect(f.output).toEqual([])
  } finally {
    f.controller.dispose()
  }
})
