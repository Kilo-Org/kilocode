import type { Agent } from "./foreground"

type Screen = { lines: string[]; screen: string; footer: string[] }
type Detector = (view: Screen) => "idle" | "busy" | "waiting"

const detectors: Record<Agent, Detector> = { pi, claude, codex, kilo: openCode, opencode: openCode, droid }

export function screenActivity(agent: Agent, lines: string[]) {
  return detectors[agent]({ lines, screen: lines.join("\n").toLowerCase(), footer: lines.slice(-5) })
}

function pi({ lines, footer }: Screen) {
  if (
    lines.some((line) => /^→\s+\S/.test(line)) &&
    footer.some((line) => /^↑↓ navigate\s+enter select\s+escape\/ctrl\+c cancel$/i.test(line))
  )
    return "waiting"
  if (lines.some((line) => /^──\s+[⠀-⣿]\s+Working\s+─+$/.test(line))) return "busy"
  if (footer.some((line) => /^(?:[⠁-⣿]\s+)?working(?:\.{3}|…)(?:\s*\(esc to interrupt\))?$/i.test(line))) return "busy"
  return "idle"
}

function codex({ lines, screen, footer }: Screen) {
  if (/press enter to confirm or esc to cancel|enter to submit (?:answer|all)/.test(screen)) return "waiting"
  if (/would you like to run the following command/.test(screen) && /yes, proceed/.test(screen)) return "waiting"
  const working = /^[•◦]?\s*(?:working|waiting for background terminal) \(.+esc to interrupt\)$/i
  // The padded composer can push the status above the footer. Only its last preceding nonblank row is live.
  const status = lines.findLastIndex((line) => working.test(line))
  if (status < 0) return "idle"
  const prompt = lines.findLastIndex((line) => /^›(?:\s|$)/.test(line))
  const footerStart = lines.length - footer.length
  if (prompt <= status) return status >= footerStart ? "busy" : "idle"
  return prompt >= footerStart && lines.slice(status + 1, prompt).every((line) => !line) ? "busy" : "idle"
}

function claude({ screen, footer }: Screen) {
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

// Factory 1.31 adds a custom-deployment option between Login and Exit.
function droid({ lines }: Screen) {
  return /Please login with your Factory account to continue\.\n+>?\s*Login\n(?:>?\s*Sign in to a Factory Custom Deployment\n)?>?\s*Exit\s*$/.test(
    lines.join("\n"),
  )
    ? "waiting"
    : "idle"
}

function openCode({ screen, footer }: Screen) {
  if (/permission required|permission request/.test(screen) && /allow once/.test(screen) && /reject/.test(screen))
    return "waiting"
  // OpenCode's block animation shares a row with the interrupt key and right-aligned shortcuts.
  if (footer.some((line) => /^[■⬝]{8}\s+[\w+-]+ interrupt(?:\s{2,}|$)/i.test(line))) return "busy"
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
