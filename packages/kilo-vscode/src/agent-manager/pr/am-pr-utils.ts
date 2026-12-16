import { createHash } from "node:crypto"
import { oid } from "../../shared/pr-comment-preview"
import { serialize } from "../../util/serialize"
import type {
  CheckStatus,
  PRCheck,
  PRComment,
  PRCommentReply,
  PRConversationComment,
  PRMergeability,
  PRMergeMethod,
  PRMergeState,
  PRReaction,
  PRReviewer,
  PRStatus,
  ReviewDecision,
  ReviewerState,
} from "../types"
import { isConversationComment } from "../../../webview-ui/agent-manager/pr/pr-types"
import { isPRReactionContent } from "./PRActions"
import type {
  PRResult,
  GhAuthor,
  GhComment,
  GhReactionGroup,
  GhThread,
  GhThreadData,
  GhReviewRequest,
  GhReview,
  GhConversationComment,
  GhReviewWithBody,
} from "./am-pr-types"

export function parsePRResult(json: string): PRResult | null {
  const data = JSON.parse(json)
  if (!data.number) return null
  const state = data.isDraft ? "draft" : (data.state?.toLowerCase() ?? "open")
  const review = reviewValue(data.reviewDecision)
  const merge = parseMerge(data)
  const result: PRResult = {
    id: data.id,
    number: data.number,
    ...(typeof data.baseRefName === "string" ? { baseRefName: data.baseRefName } : {}),
    ...(typeof data.headRefName === "string" ? { headRefName: data.headRefName } : {}),
    ...oids(data),
    title: data.title ?? "",
    body: data.body ?? "",
    ...(typeof data.author?.login === "string" ? { author: data.author.login } : {}),
    ...(typeof data.createdAt === "string" ? { createdAt: data.createdAt } : {}),
    url: data.url ?? "",
    state,
    review,
    ...(merge ? { merge } : {}),
    additions: data.additions ?? 0,
    deletions: data.deletions ?? 0,
    files: data.changedFiles ?? 0,
  }
  if (Array.isArray(data.statusCheckRollup)) result.checks = checks(data.statusCheckRollup)
  if (Array.isArray(data.reviewRequests) && Array.isArray(data.reviews)) {
    result.reviewers = parseReviewers(data.reviewRequests as GhReviewRequest[], data.reviews as GhReview[])
  }
  return result
}

/** The commit SHAs `gh pr view --json` exposes, when present. */
function oids(data: Record<string, unknown>): Pick<PRResult, "baseRefOid" | "headRefOid" | "mergeCommit"> {
  const merge = (data.mergeCommit as { oid?: unknown } | null | undefined)?.oid
  return {
    ...(typeof data.baseRefOid === "string" ? { baseRefOid: data.baseRefOid } : {}),
    ...(typeof data.headRefOid === "string" ? { headRefOid: data.headRefOid } : {}),
    ...(typeof merge === "string" ? { mergeCommit: merge } : {}),
  }
}

function parseMerge(data: Record<string, unknown>): PRResult["merge"] {
  const mergeable = mergeability(data.mergeable)
  const state = mergeState(data.mergeStateStatus)
  const auto = mergeMethod((data.autoMergeRequest as Record<string, unknown> | undefined)?.mergeMethod)
  if (!mergeable && !state && auto === undefined) return undefined
  return {
    mergeable: mergeable ?? "unknown",
    state: state ?? "unknown",
    auto: auto ?? null,
  }
}

function mergeability(value: unknown): PRMergeability | undefined {
  if (value === "MERGEABLE") return "mergeable"
  if (value === "CONFLICTING") return "conflicting"
  if (value === "UNKNOWN") return "unknown"
  return undefined
}

function mergeState(value: unknown): PRMergeState | undefined {
  if (typeof value !== "string") return undefined
  const values: Record<string, PRMergeState> = {
    CLEAN: "clean",
    BEHIND: "behind",
    BLOCKED: "blocked",
    DIRTY: "dirty",
    UNSTABLE: "unstable",
    DRAFT: "draft",
    HAS_HOOKS: "has_hooks",
    UNKNOWN: "unknown",
  }
  return values[value]
}

