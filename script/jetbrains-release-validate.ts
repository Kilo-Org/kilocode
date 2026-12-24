#!/usr/bin/env bun
// kilocode_change - new file

import { $ } from "bun"
import { appendFileSync } from "node:fs"
import { join } from "node:path"
import semver from "semver"
import { parseArgs } from "util"

const REQUIRED_REVIEW_TEAMS = ["cloud-codeowners", "engineering"] as const
const ALLOWED_BOT_COMMIT_AUTHOR = "kilo-maintainer[bot]"
const MAX_PR_COMMITS = 250
const MAX_API_ATTEMPTS = 3
const RETRY_BASE_MS = 1000
const MAX_RETRY_DELAY_MS = 30_000
const MAX_PAGES = 20

export type GitHubActor = {
  login: string
  type?: string
}

export type PullData = {
  baseRefName: string
  body: string
  headRefName: string
  headRefOid: string
  commitCount: number
  isCrossRepository: boolean
  labels: { name: string }[]
  mergedAt: string | null
  mergeCommit: { oid: string } | null
  state: string
  author: GitHubActor | null
  mergedBy: GitHubActor | null
}

export type PullCommit = {
  sha: string
  parents: string[]
  author: GitHubActor | null
  committer: GitHubActor | null
  verified: boolean
}

export type PullReview = {
  id: number
  user: GitHubActor | null
  state: string
  commit_id: string | null
  submitted_at: string | null
}

export type TeamMembershipResult = { kind: "active" } | { kind: "inactive"; state: string } | { kind: "not_member" }

export type ReleaseKind = "rc" | "stable"

export type PullFile = {
  filename: string
  status: string
  patch?: string
}

const GRADLE_PROPERTIES_PATH = "packages/kilo-jetbrains/gradle.properties"
const ALLOWED_RELEASE_FILES: Record<string, true> = {
  [GRADLE_PROPERTIES_PATH]: true,
  "packages/kilo-jetbrains/CHANGELOG.md": true,
}
const FORBIDDEN_GRADLE_PROPERTIES: Record<string, true> = {
  "kilo.version": true,
  "kilo.channel": true,
}

export function isBotActor(actor: GitHubActor | null | undefined): boolean {
  if (!actor?.login) return true
  if (actor.type === "Bot") return true
  const login = actor.login.toLowerCase()
  return login.endsWith("[bot]") || login.startsWith("app/")
}

function normalizeLogin(login: string): string {
  return login.trim().toLowerCase()
}

