// kilocode_change - new file

/**
 * Publishes the docs commit the agent job handed over (INTEGRATION_SHA, checked
 * by handoff.mjs in the publish job): pushes the rolling integration branch and
 * maintains one auto-docs PR per product surface (plus one `other` PR). It also
 * writes a learned-through marker that learn.mjs handed over (MARKER_PATCH).
 *
 * The integration branch (`BRANCH`, normally `docs/auto-sync`) accumulates the
 * whole docs tree and has no PR of its own. Every surface PR is rebuilt in a
 * throwaway worktree that carries only that surface's changed files, so a file
 * belongs to exactly one PR. Per-surface git and API work is caught: one
 * surface's failure warns and continues and cannot lose another surface's
 * changes or stall the watermark.
 *
 * Watermark invariant: processed-through never moves past a PR that has no
 * terminal outcome. Terminal := action !== "pending" (a deliberate agent
 * "skipped" IS terminal). Uncovered PRs hold the marker at earliest
 * merged_at − 1 ms so collect's merged:>=since re-collects them next run.
 * Three review rounds found four independent defects in a queue-based
 * alternative (unreachable gate, empty-PR creation, cap-overflow loss,
 * draft-state corruption); a held-back watermark has none of those modes.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  OTHER,
  derivation,
  groupBySurface,
  isSurfaceBranch,
  loadSurfaceMap,
  otherDocPrefixes,
  surfaceBranch,
  surfaceDocPrefixes,
  surfaceForDoc,
  surfaceNameFromBranch,
  surfaceNames,
  surfaceSourceEntries,
} from "./surfaces.mjs"
import { durableBranch } from "./handoff.mjs"
import { computeSurfaceReviewers } from "./reviewers.mjs"

export { surfaceBranch }

const BRANCH = process.env.BRANCH || "docs/auto-sync"
const FILE_CAP = 15
const ROW_CAP = 150
const PENDING_DISPLAY_CAP = 60
const SUMMARY_FILE = ".docs-sync-summary.json"
const DOCS_PATH = "packages/kilo-docs"
const MAP_FILE = ".github/docs-sync/surfaces.json"
export const LEARNINGS_FILE = "packages/kilo-docs/LEARNINGS.md"

const git = (args, cwd) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString().trim()

// Agent-generated strings land in the PR body next to machine-read markers.
// Strip HTML-comment sequences so a crafted/adversarial value cannot forge
// section boundaries or the processed-through watermark. Repeat until nothing
// changes: one pass over `<!<!----` leaves a new `<!--`.
export function clean(value) {
  let text = String(value ?? "")
  for (;;) {
    const next = text.replaceAll("<!--", "").replaceAll("-->", "")
    if (next === text) return text
    text = next
  }
}

function shortRef(url) {
  return clean(url).replace("https://github.com/", "").replace("/pull/", "#")
}

function changeRow(e) {
  const action = clean(e.action).replaceAll("|", "\\|").replace(/[\r\n]+/g, " ")
  return `| ${action} | [${shortRef(e.url)}](${clean(e.url)}) |`
}

function skippedRow(e) {
  const reason = clean(e.reason).replaceAll("|", "\\|").replace(/[\r\n]+/g, " ")
  return `| [${shortRef(e.url)}](${clean(e.url)}) | ${reason} |`
}

function pendingRow(e) {
  const reason = clean(e.reason ?? e.cause ?? "")
    .replaceAll("|", "\\|")
    .replace(/[\r\n]+/g, " ")
  return `| [${shortRef(e.url)}](${clean(e.url)}) | ${reason} |`
}

export function extractSectionRows(body, name) {
  const m = String(body ?? "").match(
    new RegExp(`<!--\\s*docs-sync:${name}:start\\s*-->([\\s\\S]*?)<!--\\s*docs-sync:${name}:end\\s*-->`),
  )
  if (!m) return []
  return m[1]
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.startsWith("|") &&
        !l.startsWith("| ---") &&
        !/^\|\s*Docs change/.test(l) &&
        !/^\|\s*PR\s*\|/.test(l) &&
        !/^\|\s*Why\s*\|/.test(l),
    )
}

function section(name, header, rows) {
  const body = rows.length > 0 ? [header, "| --- | --- |", ...rows].join("\n") : "_None._"
  return `<!-- docs-sync:${name}:start -->\n${body}\n<!-- docs-sync:${name}:end -->`
}

export function renderBody({
  date,
  since,
  through,
  learnedThrough = "",
  changesRows,
  pendingRows,
  skippedRows,
  verified,
  draftReasons,
  note,
  surfaceBlock = "",
}) {
  const pendingDisplay =
    pendingRows.length > PENDING_DISPLAY_CAP
      ? [...pendingRows.slice(0, PENDING_DISPLAY_CAP), `| +${pendingRows.length - PENDING_DISPLAY_CAP} more | |`]
      : pendingRows

  return `## Automated docs sync — ${date}

This PR keeps kilo.ai/docs in sync with features merged to [Kilo-Org/cloud](https://github.com/Kilo-Org/cloud) and [Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode). Every change below links to the merged PR it documents.

- Window: \`${since}\` → \`${through}\`
- Verification (docs build + tests): **${verified ? "passing" : "FAILING — needs a human look"}**
${note ? `- ${note}\n` : ""}${draftReasons.length > 0 ? `- Draft because: ${draftReasons.join("; ")}\n` : ""}
${surfaceBlock ? `${surfaceBlock}\n\n` : ""}### Changes

${section("changes", "| Docs change | Source |", changesRows)}

### Pending — will retry

${section("pending", "| PR | Why |", pendingDisplay)}

### Considered, no docs change needed

${section("skipped", "| PR | Reason |", skippedRows)}

---

(bot) Generated by the docs-sync workflow. Humans review and merge; while this PR stays open, the next daily run appends new changes here. Branch: \`${BRANCH}\`.
<!-- docs-sync: processed-through ${through} -->
${learnedThrough ? learnedThrough + "\n" : ""}`
}

function mergeRows(oldRows, newRows) {
  const seen = new Set()
  const out = []
  for (const row of [...oldRows, ...newRows]) {
    if (seen.has(row)) continue
    seen.add(row)
    out.push(row)
  }
  return out.slice(-ROW_CAP)
}

function readJson(path, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path, "utf8"))
  } catch {
    return fallback
  }
}

/**
 * Uncovered = (worthy URLs with no summary row) ∪ (summary action "pending")
 * ∪ (triage entries with pending: true). A worthy PR is covered iff it has a
 * summary row whose action !== "pending" and carries no triage pending flag.
 */
