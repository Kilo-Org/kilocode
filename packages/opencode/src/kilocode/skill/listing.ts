import { Skill } from "@/skill"

// The skill listing goes into every request's system prompt. With a large skill catalog (hundreds or
// thousands of SKILL.md files) the verbose listing alone can take a third of a 1M-token context window,
// which leaves compaction nothing to reclaim: compaction only shrinks history, never this fixed overhead.
// So the listing is held to a character budget. Every described skill stays listed by name, because the skill
// tool loads skills by name; only descriptions and locations are given up, in that order. The names-only
// listing is the floor: if the names alone exceed the budget, they are still all listed.
export const DEFAULT_BUDGET = 100_000

// Below this, a cut description says too little to choose by, so names alone are listed instead.
const MIN_DESCRIPTION = 40

type Entry = { name: string; description: string }

export function format(list: Skill.Info[], budget = DEFAULT_BUDGET): string {
  const full = Skill.fmt(list, { verbose: true })
  if (full.length <= budget) return full

  const entries = list
    .filter((skill) => skill.description !== undefined)
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((skill) => ({ name: skill.name, description: collapse(skill.description ?? "") }))

  const compact = render(entries, Infinity)
  if (compact.length <= budget) return compact

  const first = entries.map((entry) => ({ name: entry.name, description: sentence(entry.description) }))
  const longest = first.reduce((max, entry) => Math.max(max, entry.description.length), 0)
  if (render(first, longest).length <= budget) return render(first, longest)

  // Largest per-description cap that fits. Rendered length never shrinks as the cap grows, so bisect.
  let low = 0
  let high = longest
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (render(first, mid).length <= budget) low = mid
    else high = mid - 1
  }
  if (low >= MIN_DESCRIPTION) return render(first, low)
  // Not checked against the budget: dropping names would make those skills unreachable.
  return render(first, 0)
}

function render(entries: Entry[], cap: number) {
  const names = cap === 0
  return [
    names
      ? "Only skill names are listed here to keep the system prompt small. Pick a skill by its name and load it with the skill tool to read its instructions."
      : cap === Infinity
        ? "Skill locations are omitted to keep the system prompt small. Load a skill by name with the skill tool."
        : "Skill descriptions are shortened to keep the system prompt small. Load a skill by name with the skill tool to read its full instructions.",
    "<available_skills>",
    ...entries.map((entry) => (names ? `- ${entry.name}` : `- ${entry.name}: ${shorten(entry.description, cap)}`)),
    "</available_skills>",
  ].join("\n")
}

// Whitespace runs (including newlines from multi-line YAML) become single spaces, one line per skill.
function collapse(text: string) {
  return text.replace(/\s+/g, " ").trim()
}

// Common abbreviations whose period does not end a sentence, compared lowercase without the period.
const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "cf", "approx", "dr", "mr", "mrs", "ms", "jr", "sr", "inc"])

// Text up to and including the first sentence end. A sentence end is ".", "!" or "?" followed either by
// whitespace and then an uppercase letter, digit, quote or opening bracket, or by the end of the text.
// A period right after a common abbreviation ("e.g.", "Dr.") is not a sentence end.
function sentence(text: string) {
  for (const match of text.matchAll(/[.!?](?=\s+[\p{Lu}\p{N}"'(\[`]|$)/gu)) {
    // The word just before the punctuation, without leading brackets or quotes: "(e.g." gives "e.g".
    const word = /\S*$/.exec(text.slice(0, match.index))?.[0].replace(/^[^\p{L}]+/u, "").toLowerCase()
    if (match[0] === "." && word && ABBREVIATIONS.has(word)) continue
    return text.slice(0, match.index + 1)
  }
  return text
}

// Cut to at most `cap` characters at a word boundary, marking the cut with an ellipsis.
function shorten(text: string, cap: number) {
  if (text.length <= cap) return text
  const cut = text.slice(0, cap - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`
}