export function validateCommitsAndExcludedApprovers(
  pr: string,
  pull: Pick<PullData, "author" | "mergedBy" | "commitCount">,
  commits: readonly PullCommit[],
  options?: { excludeMerger?: boolean },
): { excluded: Set<string>; hasHumanAuthorOrCommitter: boolean } {
  const excludeMerger = options?.excludeMerger ?? true
  if (pull.commitCount <= 0) {
    throw new Error(`PR #${pr} reports no commits (${pull.commitCount}).`)
  }
  if (pull.commitCount > MAX_PR_COMMITS) {
    throw new Error(
      `PR #${pr} has ${pull.commitCount} commits, exceeding GitHub's ${MAX_PR_COMMITS}-commit API limit for release verification.`,
    )
  }
  if (commits.length !== pull.commitCount) {
    throw new Error(
      `PR #${pr} commit list mismatch: API returned ${commits.length} commits, expected ${pull.commitCount}.`,
    )
  }

  const excluded = new Set<string>()
  let hasHumanAuthorOrCommitter = false

  if (pull.author && !isBotActor(pull.author)) {
    excluded.add(normalizeLogin(pull.author.login))
    hasHumanAuthorOrCommitter = true
  }

  for (const commit of commits) {
    if (!commit.verified) {
      throw new Error(
        `PR #${pr} commit ${commit.sha} is not cryptographically verified; unverified commits cannot be attributed for release approval.`,
      )
    }
    if (!commit.author?.login || !commit.committer?.login) {
      throw new Error(`PR #${pr} commit ${commit.sha} has an unattributed GitHub author or committer; fail closed.`)
    }

    const authorLogin = normalizeLogin(commit.author.login)
    const committerLogin = normalizeLogin(commit.committer.login)
    if (authorLogin === "web-flow") {
      throw new Error(`PR #${pr} commit ${commit.sha} uses web-flow as author; cannot establish commit authorship.`)
    }

    if (isBotActor(commit.author)) {
      if (authorLogin !== ALLOWED_BOT_COMMIT_AUTHOR) {
        throw new Error(
          `PR #${pr} commit ${commit.sha} is authored by unexpected bot ${commit.author.login} (only ${ALLOWED_BOT_COMMIT_AUTHOR} is permitted).`,
        )
      }
    } else {
      excluded.add(authorLogin)
      hasHumanAuthorOrCommitter = true
    }

    if (!isBotActor(commit.committer) && committerLogin !== "web-flow") {
      excluded.add(committerLogin)
      hasHumanAuthorOrCommitter = true
    }
  }

  // For two-person stable verification on bot-opened PRs (or PRs with no human author/committer),
  // exclude the merger so one account cannot approve and merge alone. RC releases pass
  // excludeMerger: false and do not apply the excluded-approver set at all: any active
  // @Kilo-Org/cloud-codeowners or @Kilo-Org/engineering approval is accepted, including from the
  // PR/commit author or merger.
  const botOpenedPr = !pull.author || isBotActor(pull.author)
  if (excludeMerger && (botOpenedPr || !hasHumanAuthorOrCommitter)) {
    if (!pull.mergedBy || isBotActor(pull.mergedBy)) {
      throw new Error(`PR #${pr} was opened by a bot and has no identifiable human merger for two-person verification.`)
    }
    excluded.add(normalizeLogin(pull.mergedBy.login))
  }

  return { excluded, hasHumanAuthorOrCommitter }
}

const DECISIVE_REVIEW_STATES: Record<string, true> = {
  APPROVED: true,
  CHANGES_REQUESTED: true,
  DISMISSED: true,
}

export function latestHeadApprovers(reviews: readonly PullReview[], headSha: string): string[] {
  const byUser = new Map<string, { login: string; review: PullReview }>()
  for (const review of reviews) {
    if (!review.user || isBotActor(review.user)) continue
    if (!DECISIVE_REVIEW_STATES[review.state]) continue
    const key = normalizeLogin(review.user.login)
    const prev = byUser.get(key)
    if (!prev || isLaterReview(review, prev.review)) {
      byUser.set(key, { login: review.user.login, review })
    }
  }

  const expectedHead = headSha.toLowerCase()
  const approvers: string[] = []
  for (const { login, review } of byUser.values()) {
    if (review.state !== "APPROVED") continue
    if ((review.commit_id ?? "").toLowerCase() !== expectedHead) continue
    approvers.push(login)
  }
  return approvers
}

export function isLaterReview(candidate: PullReview, current: PullReview): boolean {
  const candidateTime = candidate.submitted_at ? Date.parse(candidate.submitted_at) : Number.NaN
  const currentTime = current.submitted_at ? Date.parse(current.submitted_at) : Number.NaN
  if (Number.isFinite(candidateTime) && Number.isFinite(currentTime) && candidateTime !== currentTime) {
    return candidateTime > currentTime
  }
  return candidate.id > current.id
}

export function verifyReleaseCommitBoundToHead(
  pr: string,
  expectedReleaseCommit: string,
  commits: readonly PullCommit[],
): void {
  if (commits.length === 0) throw new Error(`PR #${pr} has no commits to bind JetBrains-Commit.`)
  const inPr = new Set(commits.map((item) => item.sha.toLowerCase()))
  const externalParents = new Set<string>()
  for (const item of commits) {
    for (const parent of item.parents) {
      const normalized = parent.toLowerCase()
      if (!inPr.has(normalized)) externalParents.add(normalized)
    }
  }
  const expected = expectedReleaseCommit.toLowerCase()
  if (externalParents.size !== 1 || !externalParents.has(expected)) {
    throw new Error(
      `PR #${pr} external parent commits [${[...externalParents].join(", ")}] do not match JetBrains-Commit ${expectedReleaseCommit}.`,
    )
  }
}

