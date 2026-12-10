/**
 * Relays the Agent Manager terminals' PTY sockets through the extension host.
 *
 * The webview cannot open the server's PTY WebSocket itself: the server rejects
 * a browser `Origin` on the connect route, while a Node client sends none. The
 * host opens one socket per webview socket id and forwards frames over the
 * panel message channel: strings stay strings, binary frames travel as
 * `Uint8Array` so the bytes survive postMessage unchanged.
 *
 * Each open mints its own single-use connect ticket, so a re-open is simply a
 * new socket id. Terminal bytes are never logged.
 */

import WebSocket from "ws"
import type { RawData } from "ws"
import type { AgentManagerConnection } from "./connection"
import { getErrorMessage } from "./errors"
import { PTY_EXITED, PTY_GONE, TERMINAL_UNAVAILABLE } from "./pty-close"
import { ptyMissing } from "./pty-cleanup"
import { ptySocketUrl } from "./terminal-manager"
import { terminalActivity } from "./terminal-activity"
import type { AgentManagerInMessage, AgentManagerOutMessage } from "./types"

/** The server PTY a webview terminal currently streams. */
export interface PtyTarget {
  ptyID: string
  directory: string
  /** Replay the retained output when the PTY has already exited, instead of refusing the socket. */
  replayExited?: boolean
}

export interface PtyRelayDeps {
  connection: AgentManagerConnection
  /** The PTY behind a webview tab terminal, or undefined when it is gone. */
  terminal(terminalId: string): PtyTarget | undefined
  post(message: AgentManagerOutMessage): void
  log(...args: unknown[]): void
}

interface Entry {
  terminalId: string
  socket: WebSocket
}

const CLOSED = 1000
const UNAVAILABLE = 4500
/** The PTY behind the terminal is gone. */
const EXPIRED = Symbol("expired")

function reason(value: Buffer | undefined): string {
  return value ? value.toString("utf8") : ""
}

/** A socket frame as one buffer: ws may deliver fragments as an array. */
function bytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data)
  if (data instanceof ArrayBuffer) return Buffer.from(data)
  return data
}

/** Only the codes a client may send are forwarded; anything else uses the default close. */
function closeCode(code: number | undefined): number | undefined {
  if (code === undefined || code === 1000) return code
  if (code >= 3000 && code <= 4999) return code
  return undefined
}

interface Pending {
  terminalId: string
  token: symbol
}

export class PtyRelay {
  private readonly sockets = new Map<string, Entry>()
  /** Open requests awaiting a ticket; a close, terminal close, reset or dispose removes the token. */
  private readonly tokens = new Map<string, Pending>()
  private disposed = false
  private readonly activity: ReturnType<typeof terminalActivity>

  constructor(private readonly deps: PtyRelayDeps) {
    this.activity = terminalActivity({
      connection: deps.connection,
      ptyFor: deps.terminal,
      post: (states) => deps.post({ type: "agentManager.terminal.activity", states }),
      log: deps.log,
    })
  }

  /** True for the PTY messages this relay owns. */
  handle(m: AgentManagerInMessage | { type: "agentManager.terminal.activity.request"; ids: unknown }): boolean {
    if (m.type === "agentManager.terminal.activity.request") {
      if (Array.isArray(m.ids)) void this.activity(m.ids.slice(0, 100).filter((id): id is string => typeof id === "string"))
      return true
    }
    if (m.type === "agentManager.terminal.socket.open") {
      void this.open(m.socketId, m.terminalId, m.cursor)
      return true
    }
    if (m.type === "agentManager.terminal.socket.send") {
      this.send(m.socketId, m.data)
      return true
    }
    if (m.type === "agentManager.terminal.socket.close") {
      this.close(m.socketId, m.code, m.reason)
      return true
    }
    return false
  }

  /** Close every socket of one webview terminal, for example when it closes. */
  closeTerminal(terminalId: string): void {
    for (const [socketId, entry] of this.sockets) {
      if (entry.terminalId === terminalId) this.close(socketId)
    }
    for (const [socketId, pending] of this.tokens) {
      if (pending.terminalId === terminalId) this.tokens.delete(socketId)
    }
  }

