#!/usr/bin/env bun
// kilocode_change - new file

import { $ } from "bun"
import { appendFileSync } from "node:fs"
import { join } from "node:path"
import semver from "semver"
import { parseArgs } from "util"

const REQUIRED_REVIEW_TEAM = "cloud-codeowners"
const MAX_API_ATTEMPTS = 3
const RETRY_BASE_MS = 1000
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
  author: GitHubActor | null
  committer: GitHubActor | null
}

export type PullReview = {
  id: number
  user: GitHubActor | null
  state: string
  commit_id: string | null
  submitted_at: string | null
}

export type TeamMembershipResult =
  | { kind: "active" }
  | { kind: "inactive"; state: string }
  | { kind: "not_member" }

export function isBotActor(actor: GitHubActor | null | undefined): boolean {
  if (!actor?.login) return true
  if (actor.type === "Bot") return true
  const login = actor.login.toLowerCase()
  return login.endsWith("[bot]") || login.startsWith("app/")
}

function normalizeLogin(login: string): string {
  return login.trim().toLowerCase()
}

export function excludedApprovers(
  pull: Pick<PullData, "author" | "mergedBy">,
  commits: readonly PullCommit[],
): { excluded: Set<string>; hasHumanAuthorOrCommitter: boolean } {
  const excluded = new Set<string>()
  let hasHumanAuthorOrCommitter = false

  if (pull.author && !isBotActor(pull.author)) {
    excluded.add(normalizeLogin(pull.author.login))
    hasHumanAuthorOrCommitter = true
  }

  for (const commit of commits) {
    if (commit.author && !isBotActor(commit.author)) {
      excluded.add(normalizeLogin(commit.author.login))
      hasHumanAuthorOrCommitter = true
    }
    if (
      commit.committer &&
      !isBotActor(commit.committer) &&
      normalizeLogin(commit.committer.login) !== "web-flow"
    ) {
      excluded.add(normalizeLogin(commit.committer.login))
      hasHumanAuthorOrCommitter = true
    }
  }

  // On a bot-only release PR (for example prepare-jetbrains-release.yml with no human commits),
  // the person who approves cannot also be the person who merges — otherwise one account can
  // trigger, approve, and merge alone.
  if (!hasHumanAuthorOrCommitter && pull.mergedBy && !isBotActor(pull.mergedBy)) {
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

function isLaterReview(candidate: PullReview, current: PullReview): boolean {
  const candidateTime = candidate.submitted_at ? Date.parse(candidate.submitted_at) : 0
  const currentTime = current.submitted_at ? Date.parse(current.submitted_at) : 0
  if (candidateTime !== currentTime) return candidateTime > currentTime
  return candidate.id > current.id
}

export async function verifyTwoPersonApproval(input: {
  pr: string
  pull: Pick<PullData, "author" | "mergedBy" | "headRefOid">
  commits: readonly PullCommit[]
  reviews: readonly PullReview[]
  checkTeamMember: (login: string) => Promise<TeamMembershipResult>
  team?: string
}): Promise<string> {
  const team = input.team ?? REQUIRED_REVIEW_TEAM
  if (!input.pull.headRefOid || !/^[0-9a-f]{40}$/i.test(input.pull.headRefOid)) {
    throw new Error(`PR #${input.pr} is missing a valid head commit SHA`)
  }
  const headApprovers = latestHeadApprovers(input.reviews, input.pull.headRefOid)
  if (headApprovers.length === 0) {
    throw new Error(
      `PR #${input.pr} has no active APPROVED review on its final head commit ${input.pull.headRefOid}.`,
    )
  }

  const { excluded, hasHumanAuthorOrCommitter } = excludedApprovers(input.pull, input.commits)
  if (!hasHumanAuthorOrCommitter && (!input.pull.mergedBy || isBotActor(input.pull.mergedBy))) {
    throw new Error(
      `PR #${input.pr} was authored only by bots and has no identifiable human merger for two-person verification.`,
    )
  }

  const eligible = headApprovers.filter((login) => !excluded.has(normalizeLogin(login)))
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
    `PR #${input.pr} has no independent approval from an active @${team} member on ${input.pull.headRefOid} (checked: ${eligible.join(", ")}).`,
  )
}

export async function githubFetchJson(
  url: string,
  token: string,
  opts?: { allowNotFound?: boolean; retryBaseMs?: number; maxAttempts?: number },
): Promise<{ status: number; data: unknown; nextUrl: string | null }> {
  const maxAttempts = opts?.maxAttempts ?? MAX_API_ATTEMPTS
  const retryBaseMs = opts?.retryBaseMs ?? RETRY_BASE_MS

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
        await Bun.sleep(retryBaseMs * attempt)
        continue
      }
      throw new Error(`GitHub API request to ${url} failed after ${maxAttempts} attempts: ${lastError.message}`, {
        cause: lastError,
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
      await Bun.sleep(retryBaseMs * attempt)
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function fetchAllPages(
  initialUrl: string,
  token: string,
  opts?: { retryBaseMs?: number; maxAttempts?: number },
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let url: string | null = initialUrl
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const res = await githubFetchJson(url, token, opts)
    if (!Array.isArray(res.data)) {
      throw new Error(`Expected array from ${url}, received ${typeof res.data}`)
    }
    for (const entry of res.data) {
      if (!isRecord(entry)) throw new Error(`Expected object item from ${url}`)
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
  team: string
  memberToken: string
  retryBaseMs?: number
  maxAttempts?: number
}): (login: string) => Promise<TeamMembershipResult> {
  if (!input.memberToken.trim()) {
    throw new Error(
      `MEMBER_TOKEN is required to verify @${input.org}/${input.team} membership before publishing.`,
    )
  }
  const cache = new Map<string, TeamMembershipResult>()
  return async (login: string): Promise<TeamMembershipResult> => {
    const key = normalizeLogin(login)
    const cached = cache.get(key)
    if (cached) return cached

    const url = `${input.apiBaseUrl}/orgs/${encodeURIComponent(input.org)}/teams/${encodeURIComponent(input.team)}/memberships/${encodeURIComponent(login)}`
    const res = await githubFetchJson(url, input.memberToken, {
      allowNotFound: true,
      retryBaseMs: input.retryBaseMs,
      maxAttempts: input.maxAttempts,
    })

    let result: TeamMembershipResult
    if (res.status === 404) {
      result = { kind: "not_member" }
    } else if (isRecord(res.data) && typeof res.data.state === "string") {
      result = res.data.state === "active" ? { kind: "active" } : { kind: "inactive", state: res.data.state }
    } else {
      throw new Error(`Unexpected team membership payload for ${login}`)
    }

    cache.set(key, result)
    return result
  }
}

function parseActor(raw: unknown): GitHubActor | null {
  if (!isRecord(raw) || typeof raw.login !== "string" || !raw.login) return null
  return { login: raw.login, type: typeof raw.type === "string" ? raw.type : undefined }
}

export async function fetchPullBundle(input: {
  apiBaseUrl: string
  repo: string
  pr: string
  ghToken: string
  retryBaseMs?: number
  maxAttempts?: number
}): Promise<{ pull: PullData; commits: PullCommit[]; reviews: PullReview[] }> {
  const retryOpts = { retryBaseMs: input.retryBaseMs, maxAttempts: input.maxAttempts }
  const prUrl = `${input.apiBaseUrl}/repos/${input.repo}/pulls/${input.pr}`
  const prRes = await githubFetchJson(prUrl, input.ghToken, retryOpts)
  if (!isRecord(prRes.data)) {
    throw new Error(`Unexpected PR response for ${input.repo}#${input.pr}`)
  }
  const raw = prRes.data
  const base = isRecord(raw.base) ? raw.base : undefined
  const head = isRecord(raw.head) ? raw.head : undefined
  const headRepo = head && isRecord(head.repo) ? head.repo : undefined
  const labelsRaw = Array.isArray(raw.labels) ? raw.labels : []
  const labels: { name: string }[] = []
  for (const item of labelsRaw) {
    if (isRecord(item) && typeof item.name === "string") labels.push({ name: item.name })
  }

  const pull: PullData = {
    baseRefName: base && typeof base.ref === "string" ? base.ref : "",
    body: typeof raw.body === "string" ? raw.body : "",
    headRefName: head && typeof head.ref === "string" ? head.ref : "",
    headRefOid: head && typeof head.sha === "string" ? head.sha : "",
    isCrossRepository:
      !headRepo ||
      typeof headRepo.full_name !== "string" ||
      headRepo.full_name.toLowerCase() !== input.repo.toLowerCase(),
    labels,
    mergedAt: typeof raw.merged_at === "string" ? raw.merged_at : null,
    mergeCommit:
      typeof raw.merge_commit_sha === "string" && raw.merge_commit_sha
        ? { oid: raw.merge_commit_sha }
        : null,
    state: raw.merged === true ? "MERGED" : typeof raw.state === "string" ? raw.state.toUpperCase() : "",
    author: parseActor(raw.user),
    mergedBy: parseActor(raw.merged_by),
  }

  const rawCommits = await fetchAllPages(`${prUrl}/commits?per_page=100`, input.ghToken, retryOpts)
  const commits: PullCommit[] = rawCommits.map((item) => ({
    sha: typeof item.sha === "string" ? item.sha : "",
    author: parseActor(item.author),
    committer: parseActor(item.committer),
  }))

  const rawReviews = await fetchAllPages(`${prUrl}/reviews?per_page=100`, input.ghToken, retryOpts)
  const reviews: PullReview[] = rawReviews.map((item) => ({
    id: typeof item.id === "number" ? item.id : 0,
    user: parseActor(item.user),
    state: typeof item.state === "string" ? item.state : "",
    commit_id: typeof item.commit_id === "string" ? item.commit_id : null,
    submitted_at: typeof item.submitted_at === "string" ? item.submitted_at : null,
  }))

  return { pull, commits, reviews }
}

async function main() {
  const repo = process.env.GH_REPO ?? process.env.GITHUB_REPOSITORY ?? "Kilo-Org/kilocode"
  const [owner] = repo.split("/")
  if (!owner) throw new Error(`Invalid repository name: ${repo}`)

  const apiBaseUrl = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "")
  const ghToken = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "").trim()
  if (!ghToken) throw new Error("GH_TOKEN is required to validate the JetBrains release PR.")
  const memberToken = (process.env.MEMBER_TOKEN ?? "").trim()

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

  if (values.help) {
    console.log(`
Usage: bun script/jetbrains-release-validate.ts --pr <number> --merge <sha> [--dir <path>] [--dry]
--merge is the commit checked out for this release; it must equal the release PR merge commit.
--dir is the checkout of that commit (default: the current directory). It is only read through git
and file reads, so CI runs this script from a trusted checkout and points --dir at the release tree.

Validates a merged JetBrains release PR, its independent @${owner}/${REQUIRED_REVIEW_TEAM} approval,
and the pre-created immutable release tag.
The PR must target main, and its merge commit and the tag commit must both be on origin/main.
This helper never creates, moves, deletes, or pushes tags.
`)
    process.exit(0)
  }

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
    team: REQUIRED_REVIEW_TEAM,
    memberToken,
  })

  const { pull: data, commits, reviews } = await fetchPullBundle({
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

  const approver = await verifyTwoPersonApproval({
    pr,
    pull: data,
    commits,
    reviews,
    checkTeamMember,
    team: `${owner}/${REQUIRED_REVIEW_TEAM}`,
  })
  console.error(`Verified independent @${owner}/${REQUIRED_REVIEW_TEAM} approval by ${approver} on PR #${pr}.`)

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

  await $`git -C ${dir} fetch origin --tags`
  await $`git -C ${dir} fetch origin +refs/heads/main:refs/remotes/origin/main`
  await onMain(dir, data.mergeCommit.oid, `Merge commit of release PR ${pr}`)
  const existing = await $`git -C ${dir} rev-parse -q --verify ${`refs/tags/${tag}`}`.nothrow()
  if (existing.exitCode !== 0) throw new Error(`${tag} does not exist`)

  const sha = (await $`git -C ${dir} rev-list -n 1 ${tag}`.text()).trim()
  if (sha !== commit) throw new Error(`${tag} points at ${sha}, expected ${commit}`)
  await onMain(dir, sha, `${tag} commit`)

  const prop = await props(dir)
  if (prop !== ver)
    throw new Error(`packages/kilo-jetbrains/gradle.properties kilo.jetbrains.version is ${prop}, expected ${ver}`)
  if (!(await pinned(dir))) {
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

async function props(dir: string) {
  const text = await Bun.file(join(dir, "packages/kilo-jetbrains/gradle.properties")).text()
  const line = text.split(/\r?\n/).find((item) => item.startsWith("kilo.jetbrains.version="))
  const value = line?.split("=", 2)[1]?.trim()
  if (!value) throw new Error("packages/kilo-jetbrains/gradle.properties is missing kilo.jetbrains.version")
  return value
}

async function pinned(dir: string) {
  const text = await Bun.file(join(dir, "packages/kilo-jetbrains/gradle.properties")).text()
  const value = text.split(/\r?\n/).flatMap((line) => {
    const [key, raw] = line.split("=", 2)
    if (key.trim() !== "kilo.cli.pinned") return []
    return [raw?.trim().toLowerCase()]
  })[0]
  return value == null || value === "true"
}

if (import.meta.main) {
  await main()
}