function mergeMethod(value: unknown): PRMergeMethod | undefined {
  if (value === "MERGE") return "merge"
  if (value === "SQUASH") return "squash"
  if (value === "REBASE") return "rebase"
  return undefined
}

function reviewValue(value: unknown): ReviewDecision | null {
  if (value === "APPROVED") return "approved"
  if (value === "CHANGES_REQUESTED") return "changes_requested"
  if (value === "REVIEW_REQUIRED") return "pending"
  return null
}

function checks(items: unknown[]): PRStatus["checks"] {
  const latest = new Map<string, { item: unknown; index: number; started: number }>()
  items.forEach((item, index) => {
    const check = item as {
      name?: string
      context?: string
      workflowName?: string
      event?: string
      startedAt?: string
      state?: string
      status?: string
      conclusion?: string | null
    }
    const key = check.context
      ? `status:${check.context}`
      : `run:${check.name ?? "Unknown check"}:${check.workflowName ?? ""}:${check.event ?? ""}`
    const state = check.conclusion ?? check.state ?? check.status
    const active = ["PENDING", "QUEUED", "IN_PROGRESS", "REQUESTED", "WAITING", "EXPECTED"].includes(state ?? "")
    const date = check.startedAt ? new Date(check.startedAt).getTime() : Number.NaN
    const started = Number.isFinite(date) ? date : active ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY
    const current = latest.get(key)
    if (!current || started >= current.started) latest.set(key, { item, index, started })
  })
  const values = [...latest.values()]
    .sort((a, b) => a.index - b.index)
    .map(({ item }) => {
      const check = item as {
        name?: string
        context?: string
        state?: string
        status?: string
        conclusion?: string | null
        link?: string
        detailsUrl?: string
        targetUrl?: string
        startedAt?: string
        completedAt?: string
      }
      return {
        name: check.name ?? check.context ?? "Unknown check",
        status: checkStatus(check.conclusion ?? check.state ?? check.status ?? "PENDING"),
        url: check.detailsUrl ?? check.targetUrl ?? check.link,
        duration: formatCheckDuration(check.startedAt, check.completedAt),
      }
    })
  return summarize(values)
}

export function summarize(checks: PRCheck[]): PRStatus["checks"] {
  const total = checks.filter((item) => item.status !== "skipped").length
  const passed = checks.filter((item) => item.status === "success").length
  const failed = checks.filter((item) => item.status === "failure" || item.status === "cancelled").length
  const pending = checks.filter((item) => item.status === "pending").length
  const broken = checks.some((item) => item.status === "failure")
  const status =
    total === 0 ? "none" : broken ? "failure" : pending > 0 ? "pending" : failed > 0 ? "failure" : "success"
  return { status, total, passed, failed, pending, checks }
}

export function checkStatus(state: string): CheckStatus {
  switch (state.toUpperCase()) {
    case "SUCCESS":
    case "NEUTRAL":
      return "success"
    case "FAILURE":
    case "ERROR":
    case "ACTION_REQUIRED":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
      return "failure"
    case "PENDING":
    case "QUEUED":
    case "IN_PROGRESS":
    case "REQUESTED":
    case "WAITING":
    case "EXPECTED":
      return "pending"
    case "SKIPPED":
      return "skipped"
    case "CANCELLED":
    case "STALE":
      return "cancelled"
    default:
      return "pending"
  }
}