  /**
   * Drop every socket while staying usable.
   *
   * A webview reload or a closed panel leaves sockets that the next webview instance cannot address, so their frames
   * would be posted to a webview that never opened them. The terminals themselves stay alive: the next instance opens
   * its own sockets.
   */
  reset(): void {
    const pending = [...this.tokens.keys()]
    this.tokens.clear()
    const entries = [...this.sockets.entries()]
    this.sockets.clear()
    for (const [, entry] of entries) entry.socket.close()
    if (this.disposed) return
    // A project state push can mount a new socket before requestState is handled.
    // Notify any still-listening client so it reattaches instead of stalling.
    for (const id of [...pending, ...entries.map(([id]) => id)]) this.closed(id, CLOSED, "detached")
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  private async open(socketId: string, terminalId: string, cursor?: number): Promise<void> {
    if (this.disposed) return
    // A duplicate id replaces the previous socket instead of leaking it.
    this.close(socketId)
    const target = this.deps.terminal(terminalId)
    if (!target) return this.closed(socketId, PTY_GONE, TERMINAL_UNAVAILABLE)
    const token = Symbol(socketId)
    this.tokens.set(socketId, { terminalId, token })
    const url = await ptySocketUrl(this.deps.connection, target.directory, target.ptyID, target.replayExited, cursor).catch(
      (error: unknown) => {
        this.deps.log(`PTY socket ${socketId} could not get a ticket: ${getErrorMessage(error)}`)
        return ptyMissing(error, target.ptyID) ? EXPIRED : undefined
      },
    )
    if (this.tokens.get(socketId)?.token !== token) {
      // A close arrived while the ticket was being minted, so answer it with a normal close.
      if (!this.disposed) this.closed(socketId, CLOSED, "closed")
      return
    }
    this.tokens.delete(socketId)
    if (url === EXPIRED) return this.closed(socketId, PTY_GONE, PTY_EXITED)
    if (typeof url !== "string") return this.closed(socketId, UNAVAILABLE, "Terminal socket could not start")
    this.connect(socketId, terminalId, url)
  }

  private connect(socketId: string, terminalId: string, url: string): void {
    const socket = new WebSocket(url)
    const entry: Entry = { terminalId, socket }
    this.sockets.set(socketId, entry)
    socket.on("open", () => {
      if (this.sockets.get(socketId) === entry) this.deps.post({ type: "agentManager.terminal.socket.opened", socketId })
    })
    socket.on("message", (data, binary) => {
      if (this.sockets.get(socketId) !== entry) return
      const body = bytes(data)
      this.deps.post({
        type: "agentManager.terminal.socket.message",
        socketId,
        data: binary ? new Uint8Array(body) : body.toString(),
      })
    })
    socket.on("error", (error) => {
      this.deps.log(`PTY socket ${socketId} failed: ${getErrorMessage(error)}`)
    })
    socket.on("close", (code, value) => {
      if (this.sockets.get(socketId) !== entry) return
      this.sockets.delete(socketId)
      this.deps.post({
        type: "agentManager.terminal.socket.closed",
        socketId,
        code,
        // Distinguish a gone PTY from a missing tab mapping without exposing the server's wording.
        reason: code === PTY_GONE ? PTY_EXITED : reason(value),
      })
    })
  }

  private send(socketId: string, data: string | Uint8Array): void {
    const entry = this.sockets.get(socketId)
    if (!entry || entry.socket.readyState !== WebSocket.OPEN) return
    entry.socket.send(data)
  }

  private close(socketId: string, code?: number, text?: string): void {
    this.tokens.delete(socketId)
    const entry = this.sockets.get(socketId)
    if (!entry) return
    // The socket stays mapped until its close event, which reports the final
    // code to the webview and drops the entry.
    entry.socket.close(closeCode(code), text)
  }

  private closed(socketId: string, code: number, text: string): void {
    this.deps.post({ type: "agentManager.terminal.socket.closed", socketId, code, reason: text })
  }
}
