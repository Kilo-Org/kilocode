import type { Terminal } from "ghostty-web"
import { PTY_GONE, shellEnded, type CloseEvent } from "../../../src/agent-manager/pty-close"
import type { VSCodeContext } from "../v2/bridge"
import { createInputBuffer, createReplayGate, type createWriteBatcher } from "./replay"
import { TerminalSocket } from "./socket"
import type { ScriptTerminalStatus } from "./state"

export type Recovery = "ended" | "retry"

const retries = [150, 500, 1_500]
const text = new TextDecoder()

function replayCursor(frame: Uint8Array): number | undefined {
  if (frame[0] !== 0x00) return
  try {
    const meta = JSON.parse(text.decode(frame.subarray(1)))
    if (Number.isSafeInteger(meta?.cursor) && meta.cursor >= 0) return meta.cursor
  } catch {
    // A malformed frame is not an input-ready boundary.
  }
}

export function createTerminalConnection(opts: {
  term: Pick<Terminal, "cols" | "rows" | "reset" | "focus">
  props: { terminalId: string; restartable?: boolean; restored?: boolean; status?: () => ScriptTerminalStatus | undefined }
  vscode: Pick<VSCodeContext, "onMessage" | "postMessage">
  t: (key: string) => string
  batcher: ReturnType<typeof createWriteBatcher>
  clearActivity: () => void
  setRecovery: (state: Recovery | undefined) => void
  isClosed: () => boolean
  isWriting: () => boolean
  shouldFlushEcho: (size: number) => boolean
  consumeUser: () => boolean
}) {
  const { term, props, vscode, t, batcher } = opts
  let ws: TerminalSocket | undefined
  let cursor = 0
  let ready = false
  let historical = props.restored === true
  let socketEnded = false
  let restarting = false
  let recovery: Recovery | undefined
  let attempt = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let failureWritten = false
  const input = createInputBuffer()
  const update = (state: Recovery | undefined) => {
    recovery = state
    opts.setRecovery(state)
  }

  const writeLine = (line: string) => batcher.write(`\r\n${line}\r\n`)
  const noteFailure = () => {
    const status = props.status?.()
    if (!socketEnded || failureWritten || status?.kind !== "setup") return
    if (status.state === "failed") {
      failureWritten = true
      writeLine(`\x1b[31m[${t("agentManager.terminal.setupFailed")}]\x1b[0m`)
    }
    if (status.state === "exited" && status.exitCode !== 0) {
      failureWritten = true
      writeLine(`\x1b[31m[${t("agentManager.terminal.setupFailedCode")} ${status.exitCode ?? "?"}]\x1b[0m`)
    }
  }

  const replay = createReplayGate({
    write: batcher.write,
    flush: () => {
      if (ws?.readyState !== TerminalSocket.OPEN) return
      ready = true
      historical = true
      attempt = 0
      clearTimeout(deadline)
      const data = input.take()
      // Take (never retain) the bytes once. If a send's delivery is ambiguous,
      // replaying them could run a command twice.
      if (data) ws.send(data)
    },
  })

  const isHistoricalReplay = () => historical && replay.draining()
  const send = (data: string) => {
    const wasUser = opts.consumeUser()
    const reply = opts.isWriting() || (replay.draining() && !wasUser)
    if (recovery === "ended" || restarting || (reply && isHistoricalReplay())) return
    if (ready && ws?.readyState === TerminalSocket.OPEN) {
      ws.send(data)
      return
    }
    if (props.restartable) input.add(data, reply)
  }

  const disconnected = (event: CloseEvent) => {
    const { code } = event
    ws = undefined
    clearTimeout(deadline)
    // Parse any live output whose cursor was counted before reconnecting.
    replay.cancel()
    ready = false
    batcher.flush()
    socketEnded = true
    opts.clearActivity()
    if (code === PTY_GONE) {
      input.clear()
      if (props.restartable && shellEnded(event)) return update("ended")
    }
    if (code !== PTY_GONE && (props.restartable || (attempt === 0 && cursor === 0 && code !== 1000))) {
      const delay = retries[attempt++]
      if (delay === undefined) return update("retry")
      retry = setTimeout(open, delay)
      return
    }
    writeLine(`\x1b[90m[${t("agentManager.terminal.ended")}]\x1b[0m`)
    noteFailure()
  }

  const open = () => {
    if (opts.isClosed() || ws || restarting || recovery === "ended") return
    update(undefined)
    ready = false
    socketEnded = false
    replay.attach()
    const next = new TerminalSocket(vscode, props.terminalId, cursor)
    ws = next
    const abandon = () => {
      next.detach(4009, "terminal replay unavailable")
      disconnected({ code: 4009, reason: "terminal replay unavailable" })
    }
    deadline = setTimeout(abandon, 10_000)
    next.onmessage = ({ data }) => {
      if (ws !== next) return
      const chunk = typeof data === "string" ? data : new Uint8Array(data)
      if (typeof chunk !== "string" && chunk[0] === 0x00) {
        const end = replayCursor(chunk)
        if (end === undefined || ready) return
        cursor = end
        replay.frame(chunk)
        batcher.flush()
        return
      }
      if (!replay.output(chunk)) return abandon()
      if (!ready) return
      cursor += typeof chunk === "string" ? chunk.length : text.decode(chunk).length
      if (opts.shouldFlushEcho(chunk.length)) batcher.flush()
    }
    next.onclose = (event) => {
      if (ws === next && !opts.isClosed()) disconnected(event)
    }
  }

  const recover = () => {
    if (restarting) return
    if (recovery === "ended") {
      input.clear()
      restarting = true
      vscode.postMessage({
        type: "agentManager.terminal.restart",
        terminalId: props.terminalId,
        cols: term.cols,
        rows: term.rows,
      })
    }
    if (recovery === "retry") {
      attempt = 0
      term.focus()
      open()
    }
  }

  const restarted = () => {
    ws?.detach()
    ws = undefined
    clearTimeout(retry)
    clearTimeout(deadline)
    batcher.cancel()
    input.clear()
    term.reset()
    cursor = 0
    attempt = 0
    restarting = false
    historical = false
    update(undefined)
    open()
    term.focus()
  }

  return {
    open,
    recover,
    restarted,
    send,
    noteFailure,
    isHistoricalReplay,
    clearRestart: () => {
      restarting = false
    },
    connected: () => ws !== undefined,
    ended: () => socketEnded,
    dispose: () => {
      replay.cancel()
      input.clear()
      clearTimeout(retry)
      clearTimeout(deadline)
      ws?.detach()
    },
  }
}