export function computeUncovered({ worthy, summary, triage }) {
  const worthyList = Array.isArray(worthy) ? worthy : []
  const summaryList = Array.isArray(summary) ? summary : []
  const triageList = Array.isArray(triage) ? triage : []

  const summaryByUrl = new Map()
  for (const e of summaryList) {
    if (e?.url) summaryByUrl.set(e.url, e)
  }

  const triagePendingByUrl = new Map()
  for (const e of triageList) {
    if (e?.url && e.pending === true) triagePendingByUrl.set(e.url, e)
  }

  /** @type {Map<string, { url: string, pr?: number, reason: string }>} */
  const out = new Map()

  for (const w of worthyList) {
    const url = w?.url
    if (!url) continue
    const row = summaryByUrl.get(url)
    if (!row) {
      out.set(url, {
        url,
        pr: w.number ?? w.pr,
        reason: "no edit summary row (edit pass did not cover this PR)",
      })
      continue
    }
    if (row.action === "pending") {
      out.set(url, {
        url,
        pr: row.pr ?? w.number ?? w.pr,
        reason: row.reason || "edit pass pending",
      })
    }
  }

  // Summary pending rows for URLs not in worthy (defensive).
  for (const row of summaryList) {
    if (row?.action === "pending" && row.url && !out.has(row.url)) {
      out.set(row.url, {
        url: row.url,
        pr: row.pr,
        reason: row.reason || "edit pass pending",
      })
    }
  }

  for (const [url, e] of triagePendingByUrl) {
    if (out.has(url)) continue
    out.set(url, {
      url,
      pr: e.pr,
      reason: e.reason || "triage pending",
    })
  }

  return [...out.values()]
}

/**
 * processed-through = now when uncovered is empty; otherwise earliest
 * merged_at among uncovered PRs minus 1 ms (from digest-full.json).
 * When uncovered is non-empty but no merged_at resolves, hold at
 * `fallback` (the run's window start / SINCE): every uncovered PR was
 * collected via merged:>=since, so holding there re-collects all of them.
 * Never advance past unresolved uncovered PRs (Defect-B permanent-loss).
 */
