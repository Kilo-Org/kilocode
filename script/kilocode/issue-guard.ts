// Closes low-effort, empty, and incomplete community issues automatically so
// maintainers do not spend triage time cleaning up spam or zero-detail reports.
//
//   check      Runs on issue events (issue-guard.yml) or manual dispatch.
//   offenders  Lists authors ranked by `inappropriate` issue count.
//
// Flow and rules: docs/community-triage.md

export const guard = {
  inappropriate: "inappropriate",
  clarify: "needs clarification",
}

export const labels = [
  {
    name: guard.inappropriate,
    color: "b60205",
    description: "Auto-closed: empty, gibberish, or dummy template filler",
  },
  {
    name: guard.clarify,
    color: "faf74f",
    description: "Auto-closed: missing required template details; edit to reopen",
  },
]

const marker = {
  inappropriate: "<!-- kilo-issue-guard:inappropriate -->",
  clarify: "<!-- kilo-issue-guard:clarify -->",
  reopened: "<!-- kilo-issue-guard:reopened -->",
}

const keep = "keep-open"
const triage = ["needs-triage", "community", "first-time-contributor", "bug", "discussion", "question"]

const headings: Record<string, string> = {
  component: "component",
  description: "description",
  plugins: "plugins",
  "kilo version": "version",
  "opencode version": "version",
  "steps to reproduce": "steps",
  "screenshot and/or share link": "screenshot",
  screenshot: "screenshot",
  "operating system": "os",
  terminal: "terminal",
  "feature hasn't been suggested before.": "verified",
  "describe the enhancement you want to request": "feature",
  question: "question",
}

const names: Record<string, string> = {
  version: "Kilo version",
  steps: "Steps to reproduce",
  os: "Operating System",
}

const own = (map: Record<string, string>, key: string) => (Object.hasOwn(map, key) ? map[key] : undefined)

const blank = /^(?:_no response_|n\/?a|none|nil|null|nothing|idk|unknown|not applicable|no plugins?|-|--|\?+)$/i
const filler =
  /^(?:no|yes|ok|okay|test|testing|asdf|qwer|qwerty|qewe|zxcv|foo|bar|baz|abc|abcd|xxx|listo|hi|hello|hey|help|bug|error|fix)$/i

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
const image = /!\[[^\]]*\]\([^)]+\)|<img\b[^>]*\bsrc\s*=/i
const code = /```[\s\S]{10,}?```/
const link = /https?:\/\/(?:github\.com|gist\.github\.com|kilo\.ai|opncd\.ai|opencode\.ai|discord\.com)\/\S+/i
const url = /https?:\/\/\S+/i

export type Verdict =
  | { kind: "ok" }
  | { kind: "inappropriate"; reason: string }
  | { kind: "clarify"; reason: string; missing: string[] }

export type Input = {
  title: string
  body: string
  labels?: string[]
}

export type FieldState = "valid" | "blank" | "junk"

export function sections(body: string) {
  const out = new Map<string, string[]>()
  let current: string | undefined
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    const hit = line.match(/^###\s+(.+?)\s*$/)
    const key = hit ? own(headings, hit[1].trim().toLowerCase()) : undefined
    if (key) {
      current = key
      if (!out.has(key)) out.set(key, [])
      continue
    }
    if (current) out.get(current)?.push(line)
  }
  return new Map([...out.entries()].map(([key, lines]) => [key, lines.join("\n").trim()]))
}

export function evidence(text: string) {
  return image.test(text) || code.test(text) || link.test(text)
}

function stripList(text: string) {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:\d+[.)]|[-*+])\s*$/, ""))
    .join("\n")
    .trim()
}

