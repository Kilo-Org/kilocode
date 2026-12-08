// kilocode_change - new file

/**
 * Resolves the docs-sync watermark: the timestamp of the newest source PR the
 * bot has already processed. Derived from the bot's own PRs (marker in the PR
 * body), so there is no external state to keep consistent.
 *
 * Priority: workflow_dispatch input `since` > latest open bot PR marker >
 * last merged bot PR marker > 72h ago. Hard cap: never look back more than
 * 14 days — unless the human explicitly requested a window via INPUT_SINCE.
 */

import { pathToFileURL } from "node:url"
import { api, APP_LOGIN, appendOutput, appendSummary, BOT_LOGINS, repo, searchIssues } from "./lib.mjs"
import { isSurfaceBranch } from "./surfaces.mjs"

const FALLBACK_HOURS = 72
const CAP_DAYS = 14
const MARKER = /<!--\s*docs-sync:\s*processed-through\s+(\S+?)\s*-->/

function extractMarker(body) {
  const m = (body ?? "").match(MARKER)
  if (!m) return null
  const d = new Date(m[1])
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * Pick the marker from the first trusted PR in `prs`. The query is sorted by
 * `updated-desc`, so that PR is the one the latest run refreshed. Scanning in
 * `created-desc` order instead could read a surface PR that this run skipped
 * (its body still carries an older marker) and regress or pin the watermark.
 *
 * The Kilo Maintainer app also opens release and pin PRs, and anyone with
 * triage access can label one of them auto-docs, so an app PR counts only when
 * `isSurfacePr(number)` confirms it is a docs-sync surface PR. Search results
 * carry no head, so only an app PR whose body holds a marker is looked up.
 * github-actions[bot] PRs keep the trust they had before the switch.
 */
export async function pickWatermark(prs, { isSurfacePr }) {
  for (const pr of Array.isArray(prs) ? prs : []) {
    // Only trust markers on PRs authored by the bot itself: bodies are
    // editable and the label can be applied by anyone with triage access.
    const login = pr.user?.login
    if (!BOT_LOGINS.includes(login)) continue
    const marker = extractMarker(pr.body)
    if (!marker) continue
    if (login === APP_LOGIN && !(await isSurfacePr(pr.number))) {
      console.log(`ignoring auto-docs PR #${pr.number}: not a docs-sync surface PR`)
      continue
    }
    return { number: pr.number, marker }
  }
  return null
}

/**
 * The watermark from the bot's latest open, else merged, auto-docs PR. A
 * failed head lookup fails the run rather than skip a marker and regress the
 * watermark.
 */
export async function findWatermark({ r = repo(), search = searchIssues, get = api } = {}) {
  const isSurfacePr = async (number) => {
    const detail = await get(`/repos/${r}/pulls/${number}`)
    return detail?.head?.repo?.full_name === r && isSurfaceBranch(detail?.head?.ref)
  }
  for (const state of ["open", "merged"]) {
    const query = `repo:${r} is:pr label:auto-docs sort:updated-desc ${state === "open" ? "is:open" : "is:merged"}`
    const prs = await search(query, { maxPages: 1 })
    const picked = await pickWatermark(prs, { isSurfacePr })
    if (picked) {
      console.log(`watermark from ${state} PR #${picked.number}: ${picked.marker.toISOString()}`)
      return picked.marker
    }
  }
  return null
}

/**
 * Apply the 14-day lookback cap. When `explicit` is true (dispatch override),
 * the cap is skipped so a human-requested recovery window is not silently
 * shortened. Returns `{ since, clamped }`.
 */
export function applyCap(since, now, { explicit = false } = {}) {
  if (explicit) {
    console.log(`14-day cap skipped: INPUT_SINCE was set explicitly (${since.toISOString()})`)
    return { since, clamped: false }
  }
  const cap = new Date(now.getTime() - CAP_DAYS * 24 * 3600 * 1000)
  if (since < cap) {
    const from = since.toISOString()
    const to = cap.toISOString()
    console.warn(
      `::warning::docs-sync watermark clamped from ${from} to ${to} (${CAP_DAYS}-day cap). ` +
        `Anything still uncovered before ${to} is abandoned and needs a human.`,
    )
    return { since: cap, clamped: true }
  }
  return { since, clamped: false }
}

async function main() {
  const now = new Date()
  let since
  let explicit = false

  const input = (process.env.INPUT_SINCE ?? "").trim()
  if (input) {
    since = new Date(input)
    if (Number.isNaN(since.getTime())) {
      throw new Error(`Invalid INPUT_SINCE: ${input}`)
    }
    explicit = true
    console.log(`watermark from dispatch input: ${since.toISOString()}`)
  } else {
    since = (await findWatermark()) ?? new Date(now.getTime() - FALLBACK_HOURS * 3600 * 1000)
  }

  // A forged, edited, or malformed marker in the future would silently match
  // nothing in the merged:>= search; clamp it loudly.
  if (since > now) {
    console.warn(`watermark ${since.toISOString()} is in the future, clamping to now`)
    since = now
  }

  ;({ since } = applyCap(since, now, { explicit }))

  appendOutput("since", since.toISOString())
  appendOutput("now", now.toISOString())
  appendOutput("since_override", explicit ? "true" : "false")
  appendSummary(`### docs-sync watermark\n\n- since: \`${since.toISOString()}\`\n- now: \`${now.toISOString()}\`\n`)
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