export function computeProcessedThrough({ uncovered, digest, now, fallback }) {
  const nowIso = typeof now === "string" ? now : new Date(now).toISOString()
  if (!uncovered || uncovered.length === 0) return nowIso

  const digestList = Array.isArray(digest) ? digest : []
  const byUrl = new Map(digestList.filter((d) => d?.url).map((d) => [d.url, d]))

  let earliest = null
  for (const u of uncovered) {
    const d = byUrl.get(u.url)
    const mergedAt = d?.merged_at
    if (!mergedAt) continue
    const t = Date.parse(mergedAt)
    if (!Number.isFinite(t)) continue
    if (earliest === null || t < earliest) earliest = t
  }

  if (earliest === null) {
    // digest-full missing/corrupt while uncovered is non-empty: hold at
    // window start so collect's merged:>=since re-collects every PR.
    // Never use now−1ms — that strands uncovered PRs permanently.
    const fallbackMs = fallback == null ? NaN : Date.parse(fallback)
    if (!Number.isFinite(fallbackMs)) {
      throw new Error(
        `docs-sync: cannot resolve merged_at for ${uncovered.length} uncovered PR(s) and fallback/SINCE is missing or unparseable; refusing to advance processed-through`,
      )
    }
    const fallbackIso = new Date(fallbackMs).toISOString()
    console.warn(
      `::warning::docs-sync: merge times for ${uncovered.length} uncovered PR(s) could not be resolved; holding watermark at window start ${fallbackIso}`,
    )
    return fallbackIso
  }

  return new Date(earliest - 1).toISOString()
}

/**
 * Content gate: legitimate bot edits are docs pages and nav files. Only
 * those are built and tested during verify (content-integrity.test.ts
 * walks pages/ only), so anything else in the docs package forces human
 * review. LEARNINGS.md is a root-level .md file, like the three sibling
 * .md files already at that level, so it is not built or tested and is
 * safe to exclude from the gate.
 */
export function nonContentFiles(changedFiles) {
  return (Array.isArray(changedFiles) ? changedFiles : []).filter(
    (f) =>
      f !== LEARNINGS_FILE &&
      !f.startsWith("packages/kilo-docs/pages/") &&
      !f.startsWith("packages/kilo-docs/lib/nav/"),
  )
}

/**
 * Route summary + triage into the three body sections.
 * changesRows = action neither skipped nor pending
 * pendingRows = uncovered from computeUncovered
 * skippedRows = action === "skipped" ∪ triage docs_worthy false && !pending
 */
export function routeRows({ summary, triage, uncovered }) {
  const summaryList = Array.isArray(summary) ? summary : []
  const triageList = Array.isArray(triage) ? triage : []
  const uncoveredList = Array.isArray(uncovered) ? uncovered : []

  const changesEntries = summaryList.filter((e) => e.action !== "skipped" && e.action !== "pending")
  const skippedEntries = [
    ...triageList.filter((e) => e.docs_worthy === false && e.pending !== true),
    ...summaryList.filter((e) => e.action === "skipped"),
  ]

  return {
    changesRows: changesEntries.map(changeRow),
    pendingRows: uncoveredList.map(pendingRow),
    skippedRows: skippedEntries.map(skippedRow),
  }
}

/**
 * Drop pre-existing Considered rows whose reason contains any of the three
 * legacy failure literals (substring match — live rows carry longer strings).
 * Genuine no-doc-needed rows are untouched.
 */
export function dropLegacySkipped(rows) {
  const list = Array.isArray(rows) ? rows : []
  const needles = ["edit pass failed or timed out", "triage failed to classify", "not classified by triage"]
  return list.filter((row) => {
    const s = String(row ?? "")
    return !needles.some((n) => s.includes(n))
  })
}

/**
 * Resolve the learned-through marker for renderBody.
 *
 * Order: env LEARNED_THROUGH when set and non-empty; else the marker
 * parsed out of the existing PR body; else "".
 * The fallback is load-bearing: a run where extraction was skipped,
 * failed, or already PATCHed the marker itself must not clobber a good
 * marker.
 */
export function resolveLearnedThrough({ envValue, prBody }) {
  const fromEnv = String(envValue ?? "").trim()
  if (fromEnv) return fromEnv
  const m = String(prBody ?? "").match(/<!--\s*docs-sync:\s*learned-through\s+commit=\S+\s+comment=\S+\s*-->/)
  return m ? m[0] : ""
}

/**
 * Replace the processed-through marker in an existing PR body. Used to refresh
 * an open surface PR whose surface produced no changed files this run. Without
 * it that PR keeps an older marker; since the watermark is read from the latest
 * auto-docs PR, a skipped surface could regress or pin it.
 */
export function patchProcessedThrough(body, through) {
  const marker = `<!-- docs-sync: processed-through ${through} -->`
  const re = /<!--\s*docs-sync:\s*processed-through\s+\S+\s*-->/
  const b = String(body ?? "")
  if (re.test(b)) return b.replace(re, marker)
  return b + `\n${marker}\n`
}