export function verifyNotSuperseded(ver: string, existingTags: readonly string[]): void {
  for (const tag of existingTags) {
    if (!tag.startsWith("jetbrains/v")) continue
    const candidate = tag.slice("jetbrains/v".length)
    if (!semver.valid(candidate)) continue
    if (semver.gt(candidate, ver)) {
      throw new Error(`Refusing to publish superseded version ${ver}: newer tag ${tag} already exists on origin.`)
    }
  }
}

export async function verifyReleaseApproval(input: {
  pr: string
  pull: Pick<PullData, "author" | "mergedBy" | "headRefOid" | "commitCount">
  commits: readonly PullCommit[]
  reviews: readonly PullReview[]
  checkTeamMember: (login: string) => Promise<TeamMembershipResult>
  kind?: ReleaseKind
  teams?: readonly string[]
}): Promise<string> {
  const kind: ReleaseKind = input.kind ?? "stable"
  const requireTwoPerson = kind === "stable"
  const teams = input.teams ?? REQUIRED_REVIEW_TEAMS
  if (!input.pull.headRefOid || !/^[0-9a-f]{40}$/i.test(input.pull.headRefOid)) {
    throw new Error(`PR #${input.pr} is missing a valid head commit SHA`)
  }
  const { excluded } = validateCommitsAndExcludedApprovers(input.pr, input.pull, input.commits, {
    excludeMerger: requireTwoPerson,
  })

  const headApprovers = latestHeadApprovers(input.reviews, input.pull.headRefOid)
  if (headApprovers.length === 0) {
    throw new Error(`PR #${input.pr} has no active APPROVED review on its final head commit ${input.pull.headRefOid}.`)
  }

  // RC releases accept any active team-member approval on the final head commit, even from the
  // PR/commit author or merger. Stable releases require an approver independent of all of them.
  const eligible = requireTwoPerson
    ? headApprovers.filter((login) => !excluded.has(normalizeLogin(login)))
    : headApprovers
  if (eligible.length === 0) {
    throw new Error(
      `PR #${input.pr} has no independent approver distinct from its author, commit authors, and merger (found: ${headApprovers.join(", ")}).`,
    )
  }

  for (const login of eligible) {
    const membership = await input.checkTeamMember(login)
    if (membership.kind === "active") return login
  }

  throw new Error(
    `PR #${input.pr} has no ${requireTwoPerson ? "independent " : ""}approval from an active ${teams.map((team) => `@${team}`).join(" or ")} member on ${input.pull.headRefOid} (checked: ${eligible.join(", ")}).`,
  )
}

