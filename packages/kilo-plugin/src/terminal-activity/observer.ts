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

export function observe(terminal: Terminal, mode: "kilo" | "reports" | "foreground", now = Date.now) {
  let latest: ReturnType<typeof report>
  // Null means the probe found no supported foreground agent; undefined means no probe is available.
  let job: Job | null | undefined = mode === "foreground" ? null : undefined
  terminal.parser.registerOscHandler(777, (data) => {
    const next = report(data, now())
    if (mode === "kilo" && next?.agent !== "kilo") return true
    if (next && (!latest || next.agent !== latest.agent || next.time >= latest.time)) latest = next
    return true
  })
  return {
    foreground(next: Job | null | undefined) {
      if (next !== undefined && latest && job?.agent === latest.agent && job.pid !== next?.pid) latest = undefined
      job = next
    },
    state(): State {
      // Unsupported/unavailable foreground APIs cannot provide fallback. Explicit heartbeats still expire normally.
      if (latest && latest.expires > now() && (job === undefined || job?.agent === latest.agent)) return latest.state
      if (!job) return "idle"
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