export function formatCheckDuration(startedAt?: string, completedAt?: string): string | undefined {
  if (!startedAt || !completedAt) return undefined
  const start = new Date(startedAt).getTime()
  const end = new Date(completedAt).getTime()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined
  const secs = Math.round((end - start) / 1000)
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`
}

const REVIEWER_STATE: Record<string, ReviewerState> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
}

export function parseReactions(groups?: GhReactionGroup[]): PRReaction[] {
  return (groups ?? []).flatMap((group) => {
    const content = group.content
    const count = group.reactors?.totalCount ?? group.users?.totalCount
    if (
      !content ||
      !isPRReactionContent(content) ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1
    ) {
      return []
    }
    return [{ content, count, viewerHasReacted: group.viewerHasReacted === true }]
  })
}

function location(
  thread: GhThread,
  first: GhComment,
): Pick<PRComment, "file" | "side" | "line" | "originalLine" | "startLine"> {
  const originalLine = thread.originalLine ?? first.originalLine ?? undefined
  const line = thread.line ?? first.line ?? originalLine
  const side = thread.diffSide === "LEFT" ? "deletions" : thread.diffSide === "RIGHT" ? "additions" : undefined
  const startLine = side && thread.startDiffSide === thread.diffSide ? (thread.startLine ?? undefined) : undefined
  return {
    file: thread.path ?? first.path,
    ...(side ? { side } : {}),
    ...(line === undefined ? {} : { line }),
    ...(originalLine === undefined ? {} : { originalLine }),
    ...(startLine === undefined ? {} : { startLine }),
  }
}

function parseReply(node: GhComment): PRCommentReply {
  const reactions = parseReactions(node.reactionGroups)
  return {
    id: node.id,
    canEdit: node.viewerDidAuthor === true && node.viewerCanUpdate === true,
    canDelete: node.viewerDidAuthor === true && node.viewerCanDelete === true,
    author: node.author?.login ?? "unknown",
    body: node.body ?? "",
    ...(node.author?.avatarUrl ? { avatar: node.author.avatarUrl } : {}),
    ...(node.createdAt ? { createdAt: new Date(node.createdAt).getTime() } : {}),
    ...(node.url ? { url: node.url } : {}),
    ...(reactions.length > 0 ? { reactions } : {}),
  }
}

function parseReplies(nodes: GhComment[]): PRComment["replies"] {
  const list = nodes.slice(1).map(parseReply)
  return list.length > 0 ? list : undefined
}

function parseThread(thread: GhThread): PRComment | undefined {
  // Keep the root and include recent replies beyond the first page.
  const original = thread.comments?.nodes ?? []
  const ids = new Set(original.map((node) => node.id))
  const nodes = [...original, ...(thread.latest?.nodes ?? []).filter((node) => !ids.has(node.id))]
  const first = nodes.at(0)
  if (!first) return undefined
  const current = thread.line === undefined ? first.line : thread.line
  const reactions = parseReactions(first.reactionGroups)
  return {
    id: first.id,
    canEdit: first.viewerDidAuthor === true && first.viewerCanUpdate === true,
    canDelete: first.viewerDidAuthor === true && first.viewerCanDelete === true,
    threadId: thread.id ?? first.id,
    author: first.author?.login ?? "unknown",
    avatar: first.author?.avatarUrl,
    body: first.body ?? "",
    ...location(thread, first),
    url: first.url,
    resolved: thread.isResolved ?? false,
    outdated: thread.isOutdated ?? false,
    createdAt: first.createdAt ? new Date(first.createdAt).getTime() : undefined,
    diffHunk: first.diffHunk,
    ...(typeof current === "number" ? {} : { unmapped: true, previewUnavailable: true }),
    replies: parseReplies(nodes),
    ...(reactions.length > 0 ? { reactions } : {}),
  }
}

export function parseComments(threads: GhThread[]): PRComment[] {
  const items: PRComment[] = []
  for (const thread of threads) {
    const item = parseThread(thread)
    if (item) items.push(item)
  }
  return items
}

export function parseReviewers(requests: GhReviewRequest[], reviews: GhReview[]): PRReviewer[] {
  const map = new Map<string, PRReviewer>()
  for (const node of requests) {
    const user = node.requestedReviewer ?? node
    if (!user?.login) continue
    map.set(user.login, { login: user.login, avatar: user.avatarUrl, state: "pending" })
  }
  for (const node of reviews) {
    const login = node.author?.login
    const state = REVIEWER_STATE[node.state ?? ""]
    if (!login || !state) continue
    if (!map.has(login) || state !== "commented") {
      map.set(login, { login, avatar: node.author?.avatarUrl, state })
    }
  }
  return [...map.values()]
}

export function bot(author?: GhAuthor & { __typename?: string }): boolean {
  if (!author?.login) return false
  return author.__typename === "Bot" || author.login.endsWith("[bot]") || author.login === "kilo-code-bot"
}

export function threadPage(pr: GhThreadData | undefined) {
  const page = pr?.reviewThreads
  if (!oid(pr?.baseRefOid) || !oid(pr?.headRefOid)) return
  if (!page || !Array.isArray(page.nodes) || !Number.isInteger(page.totalCount)) return
  if (typeof page.pageInfo?.hasNextPage !== "boolean" || page.nodes.some((node) => typeof node?.isResolved !== "boolean"))
    return
  return { ...page, baseRefOid: pr.baseRefOid, headRefOid: pr.headRefOid, viewerDidAuthor: pr.viewerDidAuthor }
}

export function parseThreadPage(json: string) {
  const result = JSON.parse(json) as { errors?: unknown[]; data?: { repository?: { pullRequest?: GhThreadData } } }
  const page = threadPage(result.data?.repository?.pullRequest)
  if (result.errors?.length || !page) throw new Error("Invalid PR review threads response")
  return page
}

export function collectThreadIds(nodes: GhThread[], ids: Set<string>) {
  for (const node of nodes) {
    if (!node.id || ids.has(node.id)) throw new Error("Invalid PR review thread identity")
    ids.add(node.id)
  }
}

export function threadActivity(nodes: GhThread[], owned: boolean) {
  const open = nodes.filter((thread) => !thread.isResolved)
  if (!owned) return { unresolvedThreads: open.length }
  const reviewActivity = open.flatMap((thread) => {
    const last = thread.latest?.nodes?.at(-1)
    return last ? [{ id: last.id, bot: bot(last.author) }] : []
  })
  return { unresolvedThreads: open.length, reviewActivity }
}

export function commentItem(node: GhConversationComment): PRConversationComment | null {
  if (!node.id || !node.body?.trim()) return null
  const reactions = parseReactions(node.reactionGroups)
  return {
    id: node.id,
    kind: "issue",
    canEdit: node.viewerDidAuthor === true && node.viewerCanUpdate === true,
    canDelete: node.viewerDidAuthor === true && node.viewerCanDelete === true,
    author: node.author?.login ?? "unknown",
    avatar: node.author?.avatarUrl,
    body: node.body,
    createdAt: node.createdAt ? new Date(node.createdAt).getTime() : undefined,
    url: node.url,
    isBot: bot(node.author) || undefined,
    ...(reactions.length > 0 ? { reactions } : {}),
  }
}

export function reviewItem(node: GhReviewWithBody): PRConversationComment | null {
  // A review without text is still an event: an approval or a change request
  // has to show in the conversation even when the reviewer wrote nothing.
  if (!node.id) return null
  const state = REVIEWER_STATE[node.state ?? ""]
  if (!node.body?.trim() && !state) return null
  const reactions = parseReactions(node.reactionGroups)
  return {
    id: node.id,
    kind: "review",
    canEdit: false,
    canDelete: false,
    author: node.author?.login ?? "unknown",
    avatar: node.author?.avatarUrl,
    body: node.body ?? "",
    createdAt: node.submittedAt ? new Date(node.submittedAt).getTime() : undefined,
    url: node.url,
    state,
    isBot: bot(node.author) || undefined,
    ...(reactions.length > 0 ? { reactions } : {}),
  }
}

/**
 * Short, user-facing reason from a failed `gh` invocation. The raw message
 * repeats the whole command line, which is useless inside a comment card.
 */
export function ghErrorReason(message: string): string {
  const lines = message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("Command failed"))
  const last = [...lines].reverse().find((line) => !line.startsWith("query") && !line.startsWith("mutation"))
  return (last ?? message.trim()).replace(/^gh:\s*/, "").slice(0, 200)
}

/**
 * Carry review threads across a status that has none. Only the selected worktree
 * fetches comments, and that fetch can fail, so a plain replace would collapse
 * the open comment list in the panel while the user is reading it.
 */
export function mergePRStatus(prev: PRStatus | undefined, next: PRStatus): PRStatus {
  if (!prev || prev.number !== next.number || prev.url !== next.url) return next
  const current =
    prev.baseRefName === next.baseRefName && prev.baseRefOid === next.baseRefOid && prev.headRefOid === next.headRefOid
      ? prev
      : undefined
  return {
    ...next,
    viewerDidAuthor: next.viewerDidAuthor ?? prev.viewerDidAuthor,
    id: next.id ?? prev.id,
    comments: next.comments ?? current?.comments,
    unresolvedThreads: next.unresolvedThreads ?? next.comments?.unresolved ?? current?.unresolvedThreads,
    reviewActivity: next.reviewActivity ?? current?.reviewActivity,
    conversation: next.conversation ?? prev.conversation,
    conversationHasEarlier: next.conversationHasEarlier ?? prev.conversationHasEarlier,
  }
}

export function signature(pr: PRStatus): string {
  return serialize([
    pr.viewerDidAuthor,
    pr.id,
    pr.url,
    pr.number,
    pr.baseRefName,
    pr.baseRefOid ?? null,
    pr.headRefName ?? null,
    pr.headRefOid ?? null,
    pr.title,
    pr.state,
    pr.review,
    pr.merge?.mergeable,
    pr.merge?.state,
    [
      pr.checks.status,
      pr.checks.passed,
      pr.checks.total,
      pr.checks.checks.map((check) => [check.name, check.status, check.url ?? "", check.duration ?? ""]),
    ],
    pr.reviewers.map((r) => [r.login, r.state, r.avatar ?? ""]),
    pr.body ?? "",
    [
      pr.comments?.total ?? null,
      pr.comments?.unresolved ?? null,
      pr.unresolvedThreads ?? null,
      pr.reviewActivity?.map((item) => [item.id, item.bot]),
      commentsSig(pr.comments?.comments),
    ],
    pr.conversation?.map((item) =>
      isConversationComment(item)
        ? [
            item.id,
            item.author,
            item.body,
            item.state ?? "",
            item.isBot ? 1 : 0,
            item.reactions?.map((reaction) => [reaction.content, reaction.count, reaction.viewerHasReacted]) ?? [],
            item.kind,
            item.canEdit,
            item.canDelete,
          ]
        : [
            item.kind,
            item.id,
            item.createdAt ?? null,
            item.kind === "commit" ? item.sha : item.event,
            item.kind === "event" ? (item.detail ?? "") : "",
          ],
    ) ?? [],
  ])
}

/**
 * Whether a merged or closed PR belongs to this checkout. gh's finder (and the
 * batched lookup that mirrors it) returns the newest merged or closed PR of a
 * branch name, so a branch recreated with the name of an old PR branch
 * inherits that PR. Keep the PR when its head is reachable from HEAD and the
 * merge into the base is not: a recreated branch contains neither, and a branch
 * created from the base after the merge contains both.
 *
 * `merge-base --is-ancestor` is reflexive, so a worktree sitting on the PR head
 * is covered without reading HEAD. A commit that git cannot resolve is absent
 * from the local object store, so it cannot be in HEAD's history either.
 */
export async function related(pr: PRResult, git: (args: string[]) => Promise<string>): Promise<boolean> {
  if (pr.state === "open" || pr.state === "draft" || !pr.headRefOid) return true
  const contains = (oid: string) =>
    git(["merge-base", "--is-ancestor", oid, "HEAD"]).then(
      () => true,
      () => false,
    )
  if (!(await contains(pr.headRefOid))) return false
  return pr.mergeCommit === undefined || !(await contains(pr.mergeCommit))
}

export function retainPRStatus(
  prev: PRStatus | undefined,
  prevBranch: string | undefined,
  branch: string | undefined,
  next: PRStatus | null,
): boolean {
  return !next && prev !== undefined && branch !== undefined && branch === prevBranch
}

/**
 * Signature of the comment threads, for poll deduplication. Thread and
 * unresolved counts alone hide edits and new replies, which the panel renders.
 */
export function commentsSig(comments?: PRComment[]): string {
  if (!comments?.length) return ""
  return createHash("sha256")
    .update(JSON.stringify(comments ?? []))
    .digest("hex")
}