export function stats(text: string) {
  const cleaned = stripList(text)
    .replace(image, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*-\s*\[[ xX]\]\s*/gm, " ")
    .replace(/^\s*#{1,6}\s+/gm, " ")
    .replace(/\s+/g, " ")
    .trim()

  const han = cleaned.match(cjk) ?? []
  const latin = cleaned.replace(cjk, " ")
  const tokens = latin.match(/[\p{L}\p{N}]+(?:[._/-][\p{L}\p{N}]+)*/gu) ?? []
  const words = new Set(tokens.map((t) => t.toLowerCase()).filter((t) => t.length >= 2 || /\d\.\d/.test(t)))
  const nonHan = cleaned.replace(cjk, "").replace(/\s+/g, " ").trim().length
  return {
    chars: nonHan + han.length * 3,
    unique: words.size + Math.ceil(han.length / 2),
  }
}

function repeated(text: string) {
  const compact = text.replace(/\s+/g, "")
  return compact.length > 0 && /^(.)\1+$/u.test(compact)
}

export function field(
  raw: string,
  kind: "version" | "os" | "steps" | "screenshot" | "terminal" | "plugins",
): FieldState {
  const clean = stripList(raw)
  if (!clean || blank.test(clean)) return "blank"
  if (filler.test(clean)) return "junk"
  const alnum = clean.replace(/[^\p{L}\p{N}]/gu, "")
  if (alnum.length <= 1 || repeated(clean) || repeated(alnum)) return "junk"

  if (kind === "version") {
    const ok =
      /\d+\.\d+/.test(clean) ||
      (!/^\d+$/.test(alnum) && /\b[0-9a-f]{7,40}\b/i.test(clean)) ||
      /\b(?:v1|v2|main|dev|beta|alpha|nightly|canary|latest|local|source|preview|rc)\b/i.test(clean) ||
      (alnum.length >= 3 && /\p{L}/u.test(clean) && /\d/.test(clean))
    return ok ? "valid" : "junk"
  }

  if (/^\d+$/.test(alnum)) return "junk"

  if (kind === "os") return clean.length >= 3 && /\p{L}/u.test(clean) ? "valid" : "junk"

  if (kind === "steps") {
    if (evidence(raw)) return "valid"
    const s = stats(raw)
    return s.chars >= 15 && s.unique >= 3 ? "valid" : "junk"
  }

  if (kind === "screenshot") {
    if (evidence(raw) || url.test(raw)) return "valid"
    const s = stats(raw)
    return s.chars >= 15 && s.unique >= 3 ? "valid" : "junk"
  }

  return clean.length >= 2 && /\p{L}/u.test(clean) ? "valid" : "junk"
}

function proseJunk(raw: string) {
  const clean = stripList(raw)
  if (!clean || blank.test(clean) || filler.test(clean)) return true
  const alnum = clean.replace(/[^\p{L}\p{N}]/gu, "")
  return alnum.length <= 1 || repeated(clean) || repeated(alnum) || /^\d+$/.test(alnum)
}

function assessBug(map: Map<string, string>): Verdict {
  const checks: ["version" | "steps" | "os" | "screenshot" | "terminal" | "plugins", FieldState][] = [
    ["version", field(map.get("version") ?? "", "version")],
    ["steps", field(map.get("steps") ?? "", "steps")],
    ["os", field(map.get("os") ?? "", "os")],
    ["screenshot", field(map.get("screenshot") ?? "", "screenshot")],
    ["terminal", field(map.get("terminal") ?? "", "terminal")],
    ["plugins", field(map.get("plugins") ?? "", "plugins")],
  ]
  const valid = checks.filter(([, state]) => state === "valid")
  const junk = checks.filter(([, state]) => state === "junk")
  const desc = map.get("description") ?? ""
  const ev = evidence(desc)
  const s = stats(desc)

  if (!ev && (s.chars < 15 || s.unique < 3 || proseJunk(desc))) {
    return { kind: "inappropriate", reason: "Description has no meaningful details" }
  }

  if (valid.length === 0) {
    if (ev || (s.chars >= 120 && s.unique >= 18)) return { kind: "ok" }
    if (junk.length >= 2) {
      return { kind: "inappropriate", reason: "Template fields contain placeholder or filler values" }
    }
    if (s.chars < 30 || s.unique < 5) {
      return { kind: "inappropriate", reason: "No template details filled and description is too brief" }
    }
    const missing = ["version", "steps", "os"]
      .filter((key) => checks.find(([k]) => k === key)?.[1] !== "valid")
      .map((key) => names[key])
    return { kind: "clarify", reason: "Missing required bug report details", missing }
  }

  if (ev || (s.chars >= 25 && s.unique >= 4)) return { kind: "ok" }
  return { kind: "clarify", reason: "Description needs more detail", missing: ["Description"] }
}

function assessFeature(title: string, map: Map<string, string>): Verdict {
  const desc = map.get("feature") ?? ""
  const ev = evidence(desc)
  const s = stats(desc)
  const subject = title.replace(/^\[feature\]\s*:?\s*/i, "").trim()

  if (!ev && (s.chars < 25 || s.unique < 5 || proseJunk(desc))) {
    return { kind: "inappropriate", reason: "Feature request has no meaningful description" }
  }
  if (subject.length < 3) {
    return { kind: "clarify", reason: "Feature request title is missing", missing: ["Title"] }
  }
  if (!ev && s.chars < 50) {
    return { kind: "clarify", reason: "Feature request needs more detail", missing: ["Description"] }
  }
  return { kind: "ok" }
}

function assessQuestion(map: Map<string, string>): Verdict {
  const text = map.get("question") ?? ""
  const ev = evidence(text)
  const s = stats(text)
  if (!ev && (s.chars < 25 || s.unique < 5 || proseJunk(text))) {
    return { kind: "inappropriate", reason: "Question has no meaningful details" }
  }
  return { kind: "ok" }
}

function assessFreeform(body: string): Verdict {
  const trimmed = body.trim()
  if (!trimmed) return { kind: "inappropriate", reason: "Issue body is empty" }
  const ev = evidence(trimmed)
  const s = stats(trimmed)
  if (!ev && (s.chars < 30 || s.unique < 5 || proseJunk(trimmed))) {
    return { kind: "inappropriate", reason: "Issue skips the template and has no meaningful details" }
  }
  if (!ev && (s.chars < 80 || s.unique < 12)) {
    return {
      kind: "clarify",
      reason: "Issue skipped the template and needs more detail",
      missing: ["Description", "Kilo version", "Steps to reproduce", "Operating System"],
    }
  }
  return { kind: "ok" }
}

export function assess(input: Input): Verdict {
  if (input.labels?.includes(keep)) return { kind: "ok" }
  const map = sections(input.body ?? "")
  const bugKeys = ["version", "steps", "os", "plugins", "terminal", "screenshot"]
  const isBug =
    map.has("description") && (bugKeys.some((key) => map.has(key)) || (input.labels?.includes("bug") ?? false))
  if (isBug) return assessBug(map)
  if (map.has("feature")) return assessFeature(input.title, map)
  if (map.has("question")) return assessQuestion(map)
  return assessFreeform(input.body ?? "")
}

export function strip(current: string[], target: string) {
  return current.filter(
    (name) =>
      name !== target &&
      (triage.includes(name) || name.startsWith("area:") || name === guard.inappropriate || name === guard.clarify),
  )
}

export function comment(verdict: Exclude<Verdict, { kind: "ok" }>) {
  if (verdict.kind === "inappropriate") {
    return [
      marker.inappropriate,
      "This issue was closed automatically because it does not include enough details from the issue template to be actionable.",
      "",
      "If this is a genuine bug report or feature request, please open a new issue using the appropriate template and fill in the required fields (description, Kilo version, steps to reproduce, and operating system).",
    ].join("\n")
  }
  const missing = verdict.missing.length > 0 ? `: **${verdict.missing.join(", ")}**` : ""
  return [
    marker.clarify,
    `This issue was closed automatically because it is missing required details${missing}.`,
    "",
    "Please edit this issue to add the missing information (or include a screenshot, error logs, or reproduction steps). Once updated, it will be reopened automatically for triage.",
  ].join("\n")
}

export function reopenComment() {
  return [marker.reopened, "Thanks for adding the missing details — reopening this issue for triage."].join("\n")
}

// ---- GitHub I/O ----

const token = () => process.env.GH_TOKEN
const repo = () => process.env.REPO ?? "Kilo-Org/kilocode"
const bots = (login: string) => login.endsWith("[bot]")
const trusted = new Set(["OWNER", "MEMBER", "COLLABORATOR"])

const memo: { list?: Promise<Set<string>> } = {}
function listed() {
  return (memo.list ??= Bun.file(new URL("../../.github/community-maintainers.json", import.meta.url))
    .json()
    .then((data: { logins: string[] }) => new Set(data.logins.map((item) => item.toLowerCase()))))
}

async function api(path: string, init?: RequestInit & { ok?: number[] }) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
  })
  if (res.ok || init?.ok?.includes(res.status)) return res
  throw new Error(`${init?.method ?? "GET"} ${path} failed: ${res.status} ${await res.text()}`)
}

