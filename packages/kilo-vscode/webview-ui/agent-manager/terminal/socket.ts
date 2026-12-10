/**
 * WebSocket-like terminal transport over the Agent Manager message channel.
 *
 * The extension host owns the real PTY socket and relays its frames, so the
 * webview never opens a network connection and needs no ticket URL. This
 * adapter mirrors the small `WebSocket` surface `TerminalTab` uses:
 * `readyState`, `send`, `close` and the `on*` handlers. Binary frames are always delivered as array buffers.
 */

import type { InMessage, VSCodeContext } from "../v2/bridge"

/** The Agent Manager channel of `useBridge`, narrowed to what the socket needs. */
export type TerminalSocketChannel = Pick<VSCodeContext, "postMessage" | "onMessage">

export interface TerminalSocketMessageEvent {
  data: string | ArrayBuffer
}

export interface TerminalSocketCloseEvent {
  code: number
  reason: string
}

export class TerminalSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = TerminalSocket.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((event: TerminalSocketMessageEvent) => void) | null = null
  onclose: ((event: TerminalSocketCloseEvent) => void) | null = null
  onerror: (() => void) | null = null

  private readonly socketId = `socket:${crypto.randomUUID()}`
  private unsubscribe: (() => void) | undefined
  private requested = false

  constructor(
    private readonly channel: TerminalSocketChannel,
    terminalId: string,
  ) {
    this.unsubscribe = channel.onMessage((message) => this.receive(message))
    channel.postMessage({ type: "agentManager.terminal.socket.open", socketId: this.socketId, terminalId })
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== TerminalSocket.OPEN) return
    this.channel.postMessage({ type: "agentManager.terminal.socket.send", socketId: this.socketId, data })
  }

  close(code?: number, reason?: string): void {
    if (this.readyState === TerminalSocket.CLOSED || this.readyState === TerminalSocket.CLOSING) return
    this.readyState = TerminalSocket.CLOSING
    this.requested = true
    this.channel.postMessage({ type: "agentManager.terminal.socket.close", socketId: this.socketId, code, reason })
  }

  private receive(message: InMessage) {
    if (message.type === "agentManager.terminal.socket.opened") {
      if (message.socketId !== this.socketId) return
      this.readyState = TerminalSocket.OPEN
      this.onopen?.()
      return
    }
    if (message.type === "agentManager.terminal.socket.message") {
      if (message.socketId !== this.socketId) return
      this.onmessage?.({ data: raw(message.data) })
      return
    }
    if (message.type === "agentManager.terminal.socket.closed") {
      if (message.socketId !== this.socketId) return
      this.finish(message.code, message.reason)
    }
  }

  private finish(code: number, reason: string) {
    if (this.readyState === TerminalSocket.CLOSED) return
    this.readyState = TerminalSocket.CLOSED
    this.unsubscribe?.()
    this.unsubscribe = undefined
    // An abnormal close is a failed connection, matching the browser's
    // error-then-close order. A close this client asked for, and a relay close
    // that ends a stream on purpose such as PTY_GONE, are not connection errors.
    if (!this.requested && abnormal(code)) this.onerror?.()
    this.onclose?.({ code, reason })
  }
}

/** Close codes that mean the stream ended on purpose rather than because the connection failed. */
const PTY_GONE = 4404

/** A missing relay target or a connection failure is not proof that the shell exited. */
export function shellEnded(event: TerminalSocketCloseEvent, opened: boolean) {
  if (event.code === 1000) return opened && !event.reason
  return event.code === PTY_GONE && (event.reason === "session not found" || event.reason === "session exited")
}

function abnormal(code: number) {
  return code !== 1000 && code !== 1005 && code !== PTY_GONE
}

/** Binary frames stay raw bytes so the caller can feed them to the parser. */
function raw(data: string | Uint8Array): string | ArrayBuffer {
  if (typeof data === "string") return data
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}
