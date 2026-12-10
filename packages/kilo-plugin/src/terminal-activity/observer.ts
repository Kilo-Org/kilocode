import type { Terminal } from "@xterm/headless"
import type { KiloTerminalActivityRpc } from "@opencode/schema/kilocode/terminal-activity"
import type { Agent } from "./foreground"
import { manifestActivity } from "./herdr"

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

// Match live UI controls, not arbitrary progress words. See mxhm/herdr's per-agent screen rules.
export function screenActivity(agent: Agent, lines: string[], title = "", progress = ""): State {
  const screen = lines.join("\n").toLowerCase()
  const footer = lines.slice(-5)
  if (agent === "pi") {
    if (
      lines.some((line) => /^→\s+\S/.test(line)) &&
      footer.some((line) => /^↑↓ navigate\s+enter select\s+escape\/ctrl\+c cancel$/i.test(line))
    )
      return "waiting"
    if (lines.some((line) => /^──\s+[⠀-⣿]\s+Working\s+─+$/.test(line))) return "busy"
    if (footer.some((line) => /^(?:[⠁-⣿]\s+)?working(?:\.{3}|…)(?:\s*\(esc to interrupt\))?$/i.test(line)))
      return "busy"
    return "idle"
  }
  if (agent === "codex") {
    if (/press enter to confirm or esc to cancel|enter to submit (?:answer|all)/.test(screen)) return "waiting"
    if (/would you like to run the following command/.test(screen) && /yes, proceed/.test(screen)) return "waiting"
    if (
      footer.some((line) => /^[•◦]?\s*(?:working|waiting for background terminal) \(.+esc to interrupt\)$/i.test(line))
    )
      return "busy"
    return "idle"
  }
  if (agent === "claude") {
    if (
      /(?:do you want|would you like) to (?:proceed|make this edit)|allow this (?:command|tool)/.test(screen) &&
      /(?:^|\n)[❯>]?\s*1\. yes\b/.test(screen)
    )
      return "waiting"
    if (footer.some((line) => /^[✻✶✳✢·✽✷✸✹✺✼].+\(.*esc to interrupt.*\)$/i.test(line))) return "busy"
    // Claude's full-height layout puts the interrupt shortcut below the prompt, far from the spinner.
    if (footer.some((line) => /(?:^| · )(?:esc|ctrl\+c) to interrupt(?: · |$)/i.test(line))) return "busy"
    return "idle"
  }
  if (agent !== "opencode" && agent !== "kilo") return manifestActivity(agent, lines, title, progress)
  return openCodeActivity(screen, footer)
}

function openCodeActivity(screen: string, footer: string[]): State {
  if (/permission required|permission request/.test(screen) && /allow once/.test(screen) && /reject/.test(screen))
    return "waiting"
  if (
    footer.some(
      (line) =>
        /^(?:[│┃╹]\s*)?(?:\S\s+)?(?:[\w+-]+) (?:interrupt|stop)(?: · |$)/i.test(line) &&
        /^(?:[│┃╹]|[^\w\s]\s)| · /.test(line),
    )
  )
    return "busy"
  return "idle"
}

export function observe(terminal: Terminal, mode: "kilo" | "reports" | "foreground", now = Date.now) {
  let latest: ReturnType<typeof report>
  let title = ""
  let progress = ""
  terminal.onTitleChange((value) => {
    title = value.slice(0, 512)
  })
  terminal.parser.registerOscHandler(9, (value) => {
    if (value.startsWith("4;")) progress = value.slice(0, 64)
    return false
  })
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
      const recent = lines.slice(Math.max(0, bottom - 11), bottom + 1)
      if (["claude", "pi", "codex", "kilo", "opencode"].includes(job.agent)) return screenActivity(job.agent, recent)
      return screenActivity(job.agent, lines.slice(Math.max(0, bottom - 39), bottom + 1), title, progress)
    },
  }
}