export function verifyReleasePrFiles(pr: string, files: readonly PullFile[], expectedVersion: string): void {
  if (files.length === 0) {
    throw new Error(`PR #${pr} reports no changed files.`)
  }
  for (const file of files) {
    if (!ALLOWED_RELEASE_FILES[file.filename]) {
      throw new Error(
        `PR #${pr} modifies unexpected file ${file.filename}; JetBrains release PRs may only modify ${Object.keys(ALLOWED_RELEASE_FILES).join(" and ")}.`,
      )
    }
    if (file.status !== "modified") {
      throw new Error(`PR #${pr} has unexpected status "${file.status}" for ${file.filename} (expected "modified").`)
    }
    if (file.filename === GRADLE_PROPERTIES_PATH) {
      if (typeof file.patch !== "string" || !file.patch.trim()) {
        throw new Error(`PR #${pr} is missing patch text for ${GRADLE_PROPERTIES_PATH}; fail closed.`)
      }
      const changedLines = file.patch
        .split(/\r?\n/)
        .filter(
          (line) =>
            (line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++") && !line.startsWith("---"),
        )
      if (changedLines.length === 0) {
        throw new Error(`PR #${pr} has no diff lines for ${GRADLE_PROPERTIES_PATH}.`)
      }
      const added = changedLines.filter((line) => line.startsWith("+"))
      const removed = changedLines.filter((line) => line.startsWith("-"))
      if (added.length !== 1 || removed.length !== 1) {
        throw new Error(
          `PR #${pr} must modify only the single kilo.jetbrains.version line in ${GRADLE_PROPERTIES_PATH} (found +${added.length}/-${removed.length}).`,
        )
      }
      if (
        !removed[0]?.startsWith("-kilo.jetbrains.version=") ||
        added[0] !== `+kilo.jetbrains.version=${expectedVersion}`
      ) {
        throw new Error(
          `PR #${pr} modifies disallowed content in ${GRADLE_PROPERTIES_PATH}; only kilo.jetbrains.version=${expectedVersion} may change.`,
        )
      }
    }
  }
}

export function parseGradleProperties(text: string): { version: string; pinned: boolean } {
  const seen = new Map<string, string>()
  const lines = text.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trimStart()
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue

    // Fail closed on Java .properties backslash line continuations so hidden lines cannot smuggle keys.
    let trailingBackslashes = 0
    for (let j = raw.length - 1; j >= 0 && raw[j] === "\\"; j--) trailingBackslashes++
    if (trailingBackslashes % 2 === 1) {
      throw new Error(
        `${GRADLE_PROPERTIES_PATH} line ${i + 1} uses backslash line continuation, which is not permitted in release metadata.`,
      )
    }

    const match = /^([^\s:=]+)\s*(?:[:=]\s*|\s+)(.*)$/.exec(trimmed)
    if (!match) {
      throw new Error(`${GRADLE_PROPERTIES_PATH} line ${i + 1} could not be parsed as a key/value property.`)
    }
    const key = match[1]!
    const value = match[2]!.trim()

    if (FORBIDDEN_GRADLE_PROPERTIES[key]) {
      throw new Error(`${GRADLE_PROPERTIES_PATH} must not set ${key} (forbidden release override property).`)
    }
    if (seen.has(key)) {
      throw new Error(`${GRADLE_PROPERTIES_PATH} contains duplicate property key "${key}".`)
    }
    seen.set(key, value)
  }

  const version = seen.get("kilo.jetbrains.version")
  if (!version) {
    throw new Error(`${GRADLE_PROPERTIES_PATH} is missing kilo.jetbrains.version`)
  }
  const pinnedRaw = seen.get("kilo.cli.pinned")
  return { version, pinned: pinnedRaw === undefined || pinnedRaw.toLowerCase() === "true" }
}

export function parseRetryAfterMs(header: string | null, maxMs = MAX_RETRY_DELAY_MS): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, maxMs)
  }
  const targetMs = Date.parse(trimmed)
  if (Number.isFinite(targetMs)) {
    return Math.min(Math.max(0, targetMs - Date.now()), maxMs)
  }
  return null
}

