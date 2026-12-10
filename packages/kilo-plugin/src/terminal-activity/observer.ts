import { screenActivity } from "./screen"
import type { Terminal } from "@xterm/headless"
import type { KiloTerminalActivityRpc } from "@opencode/schema/kilocode/terminal-activity"
import type { Agent } from "./foreground"

const TTL = 15_000
type State = KiloTerminalActivityRpc.State
type Job = { pid: number; agent: Agent }

export function report(data: string, now: number) {
  const packet = /^(kilo|pi);activity;1;(idle|busy|waiting|retry|error|done);(\d{1,16})$/.exec(data)
  if (!packet) return
  const time = Number(packet[3])
  if (!Number.isSafeInteger(time) || time > now + 5_000 || time + TTL <= now) return
  return { agent: packet[1] as "kilo" | "pi", state: packet[2] as State, time, expires: Math.min(now, time) + TTL }
}

export function observe(
  terminal: Terminal | undefined,
  mode: "kilo" | "reports" | "foreground",
  now = Date.now,
  screenReady = () => true,
) {
  let latest: ReturnType<typeof report>
  // Null means the probe found no supported foreground agent; undefined means no probe is available.
  let job: Job | null | undefined = mode === "foreground" ? null : undefined
  const receive = (data: string) => {
    const next = report(data, now())
    if (mode === "kilo" && next?.agent !== "kilo") return
    if (next && (!latest || next.agent !== latest.agent || next.time >= latest.time)) latest = next
  }
  let partial = ""
  return {
    // Read semantic reports even if the screen parser has to drop output.
    // An OSC 777 activity packet is under 64 code units, including its terminator.
    writeReports(chunk: string) {
      if (!partial && !chunk.includes("\x1b") && !chunk.includes("\x9d")) return
      const text = partial + chunk
      for (const packet of text.matchAll(/(?:\x1b\]|\x9d)777;([^\x07\x1b\x9c]{1,56})(?:\x07|\x1b\\|\x9c)/g)) {
        receive(packet[1]!)
      }
      const start = Math.max(text.lastIndexOf("\x1b]"), text.lastIndexOf("\x9d"))
      partial = ""
      if (start >= 0 && text.length - start < 64) {
        const tail = text.slice(start)
        if (!/[\x07\x9c]|\x1b\\/.test(tail)) partial = tail
      }
      if (!partial && text.endsWith("\x1b")) partial = "\x1b"
    },
    foreground(next: Job | null | undefined) {
      if (next !== undefined && latest && job?.agent === latest.agent && job.pid !== next?.pid) latest = undefined
      job = next
    },
    state(): State {
      // Unsupported/unavailable foreground APIs cannot provide fallback. Explicit heartbeats still expire normally.
      if (latest && latest.expires > now() && (job === undefined || job?.agent === latest.agent)) return latest.state
      if (!job || !terminal || !screenReady()) return "idle"
      const buffer = terminal.buffer.active
      const lines = Array.from(
        { length: terminal.rows },
        (_, i) =>
          buffer
            .getLine(buffer.baseY + i)
            ?.translateToString(true)
            .trim() ?? "",
      )
      const bottom = Math.max(buffer.cursorY, lines.findLastIndex(Boolean))
      return screenActivity(job.agent, lines.slice(Math.max(0, bottom - 11), bottom + 1))
    },
  }
}