/** Replace the learned-through marker in an existing PR body. No-op for an empty marker. */
export function patchLearnedThrough(body, marker) {
  if (!marker) return String(body ?? "")
  const re = /<!--\s*docs-sync:\s*learned-through\s+commit=\S+\s+comment=\S+\s*-->/
  const b = String(body ?? "")
  if (re.test(b)) return b.replace(re, marker)
  return b + `\n${marker}\n`
}

/**
 * No-diff early-return report. Returns summary markdown and an optional
 * replay warning. Warns IFF sinceOverride && uncovered non-empty (no commit
 * happened — that is the caller's situation).
 */
export function noDiffReport({ uncovered, sinceOverride }) {
  const list = Array.isArray(uncovered) ? uncovered : []
  const lines =
    list.length === 0
      ? ["The agent found nothing worth documenting in this window."]
      : [
          `No packages/kilo-docs diff was produced, but ${list.length} PR(s) remain uncovered and will be re-collected on the next scheduled run:`,
          "",
          ...list.map((u) => `- [${u.url}] ${u.reason || "uncovered"}`),
        ]

  const summary = `### docs-sync: no docs changes\n\n${lines.join("\n")}`

  let warning = null
  if (sinceOverride && list.length > 0) {
    warning =
      "docs-sync since-override replay left uncovered PRs and wrote no PR body (no docs commit); re-run the override — the watermark was not held back in the body"
  }

  return { summary, warning }
}

/** PR title for a surface. */
export function prTitle(name, date) {
  return `docs: auto-sync ${name} with merged PRs (through ${date})`
}

/**
 * The per-surface block appended to the rolling body. It states the surface,
 * the derivation and the map file, the computed surface map, the source/doc
 * prefixes (a repo-qualified prefix prints its repository), the paths that fall
 * to `other`, and how the two reviewers were computed (or why they were not).
 * When any source entry names another repository, it states the token the
 * workflow needs and where it is set.
 */
export function surfaceBlock({ name, map, reviewers, note }) {
  const other = map?.other?.name ?? OTHER
  const sources = surfaceSourceEntries(name, map)
  const docs = surfaceDocPrefixes(name, map)
  const otherPaths = otherDocPrefixes(map)
  const list = (prefixes) => (prefixes.length > 0 ? prefixes.map((p) => `\`${p}\``).join(", ") : "_none_")
  const sourceList =
    sources.length > 0
      ? sources.map((e) => (e.repo ? `\`${e.prefix}\` (${e.repo})` : `\`${e.prefix}\``)).join(", ")
      : "_none_"
  const repos = [...new Set(sources.map((e) => e.repo).filter(Boolean))]
  const pair = reviewers.length > 0 ? reviewers.map((r) => `@${r}`).join(" and ") : "_none computed_"
  return [
    `### Surface: \`${name}\``,
    "",
    `- Assignees / requested reviewers: ${pair}`,
    `- Derivation: ${derivation(map)}`,
    `- Map: \`${MAP_FILE}\``,
    `- Surface map: ${list(surfaceNames(map))}`,
    `- Source prefixes: ${sourceList}`,
    `- Doc prefixes: ${list(docs)}`,
    `- Paths that fall to \`${other}\`: ${list(otherPaths)}`,
    ...(repos.length > 0
      ? [
          `- Reviewers are ranked from ${list(repos)}; the workflow mints a Kilo Maintainer app token with \`metadata: read\` on that repository (exposed to the upsert step as \`CLOUD_REPO_TOKEN\`).`,
        ]
      : []),
    `- How the two were computed: ${note}`,
  ].join("\n")
}

/**
 * Open auto-docs PRs keyed by surface name. A PR is a surface PR only when its
 * head is a `docs/auto-sync/<surface>` branch naming one of `names`; a legacy
 * dated head (`docs/auto-sync-<date>`) and the bare integration ref are not.
 */
async function openSurfacePrs({ api, searchIssues, repo, names }) {
  const prs = await searchIssues(`repo:${repo} is:pr is:open label:auto-docs`, { maxPages: 2 })
  const byName = new Map()
  for (const item of prs) {
    let detail
    try {
      detail = await api(`/repos/${repo}/pulls/${item.number}`)
    } catch (err) {
      console.warn(`::warning::docs-sync: could not read auto-docs PR #${item.number}: ${err.message}`)
      continue
    }
    const name = surfaceNameFromBranch(detail?.head?.ref)
    if (name !== null && names.includes(name)) byName.set(name, detail)
  }
  return byName
}

