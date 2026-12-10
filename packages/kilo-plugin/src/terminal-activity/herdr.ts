import catalog from "./herdr/catalog.json"
import { RE2JS } from "re2js"

export type ManifestAgent = keyof typeof catalog
type Gate = { contains?: string[]; regex?: string[]; line_regex?: string[]; all?: Gate[]; any?: Gate[]; not?: Gate[] }
const names = new Map<string, ManifestAgent>()
for (const id of Object.keys(catalog) as ManifestAgent[]) {
  for (const alias of [id, ...catalog[id].aliases]) names.set(alias, id)
}
export function manifestAgent(name: string) {
  return names.get(name)
}

const expressions = new Map<string, RE2JS>()
function regex(value: string) {
  const cached = expressions.get(value)
  if (cached) return cached
  // The pinned extended-mode rules spell literal spaces as \x20. Keep evaluation linear like Rust regex.
  const pattern = value
    .replace(/^\(\?imx\)(.*)$/s, (_, body: string) => "(?im)" + body.replace(/\s/g, ""))
    .replace(/\\u([\da-fA-F]{4})/g, "\\x{$1}")
    .replaceAll("\\u{", "\\x{")
  const compiled = RE2JS.compile(pattern)
  expressions.set(value, compiled)
  return compiled
}

function matches(gate: Gate, text: string, lines: string[], lower: string): boolean {
  const nested = (child: Gate) => matches(child, text, lines, lower)
  return (
    !gate.contains?.some((v) => !lower.includes(v.toLowerCase())) &&
    !gate.regex?.some((v) => !regex(v).test(text)) &&
    !gate.line_regex?.some((v) => !lines.some((line) => regex(v).test(line))) &&
    !gate.all?.some((child) => !nested(child)) &&
    (!gate.any?.length || gate.any.some(nested)) &&
    !gate.not?.some(nested)
  )
}

type Rule = Gate & { id: string; region: string; priority: number; state?: string }
export function manifestActivity(agent: ManifestAgent, lines: string[], title: string, progress: string) {
  if (
    agent === "droid" &&
    lines.some((line) => line === "Please login with your Factory account to continue.") &&
    lines.some((line) => /^>?\s*Login$/.test(line)) &&
    lines.some((line) => /^>?\s*Exit$/.test(line))
  )
    return "waiting"
  const rules: Rule[] = catalog[agent].rules
  let winner: Rule | undefined
  for (const rule of rules) {
    // Cline's catch-all matches any output. Require affirmative UI evidence in Agent Manager.
    if (rule.id === "default_cline_working") continue
    if (winner && winner.priority >= rule.priority) continue
    const region = regionLines(rule.region, lines, title, progress)
    const text = region.join("\n")
    if (matches(rule, text, region, text.toLowerCase())) winner = rule
  }
  return winner?.state === "blocked" ? "waiting" : winner?.state === "working" ? "busy" : "idle"
}

function regionLines(region: string, lines: string[], title: string, progress: string) {
  if (region === "osc_title") return [title]
  if (region === "osc_progress") return [progress]
  if (region === "whole_recent") return lines
  const count = /^bottom_non_empty_lines\((\d+)\)$/.exec(region)
  if (!count) return []
  let remaining = Number(count[1])
  const start = lines.findLastIndex((line) => !!line.trim() && --remaining === 0)
  return start < 0 ? lines : lines.slice(start)
}