export async function githubFetchJson(
  url: string,
  token: string,
  opts?: { allowNotFound?: boolean; retryBaseMs?: number; maxRetryDelayMs?: number; maxAttempts?: number },
): Promise<{ status: number; data: unknown; nextUrl: string | null }> {
  const maxAttempts = opts?.maxAttempts ?? MAX_API_ATTEMPTS
  const retryBaseMs = opts?.retryBaseMs ?? RETRY_BASE_MS
  const maxRetryDelayMs = opts?.maxRetryDelayMs ?? MAX_RETRY_DELAY_MS

  let lastError: Error | null = null
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response: Response
    try {
      response = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "kilocode-jetbrains-release-validate",
        },
      })
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      if (attempt < maxAttempts) {
        await Bun.sleep(Math.min(retryBaseMs * attempt, maxRetryDelayMs))
        continue
      }
      throw new Error(`GitHub API request to ${url} failed after ${maxAttempts} attempts: ${lastError.message}`, {
        cause: error,
      })
    }

    if (response.status === 404 && opts?.allowNotFound) {
      return { status: 404, data: null, nextUrl: null }
    }

    if (response.ok) {
      const data = await response.json()
      return { status: response.status, data, nextUrl: parseNextLink(response.headers.get("link")) }
    }

    const bodyText = (await response.text()).slice(0, 300)
    const retryable = response.status === 429 || (response.status >= 500 && response.status <= 599)
    if (retryable && attempt < maxAttempts) {
      const headerDelay = parseRetryAfterMs(response.headers.get("retry-after"), maxRetryDelayMs)
      await Bun.sleep(headerDelay ?? Math.min(retryBaseMs * attempt, maxRetryDelayMs))
      continue
    }
    throw new Error(`GitHub API GET ${url} failed with HTTP ${response.status}: ${bodyText}`)
  }

  throw lastError ?? new Error(`GitHub API GET ${url} failed`)
}

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/)
    if (match?.[1]) return match[1]
  }
  return null
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function fetchAllPages(
  initialUrl: string,
  token: string,
  opts?: { retryBaseMs?: number; maxRetryDelayMs?: number; maxAttempts?: number },
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let url: string | null = initialUrl
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const res = await githubFetchJson(url, token, opts)
    if (!Array.isArray(res.data)) {
      throw new Error(`Expected array from ${url}, received ${typeof res.data}`)
    }
    for (const entry of res.data) {
      if (!isObjectRecord(entry)) throw new Error(`Expected object item from ${url}`)
      items.push(entry)
    }
    url = res.nextUrl
  }
  if (url) {
    throw new Error(`Pagination limit (${MAX_PAGES} pages) exceeded while fetching ${initialUrl}`)
  }
  return items
}

export function createTeamMembershipChecker(input: {
  apiBaseUrl: string
  org: string
  teams: readonly string[]
  memberToken: string
  retryBaseMs?: number
  maxRetryDelayMs?: number
  maxAttempts?: number
}): (login: string) => Promise<TeamMembershipResult> {
  if (!input.memberToken.trim()) {
    throw new Error(
      `MEMBER_TOKEN is required to verify ${input.teams.map((team) => `@${input.org}/${team}`).join(" or ")} membership before publishing.`,
    )
  }
  if (input.teams.length === 0) {
    throw new Error("At least one review team is required to verify release approval before publishing.")
  }
  const cache = new Map<string, TeamMembershipResult>()
  return async (login: string): Promise<TeamMembershipResult> => {
    const key = normalizeLogin(login)
    const cached = cache.get(key)
    if (cached) return cached

    let result: TeamMembershipResult = { kind: "not_member" }
    for (const team of input.teams) {
      const url = `${input.apiBaseUrl}/orgs/${encodeURIComponent(input.org)}/teams/${encodeURIComponent(team)}/memberships/${encodeURIComponent(login)}`
      const res = await githubFetchJson(url, input.memberToken, {
        allowNotFound: true,
        retryBaseMs: input.retryBaseMs,
        maxRetryDelayMs: input.maxRetryDelayMs,
        maxAttempts: input.maxAttempts,
      })

      if (res.status === 404) continue
      if (!isObjectRecord(res.data) || typeof res.data.state !== "string") {
        throw new Error(`Unexpected team membership payload for ${login} in @${input.org}/${team}`)
      }
      if (res.data.state === "active") {
        result = { kind: "active" }
        break
      }
      result = { kind: "inactive", state: res.data.state }
    }

    cache.set(key, result)
    return result
  }
}

function parseActor(raw: unknown): GitHubActor | null {
  if (!isObjectRecord(raw) || typeof raw.login !== "string" || !raw.login) return null
  return { login: raw.login, type: typeof raw.type === "string" ? raw.type : undefined }
}

function parseParents(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const shas: string[] = []
  for (const item of raw) {
    if (isObjectRecord(item) && typeof item.sha === "string") shas.push(item.sha)
  }
  return shas
}

function parseVerified(rawCommit: unknown): boolean {
  if (!isObjectRecord(rawCommit)) return false
  if (!isObjectRecord(rawCommit.verification)) return false
  return rawCommit.verification.verified === true
}