/**
 * Split a surface's changed files by whether they still exist at
 * `integrationSha`. A path deleted in the integration tree has no blob there,
 * so `git checkout integrationSha -- <path>` fails with `pathspec ... did not
 * match any file(s) known to git`, and checkout can only restore paths, never
 * remove one. Deletions must be removed from the worktree instead.
 */
function partitionByPresence(git, sha, files) {
  if (files.length === 0) return { present: [], removed: [] }
  const names = new Set(git(["ls-tree", "-r", "--name-only", sha, "--", ...files]).split("\n").filter(Boolean))
  return { present: files.filter((f) => names.has(f)), removed: files.filter((f) => !names.has(f)) }
}

/** Every path whose blob or mode differs between two trees. */
function rawChanges(git, from, to) {
  const parts = git(["diff", "--raw", "-z", "--no-renames", from, to]).split("\0")
  const list = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i].replace(/^:/, "").split(" ")
    list.push({ previous: meta[0], mode: meta[1], sha: meta[3], status: meta[4], path: parts[i + 1] })
  }
  return list
}

/** The git/trees entries for these changes, with each new blob uploaded first. */
async function treeEntries(changed, cwd, api, repo) {
  const entries = []
  for (const item of changed) {
    if (item.status === "D") {
      entries.push({ path: item.path, mode: item.previous, type: "blob", sha: null })
      continue
    }
    const content = execFileSync("git", ["cat-file", "blob", item.sha], { cwd, maxBuffer: 64 * 1024 * 1024 })
    const blob = await api(`/repos/${repo}/git/blobs`, {
      method: "POST",
      body: { content: content.toString("base64"), encoding: "base64" },
    })
    if (!/^[0-9a-f]{40}$/.test(String(blob.sha))) throw new Error(`GitHub stored no blob for ${item.path}`)
    entries.push({ path: item.path, mode: item.mode, type: "blob", sha: blob.sha })
  }
  return entries
}

/**
 * Build the surface branch in a throwaway worktree and publish it through the
 * git-data API. On update the commit's parents are the open PR's branch tip and
 * `baseMain`, so human commits survive and the PR is current; otherwise it is
 * `baseMain` alone. `baseMain` is the main commit the integration tree was built
 * on, not main as it is now: whole files are copied from the integration tree,
 * so a newer base would silently revert main's later edits to those files.
 *
 * GitHub creates the commit, so it carries GitHub's signature, which main
 * requires of every commit a PR head holds; a locally created commit would be
 * unsigned and block the PR.
 */