async function ensure(name: string) {
  const item = labels.find((entry) => entry.name === name)
  if (!item) return
  const res = await api(`/repos/${repo()}/labels/${encodeURIComponent(item.name)}`, { ok: [404] })
  if (res.status === 404) {
    await api(`/repos/${repo()}/labels`, { method: "POST", body: JSON.stringify(item), ok: [422] })
    return
  }
  if (item.name !== guard.inappropriate) return
  const have = (await res.json()) as { color: string; description: string | null }
  if (have.color.toLowerCase() !== item.color.toLowerCase() || (have.description ?? "") !== item.description) {
    await api(`/repos/${repo()}/labels/${encodeURIComponent(item.name)}`, {
      method: "PATCH",
      body: JSON.stringify({ color: item.color, description: item.description }),
    })
  }
}

type Issue = {
  number: number
  title: string
  body: string | null
  state: string
  state_reason?: string | null
  author_association: string
  labels: { name: string }[]
  user: { login: string; type: string } | null
  pull_request?: unknown
}

export async function handle(issue: Issue, action: string, dry = false) {
  if (issue.pull_request || !issue.user) return
  const login = issue.user.login
  if (issue.user.type === "Bot" || bots(login)) return console.log(`skip bot ${login}`)

  const maintainers = await listed()
  if (trusted.has(issue.author_association) || maintainers.has(login.toLowerCase())) {
    return console.log(`#${issue.number} skip maintainer ${login}`)
  }

  const have = issue.labels.map((item) => item.name)
  if (have.includes(keep)) return console.log(`#${issue.number} skip ${keep}`)

  // Never auto-reopen an issue flagged inappropriate; maintainers review those manually.
  if (issue.state === "closed" && have.includes(guard.inappropriate)) {
    return console.log(`#${issue.number} already closed as ${guard.inappropriate}`)
  }

  const verdict = assess({ title: issue.title, body: issue.body ?? "", labels: have })

  if (verdict.kind === "ok") {
    if (action === "edited" && issue.state === "closed" && have.includes(guard.clarify)) {
      console.log(`#${issue.number} details added after edit -> reopen`)
      if (dry) return
      await api(`/repos/${repo()}/issues/${issue.number}/labels/${encodeURIComponent(guard.clarify)}`, {
        method: "DELETE",
        ok: [404],
      })
      await api(`/repos/${repo()}/issues/${issue.number}/labels`, {
        method: "POST",
        body: JSON.stringify({ labels: ["community", "needs-triage"] }),
      })
      await api(`/repos/${repo()}/issues/${issue.number}/comments`, {
        method: "POST",
        body: JSON.stringify({ body: reopenComment() }),
      })
      await api(`/repos/${repo()}/issues/${issue.number}`, {
        method: "PATCH",
        body: JSON.stringify({ state: "open", state_reason: "reopened" }),
      })
      return
    }
    return console.log(`#${issue.number} ok`)
  }

  // Already closed and not waiting for clarification: leave untouched.
  if (issue.state === "closed" && !have.includes(guard.clarify)) {
    return console.log(`#${issue.number} already closed`)
  }

  const target = verdict.kind === "inappropriate" ? guard.inappropriate : guard.clarify
  const remove = strip(have, target)
  const needsLabel = !have.includes(target)
  const needsClose = issue.state !== "closed"
  console.log(`#${issue.number} ${verdict.kind} (${verdict.reason}) +[${needsLabel ? target : ""}] -[${remove}]`)
  if (dry) return

  await ensure(target)
  if (needsLabel) {
    await api(`/repos/${repo()}/issues/${issue.number}/labels`, {
      method: "POST",
      body: JSON.stringify({ labels: [target] }),
    })
  }
  await Promise.all(
    remove.map((name) =>
      api(`/repos/${repo()}/issues/${issue.number}/labels/${encodeURIComponent(name)}`, {
        method: "DELETE",
        ok: [404],
      }),
    ),
  )
  if (needsLabel || needsClose) {
    await api(`/repos/${repo()}/issues/${issue.number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: comment(verdict) }),
    })
  }
  if (needsClose) {
    await api(`/repos/${repo()}/issues/${issue.number}`, {
      method: "PATCH",
      body: JSON.stringify({ state: "closed", state_reason: "not_planned" }),
    })
  }
}

export async function check() {
  const dry = process.env.DRY_RUN === "true"
  const num = process.env.ISSUE_NUMBER?.trim()
  if (num) {
    const issue = (await (await api(`/repos/${repo()}/issues/${num}`)).json()) as Issue
    await handle(issue, "opened", dry)
    return
  }
  const event = await Bun.file(process.env.GITHUB_EVENT_PATH!).json()
  if (!event.issue) return
  await handle(event.issue as Issue, event.action ?? "opened", dry)
}

export async function offenders() {
  const counts = new Map<string, number[]>()
  for (let page = 1; page <= 5; page++) {
    const list = (await (
      await api(
        `/repos/${repo()}/issues?state=all&labels=${encodeURIComponent(guard.inappropriate)}&sort=created&direction=desc&per_page=100&page=${page}`,
      )
    ).json()) as Issue[]
    for (const item of list) {
      if (item.pull_request || !item.user) continue
      const nums = counts.get(item.user.login) ?? []
      nums.push(item.number)
      counts.set(item.user.login, nums)
    }
    if (list.length < 100) break
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  if (ranked.length === 0) return console.log(`No issues labeled "${guard.inappropriate}" found.`)
  for (const [login, nums] of ranked) {
    console.log(`${nums.length}\t@${login}\t${nums.map((n) => `#${n}`).join(", ")}`)
  }
}

async function main() {
  const cmd = process.argv.at(2)
  if (cmd === "check") return check()
  if (cmd === "offenders") return offenders()
  console.error("usage: issue-guard.ts <check|offenders>")
  process.exit(1)
}

if (import.meta.main) {
  await main()
}