export async function fetchPullBundle(input: {
  apiBaseUrl: string
  repo: string
  pr: string
  ghToken: string
  retryBaseMs?: number
  maxRetryDelayMs?: number
  maxAttempts?: number
}): Promise<{ pull: PullData; commits: PullCommit[]; reviews: PullReview[]; files: PullFile[] }> {
  const retryOpts = {
    retryBaseMs: input.retryBaseMs,
    maxRetryDelayMs: input.maxRetryDelayMs,
    maxAttempts: input.maxAttempts,
  }
  const prUrl = `${input.apiBaseUrl}/repos/${input.repo}/pulls/${input.pr}`
  const prRes = await githubFetchJson(prUrl, input.ghToken, retryOpts)
  if (!isObjectRecord(prRes.data)) {
    throw new Error(`Unexpected PR response for ${input.repo}#${input.pr}`)
  }
  const raw = prRes.data
  const base = isObjectRecord(raw.base) ? raw.base : undefined
  const head = isObjectRecord(raw.head) ? raw.head : undefined
  const headRepo = head && isObjectRecord(head.repo) ? head.repo : undefined
  const labelsRaw = Array.isArray(raw.labels) ? raw.labels : []
  const labels: { name: string }[] = []
  for (const item of labelsRaw) {
    if (isObjectRecord(item) && typeof item.name === "string") labels.push({ name: item.name })
  }

  const pull: PullData = {
    baseRefName: base && typeof base.ref === "string" ? base.ref : "",
    body: typeof raw.body === "string" ? raw.body : "",
    headRefName: head && typeof head.ref === "string" ? head.ref : "",
    headRefOid: head && typeof head.sha === "string" ? head.sha : "",
    commitCount: typeof raw.commits === "number" ? raw.commits : 0,
    isCrossRepository:
      !headRepo ||
      typeof headRepo.full_name !== "string" ||
      headRepo.full_name.toLowerCase() !== input.repo.toLowerCase(),
    labels,
    mergedAt: typeof raw.merged_at === "string" ? raw.merged_at : null,
    mergeCommit:
      typeof raw.merge_commit_sha === "string" && raw.merge_commit_sha ? { oid: raw.merge_commit_sha } : null,
    state: raw.merged === true ? "MERGED" : typeof raw.state === "string" ? raw.state.toUpperCase() : "",
    author: parseActor(raw.user),
    mergedBy: parseActor(raw.merged_by),
  }

  const rawCommits = await fetchAllPages(`${prUrl}/commits?per_page=100`, input.ghToken, retryOpts)
  const commits: PullCommit[] = rawCommits.map((item) => ({
    sha: typeof item.sha === "string" ? item.sha : "",
    parents: parseParents(item.parents),
    author: parseActor(item.author),
    committer: parseActor(item.committer),
    verified: parseVerified(item.commit),
  }))

  const rawReviews = await fetchAllPages(`${prUrl}/reviews?per_page=100`, input.ghToken, retryOpts)
  const reviews: PullReview[] = rawReviews.map((item) => ({
    id: typeof item.id === "number" ? item.id : 0,
    user: parseActor(item.user),
    state: typeof item.state === "string" ? item.state : "",
    commit_id: typeof item.commit_id === "string" ? item.commit_id : null,
    submitted_at: typeof item.submitted_at === "string" ? item.submitted_at : null,
  }))

  const rawFiles = await fetchAllPages(`${prUrl}/files?per_page=100`, input.ghToken, retryOpts)
  const files: PullFile[] = rawFiles.map((item) => ({
    filename: typeof item.filename === "string" ? item.filename : "",
    status: typeof item.status === "string" ? item.status : "",
    patch: typeof item.patch === "string" ? item.patch : undefined,
  }))

  return { pull, commits, reviews, files }
}