async function buildSurfaceBranch({ name, files, branch, integrationSha, baseMain, update, date, api, repo }) {
  try {
    git(["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
  } catch {
    // The branch may not exist yet; creating its ref below reports it.
  }
  const base = update ? `origin/${branch}` : baseMain
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "docs-sync-wt-"))
  try {
    git(["worktree", "add", "--detach", tmp, base])
    const parent = git(["rev-parse", "HEAD"], tmp)
    if (update) {
      // Preserve human commits on the open PR branch.
      git(["merge", baseMain, "--no-edit"], tmp)
    }
    // Remove deletions before restoring the rest, so a file→directory change
    // cannot block the checkout of a path under the removed file.
    const { present, removed } = partitionByPresence(git, integrationSha, files)
    if (removed.length > 0) git(["rm", "-rf", "--ignore-unmatch", "--", ...removed], tmp)
    if (present.length > 0) {
      git(["checkout", integrationSha, "--", ...present], tmp)
      git(["add", "--", ...present], tmp)
    }
    const tree = git(["write-tree"], tmp)
    const parentTree = git(["rev-parse", `${parent}^{tree}`], tmp)
    const changed = rawChanges(git, parentTree, tree)
    if (changed.length === 0) {
      console.log(`surface ${name}: no file delta over ${base}; refreshing PR body only`)
    } else {
      const built = await api(`/repos/${repo}/git/trees`, {
        method: "POST",
        body: { base_tree: parentTree, tree: await treeEntries(changed, tmp, api, repo) },
      })
      if (built.sha !== tree) {
        throw new Error(`GitHub built the tree ${built.sha}; this worktree built ${tree}`)
      }
      const commit = await api(`/repos/${repo}/git/commits`, {
        method: "POST",
        body: {
          message: `docs: sync ${name} with merged PRs (${date})`,
          tree,
          parents: update ? [parent, baseMain] : [baseMain],
        },
      })
      if (!/^[0-9a-f]{40}$/.test(String(commit.sha))) throw new Error("GitHub created no commit")
      if (update) {
        await api(`/repos/${repo}/git/refs/heads/${branch}`, { method: "PATCH", body: { sha: commit.sha, force: false } })
      } else {
        try {
          await api(`/repos/${repo}/git/refs`, { method: "POST", body: { ref: `refs/heads/${branch}`, sha: commit.sha } })
        } catch (err) {
          // The branch exists though no open PR names it: the fetch above is the lease the old
          // force-with-lease push used, so it is reset to this commit.
          if (err.status !== 422) throw err
          await api(`/repos/${repo}/git/refs/heads/${branch}`, {
            method: "PATCH",
            body: { sha: commit.sha, force: true },
          })
        }
      }
      git(["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
    }
  } finally {
    try {
      git(["worktree", "remove", "--force", tmp])
    } catch (err) {
      console.warn(`::warning::docs-sync: could not remove worktree ${tmp}: ${err.message}`)
    }
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
    } catch (err) {
      console.warn(`::warning::docs-sync: could not delete worktree dir ${tmp}: ${err.message}`)
    }
    try {
      git(["worktree", "prune"])
    } catch (err) {
      console.warn(`::warning::docs-sync: could not prune worktrees: ${err.message}`)
    }
  }
}

/** Create or update one surface PR. Throws on failure; the caller isolates it. */
async function upsertSurface({
  name,
  files,
  map,
  api,
  repo,
  now,
  date,
  since,
  through,
  verified,
  rows,
  openPr,
  integrationSha,
  baseMain,
}) {
  const branch = surfaceBranch(name)
  const reviewed = await computeSurfaceReviewers(name, { api, repo, now, map })

  const draftReasons = []
  if (files.length > FILE_CAP) draftReasons.push(`diff exceeds ${FILE_CAP} files (${files.length})`)
  if (!verified) draftReasons.push("docs build/tests not passing")
  const nonContent = nonContentFiles(files)
  if (nonContent.length > 0) {
    const listed = nonContent
      .slice(0, 5)
      .map((f) => clean(f).replaceAll("|", "\\|"))
      .join(", ")
    draftReasons.push(`touches non-content files outside pages/ and lib/nav/: ${listed}`)
  }
  const draft = draftReasons.length > 0

  const update = Boolean(openPr)
  await buildSurfaceBranch({ name, files, branch, integrationSha, baseMain, update, date, api, repo })

  // Append-only: carry rows already on the surface PR body forward.
  let oldChanges = []
  let oldSkipped = []
  let prBody = ""
  if (update) {
    prBody = openPr.body ?? ""
    oldChanges = extractSectionRows(prBody, "changes")
    oldSkipped = dropLegacySkipped(extractSectionRows(prBody, "skipped"))
  }
  const learnedThrough = resolveLearnedThrough({ envValue: process.env.LEARNED_THROUGH, prBody })

  const body = renderBody({
    date,
    since,
    through,
    learnedThrough,
    changesRows: mergeRows(oldChanges, rows.changesRows),
    pendingRows: rows.pendingRows,
    skippedRows: mergeRows(oldSkipped, rows.skippedRows),
    verified,
    draftReasons,
    note: "",
    surfaceBlock: surfaceBlock({ name, map, reviewers: reviewed.reviewers, note: reviewed.note }),
  })
  console.log(`--- ${name} PR body ---\n${body}\n--- end ${name} PR body ---`)

  let pr
  if (update) {
    pr = await api(`/repos/${repo}/pulls/${openPr.number}`, {
      method: "PATCH",
      body: { title: prTitle(name, date), body },
    })
  } else {
    pr = await api(`/repos/${repo}/pulls`, {
      method: "POST",
      body: { title: prTitle(name, date), head: branch, base: "main", body, draft },
    })
    await api(`/repos/${repo}/issues/${pr.number}/labels`, { method: "POST", body: { labels: ["auto-docs"] } })
  }
  // Best effort: the PR already exists here, so a non-collaborator, an author
  // login, or a revoked account must not fail the surface.
  if (reviewed.reviewers.length > 0) {
    try {
      await api(`/repos/${repo}/issues/${pr.number}/assignees`, {
        method: "POST",
        body: { assignees: reviewed.reviewers },
      })
      await api(`/repos/${repo}/pulls/${pr.number}/requested_reviewers`, {
        method: "POST",
        body: { reviewers: reviewed.reviewers },
      })
    } catch (err) {
      console.warn(`::warning::docs-sync: could not assign or request review for ${name}: ${err.message}`)
    }
  }

  return {
    name,
    url: pr.html_url,
    number: pr.number,
    branch,
    reviewers: reviewed.reviewers,
    draft,
    created: !update,
  }
}

/**
 * Write the learned-through marker into the surface PRs learn.mjs read for it
 * (`numbers`). learn.mjs hands it over when it found nothing new to learn (no
 * candidate correction, or a validated delta that adds and removes nothing);
 * the agent job's token is read-only, so this job writes it. Each PR is re-read
 * just before its PATCH, so an edit made while the agent job ran survives;
 * GitHub has no conditional update for a pull request body, so a short
 * read-to-PATCH race remains. Only this repository's own open auto-docs PRs on
 * a `docs/auto-sync/<surface>` head are patched. One PR's failure warns and
 * does not skip the rest: a stale marker only re-reads a range already learned
 * from.
 */
async function patchLearnedMarkers({ api, repo, marker, numbers }) {
  for (const number of numbers) {
    try {
      const detail = await api(`/repos/${repo}/pulls/${number}`)
      const own =
        detail?.state === "open" &&
        detail?.head?.repo?.full_name === repo &&
        isSurfaceBranch(detail?.head?.ref) &&
        (detail?.labels ?? []).some((l) => l?.name === "auto-docs")
      if (!own) {
        console.log(`PR #${number} is not an open auto-docs surface PR of ${repo}; marker not written`)
        continue
      }
      await api(`/repos/${repo}/pulls/${number}`, {
        method: "PATCH",
        body: { body: patchLearnedThrough(detail.body ?? "", marker) },
      })
      console.log(`PATCHed learned-through marker on PR #${number}`)
    } catch (err) {
      console.warn(`::warning::docs-sync: could not PATCH the learned-through marker on PR #${number}: ${err.message}`)
    }
  }
}

/** Most pull request numbers a marker handoff may name (one per surface is the norm). */
export const MARKER_PRS_MAX = 50

async function main() {
  const { api, appendOutput, appendSummary, repo, searchIssues } = await import("./lib.mjs")

  const now = process.env.PROCESSED_THROUGH ?? new Date().toISOString()
  const since = process.env.SINCE ?? "unknown"
  const sinceOverride = process.env.SINCE_OVERRIDE === "true"
  const verified = process.env.VERIFIED === "true"
  const date = now.slice(0, 10)

  // The surface map is data, loaded once for the whole run.
  const map = loadSurfaceMap()

  // The agent's run summary, staged by handoff.mjs check, is consumed here and
  // never committed.
  const agentSummary = readJson(SUMMARY_FILE, [])
  fs.rmSync(SUMMARY_FILE, { force: true })
  const triage = readJson("docs-sync-out/triage.json", [])
  const worthy = readJson("docs-sync-out/worthy.json", [])
  const digest = readJson("docs-sync-out/digest-full.json", [])

  const marker = process.env.MARKER_PATCH ?? ""
  if (marker) {
    const list = process.env.MARKER_PRS ?? ""
    const numbers = /^\d{1,10}(,\d{1,10})*$/.test(list) ? list.split(",") : []
    if (numbers.length === 0 || numbers.length > MARKER_PRS_MAX) {
      throw new Error(
        `MARKER_PRS must list 1 to ${MARKER_PRS_MAX} pull request numbers learn read; got ${JSON.stringify(list.slice(0, 200))}`,
      )
    }
    await patchLearnedMarkers({ api, repo: repo(), marker, numbers })
  }

  // Order matters: compute uncovered BEFORE the no-diff early return so
  // noDiffReport can name every held-back PR.
  const uncovered = computeUncovered({ worthy, summary: agentSummary, triage })

  if (process.env.HAS_EDITS !== "true") {
    console.log("no packages/kilo-docs changes produced; nothing to publish")
    const { summary, warning } = noDiffReport({ uncovered, sinceOverride })
    appendSummary(summary)
    if (warning) console.warn(`::warning::${warning}`)
    return
  }

  // The agent job committed the docs diff on the integration branch
  // (handoff.mjs pack), and handoff.mjs check fetched that commit here.
  const integrationSha = process.env.INTEGRATION_SHA ?? ""
  if (!/^[0-9a-f]{40}$/.test(integrationSha)) {
    throw new Error(`INTEGRATION_SHA must be a commit id when HAS_EDITS is true; got ${JSON.stringify(integrationSha)}`)
  }
  const baseMain = process.env.BASE_MAIN ?? ""
  if (!/^[0-9a-f]{40}$/.test(baseMain)) {
    throw new Error(`BASE_MAIN must be a commit id when HAS_EDITS is true; got ${JSON.stringify(baseMain)}`)
  }

  // Watermark: now when fully covered; else earliest uncovered merged_at − 1ms.
  // Pass SINCE as fallback so missing digest-full cannot strand uncovered PRs.
  // Computed once (global); per-surface failures never touch it.
  const through = computeProcessedThrough({ uncovered, digest, now, fallback: since })

  // Push the full diff to the integration branch first, so a single surface's
  // later failure cannot lose the run's changes. A conflicted run pushes its
  // dated fallback branch; a normal run pushes the durability ref (see
  // durableBranch in handoff.mjs). The lease is the tip the agent job built on
  // (empty: the branch did not exist), so a change pushed to that branch while
  // the run was going is refused instead of overwritten. It guards honest races
  // only: the agent job chooses the value, so it is no security check.
  const changedFiles = git(["diff", "--name-only", `${baseMain}...${integrationSha}`, "--", DOCS_PATH])
    .split("\n")
    .filter(Boolean)
  const durable = durableBranch(BRANCH)
  const lease = process.env.DURABLE_BASE ?? ""
  if (!/^([0-9a-f]{40})?$/.test(lease)) {
    throw new Error(`DURABLE_BASE must be a commit id or empty; got ${JSON.stringify(lease)}`)
  }
  git(["push", `--force-with-lease=refs/heads/${durable}:${lease}`, "origin", `${integrationSha}:refs/heads/${durable}`])

  try {
    await api(`/repos/${repo()}/labels`, {
      method: "POST",
      body: { name: "auto-docs", color: "1d76db", description: "Automated docs-sync PRs" },
    })
  } catch (err) {
    if (err.status !== 422) throw err // 422 = label already exists
  }

  const rows = routeRows({ summary: agentSummary, triage, uncovered })
  const groups = groupBySurface(changedFiles, map)

  // Run-log proof: the computed surface for every changed file.
  console.log(`docs-sync surface map (${changedFiles.length} changed files):`)
  for (const file of changedFiles) console.log(`  ${surfaceForDoc(file, map)} <- ${file}`)

  let open = new Map()
  try {
    open = await openSurfacePrs({ api, searchIssues, repo: repo(), names: surfaceNames(map) })
  } catch (err) {
    console.warn(`::warning::docs-sync: could not list open surface PRs; creating fresh branches: ${err.message}`)
  }

  const results = []
  for (const name of surfaceNames(map)) {
    const files = groups.get(name)
    if (!files || files.length === 0) continue
    try {
      const result = await upsertSurface({
        name,
        files,
        map,
        api,
        repo: repo(),
        now,
        date,
        since,
        through,
        verified,
        rows,
        openPr: open.get(name) ?? null,
        integrationSha,
        baseMain,
      })
      results.push(result)
      console.log(`surface ${name}: ${result.created ? "created" : "updated"} ${result.url} reviewers=${result.reviewers.join(",") || "none"}`)
    } catch (err) {
      results.push({ name, error: err })
      console.warn(`::warning::docs-sync: surface ${name} failed: ${err.message}`)
    }
  }

  // A surface with no changed files is skipped above, so its open PR keeps its
  // previous processed-through marker. Refresh that marker to this run's value
  // so a stale marker on a skipped surface cannot regress or pin the watermark
  // (which is read from the latest auto-docs PR).
  for (const name of surfaceNames(map)) {
    const files = groups.get(name)
    if (files && files.length > 0) continue
    const openPr = open.get(name)
    if (!openPr) continue
    try {
      const learned = resolveLearnedThrough({ envValue: process.env.LEARNED_THROUGH, prBody: openPr.body ?? "" })
      let body = patchProcessedThrough(openPr.body ?? "", through)
      if (learned) body = patchLearnedThrough(body, learned)
      await api(`/repos/${repo()}/pulls/${openPr.number}`, { method: "PATCH", body: { body } })
      console.log(`surface ${name}: refreshed markers on #${openPr.number}`)
    } catch (err) {
      console.warn(`::warning::docs-sync: could not refresh the processed-through marker for ${name}: ${err.message}`)
    }
  }

  const summaryLines = ["### docs-sync surface PRs", ""]
  for (const r of results) {
    summaryLines.push(r.error ? `- **${r.name}**: failed — ${clean(r.error.message)}` : `- **${r.name}**: ${r.url}`)
  }
  summaryLines.push("", `- changed files: ${changedFiles.length}`)
  summaryLines.push(`- uncovered: ${uncovered.length}`)
  summaryLines.push(`- processed-through: ${through}`)
  appendSummary(summaryLines.join("\n"))

  const prUrl = results.find((r) => r.url)?.url ?? ""
  if (prUrl) appendOutput("pr_url", prUrl)
  const failures = results.filter((r) => r.error).length
  console.log(
    `docs-sync: ${results.length - failures} surface PR(s), ${failures} failure(s), files=${changedFiles.length}, uncovered=${uncovered.length}, through=${through}`,
  )
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