async function main() {
  const repo = process.env.GH_REPO ?? process.env.GITHUB_REPOSITORY ?? "Kilo-Org/kilocode"
  const [owner] = repo.split("/")
  if (!owner) throw new Error(`Invalid repository name: ${repo}`)

  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      pr: { type: "string" },
      merge: { type: "string" },
      dir: { type: "string", default: "." },
      dry: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  const reviewTeams = REQUIRED_REVIEW_TEAMS.map((team) => `${owner}/${team}`)
  const reviewTeamLabel = reviewTeams.map((team) => `@${team}`).join(" or ")
  if (values.help) {
    console.log(`
Usage: bun script/jetbrains-release-validate.ts --pr <number> --merge <sha> [--dir <path>] [--dry]
--merge is the commit checked out for this release; it must equal the release PR merge commit.
--dir is the checkout of that commit (default: the current directory). It is only read through git
and file reads, so CI runs this script from a trusted checkout and points --dir at the release tree.

Validates a merged JetBrains release PR, its ${reviewTeamLabel} approval
(two-person independent for stable, single-person for rc), and the pre-created immutable release tag.
The PR must target main, and its merge commit and the tag commit must both be on origin/main.
This helper never creates, moves, deletes, or pushes tags.
`)
    process.exit(0)
  }

  const apiBaseUrl = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "")
  const ghToken = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "").trim()
  if (!ghToken) throw new Error("GH_TOKEN is required to validate the JetBrains release PR.")
  const memberToken = (process.env.MEMBER_TOKEN ?? "").trim()

  const dir = values.dir

  const pr = (values.pr ?? process.env.PR_NUMBER ?? "").trim()
  if (!/^[1-9]\d*$/.test(pr))
    throw new Error(`--pr must be a positive integer, got ${values.pr ?? process.env.PR_NUMBER}`)
  const expected = values.merge ?? process.env.MERGE_COMMIT
  if (!expected) throw new Error("--merge is required")
  if (!/^[0-9a-f]{40}$/i.test(expected)) throw new Error(`Invalid expected merge commit: ${expected}`)

  const checkTeamMember = createTeamMembershipChecker({
    apiBaseUrl,
    org: owner,
    teams: REQUIRED_REVIEW_TEAMS,
    memberToken,
  })

  const {
    pull: data,
    commits,
    reviews,
    files,
  } = await fetchPullBundle({
    apiBaseUrl,
    repo,
    pr,
    ghToken,
  })

  const labels = new Set(data.labels.map((item) => item.name))
  if (!labels.has("jetbrains-release")) throw new Error("PR is missing jetbrains-release label")
  if (data.isCrossRepository) throw new Error("JetBrains release PR must come from this repository")
  if (data.baseRefName !== "main") throw new Error(`JetBrains release PR must target main, not ${data.baseRefName}`)
  if (data.state !== "MERGED" || !data.mergedAt) throw new Error("JetBrains release PR must be merged")
  if (!data.mergeCommit?.oid) throw new Error("PR has no merge commit")
  if (expected.toLowerCase() !== data.mergeCommit.oid.toLowerCase()) {
    throw new Error(
      `Merge commit mismatch: this run checked out ${expected}, release PR ${pr} merged as ${data.mergeCommit.oid}`,
    )
  }

  const head = (await $`git -C ${dir} rev-parse HEAD`.text()).trim()
  if (head.toLowerCase() !== data.mergeCommit.oid.toLowerCase()) {
    throw new Error(`Checked out ${head}, which is not merge commit ${data.mergeCommit.oid} of release PR ${pr}`)
  }

  const ver = need(data.body, "JetBrains-Version")
  const kind = need(data.body, "JetBrains-Kind")
  const tag = need(data.body, "JetBrains-Tag")
  const commit = need(data.body, "JetBrains-Commit")

  if (!semver.valid(ver)) throw new Error(`Invalid JetBrains version: ${ver}`)
  if (kind !== "rc" && kind !== "stable") throw new Error(`Invalid JetBrains kind: ${kind}`)
  if (kind === "rc" && !/^\d+\.\d+\.\d+-rc\.\d+$/.test(ver)) throw new Error("RC versions must match x.y.z-rc.n")
  if (kind === "stable" && !/^\d+\.\d+\.\d+$/.test(ver)) throw new Error("Stable versions must match x.y.z")
  if (data.headRefName !== `jetbrains/release/v${ver}`) {
    throw new Error(`PR head branch ${data.headRefName} does not match version ${ver}`)
  }
  if (tag !== `jetbrains/v${ver}`) throw new Error(`Tag ${tag} does not match version ${ver}`)
  if (!/^jetbrains\/v\d+\.\d+\.\d+(-rc\.\d+)?$/.test(tag)) throw new Error(`Invalid JetBrains tag: ${tag}`)
  if (!/^[0-9a-f]{40}$/i.test(commit)) throw new Error(`Invalid JetBrains commit: ${commit}`)

  // Bind JetBrains-Kind and JetBrains-Version to the committed gradle.properties, PR file diff, and
  // PR commit chain before selecting RC (1-person) vs stable (2-person) approval so editing the PR
  // body after merge cannot downgrade a stable release to RC, smuggle Gradle properties, or redirect
  // publishing to a different commit.
  verifyReleaseCommitBoundToHead(pr, commit, commits)
  verifyReleasePrFiles(pr, files, ver)
  const gradleProps = parseGradleProperties(await Bun.file(join(dir, GRADLE_PROPERTIES_PATH)).text())
  if (gradleProps.version !== ver)
    throw new Error(
      `packages/kilo-jetbrains/gradle.properties kilo.jetbrains.version is ${gradleProps.version}, expected ${ver}`,
    )

  const approver = await verifyReleaseApproval({
    pr,
    kind,
    pull: data,
    commits,
    reviews,
    checkTeamMember,
    teams: reviewTeams,
  })
  console.error(
    kind === "stable"
      ? `Verified independent ${reviewTeamLabel} approval by ${approver} on PR #${pr}.`
      : `Verified ${reviewTeamLabel} approval by ${approver} on RC PR #${pr}.`,
  )

  await $`git -C ${dir} fetch origin --tags`
  await $`git -C ${dir} fetch origin +refs/heads/main:refs/remotes/origin/main`

  const existingTags = (await $`git -C ${dir} tag --list ${"jetbrains/v*"}`.text())
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
  verifyNotSuperseded(ver, existingTags)

  await onMain(dir, data.mergeCommit.oid, `Merge commit of release PR ${pr}`)
  const existing = await $`git -C ${dir} rev-parse -q --verify ${`refs/tags/${tag}`}`.nothrow()
  if (existing.exitCode !== 0) throw new Error(`${tag} does not exist`)

  const sha = (await $`git -C ${dir} rev-list -n 1 ${tag}`.text()).trim()
  if (sha !== commit) throw new Error(`${tag} points at ${sha}, expected ${commit}`)
  await onMain(dir, sha, `${tag} commit`)
  if (!gradleProps.pinned) {
    throw new Error(
      "packages/kilo-jetbrains/gradle.properties has kilo.cli.pinned=false; JetBrains releases require kilo.cli.pinned=true",
    )
  }

  const changelog = await Bun.file(join(dir, "packages/kilo-jetbrains/CHANGELOG.md")).text()
  if (!changelog.includes(`## [${ver}]`)) throw new Error(`CHANGELOG.md is missing section for ${ver}`)

  const marketplace = kind === "rc" ? "eap" : "default"
  const cli = kind === "rc" ? "rc" : "latest"
  const output = {
    pr,
    version: ver,
    kind,
    tag,
    commit,
    merge: data.mergeCommit.oid,
    marketplace_channel: marketplace,
    cli_channel: cli,
  }

  for (const [key, value] of Object.entries(output)) console.log(`${key}=${value}`)
  if (process.env.GITHUB_OUTPUT && !values.dry) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(output)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    )
  }
}

function marker(body: string, key: string) {
  const line = body.split(/\r?\n/).find((item) => item.startsWith(`${key}:`))
  return line?.slice(key.length + 1).trim()
}

async function onMain(dir: string, sha: string, what: string) {
  const res = await $`git -C ${dir} merge-base --is-ancestor ${sha} refs/remotes/origin/main`.nothrow().quiet()
  if (res.exitCode !== 0) throw new Error(`${what} ${sha} is not on main`)
}

function need(body: string, key: string) {
  const value = marker(body, key)
  if (!value) throw new Error(`PR body is missing ${key}`)
  return value
}

if (import.meta.main) {
  await main()
}
