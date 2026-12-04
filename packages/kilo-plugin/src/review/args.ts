import { Schema } from "effect"
import { MAX_REVIEW_PARALLELISM, MIN_REVIEW_PARALLELISM } from "./settings"

/** The review target a user can name. Absent means the harness infers it from the repository. */
export const Target = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["uncommitted", "staged", "unpushed", "worktree"]) }),
  Schema.Struct({
    kind: Schema.Literal("branch"),
    base: Schema.optional(
      Schema.String.annotate({ description: "The base ref to compare against, only when the user names one." }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("commit"),
    ref: Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,40}$/i)).annotate({
      description: "The commit's 7-40 character hexadecimal hash.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("pull-request"),
    ref: Schema.String.check(
      Schema.isPattern(/^(?:\d+|https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\S*)$/),
    ).annotate({
      description: "The pull request number without `#`, or its GitHub URL.",
    }),
  }),
]).annotate({
  description:
    'What to review. Omit it unless the user clearly names one: "uncommitted" is the working tree, "staged" is only the staged changes, "unpushed" is local commits not yet pushed to upstream, "branch" is every change on the current branch since its base, "worktree" is every change in the current Agent Manager worktree against its recorded parent branch, "commit" is one commit, "pull-request" is a GitHub pull request.',
})
export type Target = typeof Target.Type

export const Effort = Schema.Literals(["quick", "normal", "deep"]).annotate({
  description: '"quick" for a fast or light review, "deep" for a thorough one, otherwise "normal".',
})
export type Effort = typeof Effort.Type

/** What the user asked of `/review`, read from the text typed after the command. */
export const Args = Schema.Struct({
  target: Schema.optional(Target),
  effort: Effort,
  parallelism: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: MIN_REVIEW_PARALLELISM, maximum: MAX_REVIEW_PARALLELISM })).annotate({
      description: `Maximum review sub-agents to run in parallel (${MIN_REVIEW_PARALLELISM}-${MAX_REVIEW_PARALLELISM}) for this run.`,
    }),
  ),
  guidance: Schema.String.annotate({
    description:
      'Everything else the user asked for, such as a focus area, in their words, without target words or effort flags. "" when there is none.',
  }),
})
export type Args = typeof Args.Type

/** True when the user asked `/review` to cancel an in-progress review. */
export function isCancelArgs(text: string): boolean {
  const token = text.trim().toLowerCase()
  return token === "cancel" || token === "--cancel"
}

// User-facing; the schema descriptions above document the parsed shape.
export function help() {
  return `Usage: /review [target] [effort] [options] [guidance...]

Review code changes. With no target, picks one from the repository state.

Targets:
  uncommitted          working tree changes, staged and unstaged
  staged               staged changes only
  unpushed             local commits not yet pushed upstream
  branch [branch-or-hash]  all changes on this branch since its base
  worktree             this Agent Manager worktree against its parent branch
  <hash>               a single commit (7-40 hex characters)
  <n> | #<n> | <url>   a GitHub pull request by number or URL

  A base can also be given as base=<ref>, against <branch-or-hash>,
  vs <branch-or-hash>, or just a branch name. After branch, against
  and vs accept any ref.

Effort:
  -q, --quick          fast, lighter review
  -d, --deep           thorough review
  --effort <1-10>      1-3 quick, 4-7 normal, 8-10 deep (default: normal)

Options:
  --parallelism <${MIN_REVIEW_PARALLELISM}-${MAX_REVIEW_PARALLELISM}>  max parallel review sub-agents for this run
  cancel, --cancel     cancel an in-progress review for this session

Guidance:
  Any other text is passed to the reviewer as focus instructions.

Examples:
  /review
  /review staged --quick
  /review branch main --parallelism 4 focus on error handling
  /review #1234 --deep
  /review cancel
  /review --help`
}

/**
 * Splits the text like config commands do, then reads each token. When several targets are named, the one first in
 * this order wins and the others stay guidance: worktree, staged, unpushed, uncommitted, branch, commit, pull request,
 * base ref. A later `base=<ref>` supplies a branch that otherwise has no base. An unmarked token that does not resolve
 * as a commit or ref is guidance, not a failed target.
 */
export function parseArgs(text: string, refs: ReadonlySet<string> = new Set()): Args | { readonly reason: string } {
  const tokens = (text.match(ARGUMENT) ?? []).map((token) => token.replace(QUOTE, ""))
  const claims: Claim[] = []
  const efforts: { effort: Effort; tokens: readonly number[] }[] = []
  const parallelisms: { value: number; tokens: readonly number[] }[] = []
  for (let index = 0; index < tokens.length; index++) {
    const read = readToken(tokens, index, refs)
    if ("reason" in read) return read
    if (read.kind === "effort") efforts.push({ effort: read.effort, tokens: read.tokens })
    if (read.kind === "parallelism") parallelisms.push({ value: read.value, tokens: read.tokens })
    if (read.kind === "claim") claims.push(read.claim)
    index = Math.max(index, ...(read.kind === "guidance" ? [] : read.tokens))
  }
  // The first effort / parallelism flag wins; later ones stay guidance.
  const selected = selectTarget(claims, tokens)
  const used = new Set([...selected.tokens, ...(efforts[0]?.tokens ?? []), ...(parallelisms[0]?.tokens ?? [])])
  return {
    target: selected.target,
    effort: efforts[0]?.effort ?? "normal",
    ...(parallelisms[0] !== undefined ? { parallelism: parallelisms[0].value } : {}),
    guidance: tokens.filter((_, index) => !used.has(index)).join(" "),
  }
}

type Claim = { readonly rank: number; readonly target: Target; readonly tokens: readonly number[] }

function selectTarget(claims: readonly Claim[], tokens: readonly string[]) {
  const chosen = claims.toSorted((a, b) => a.rank - b.rank)[0]
  const assigned =
    chosen?.target.kind === "branch" && chosen.target.base === undefined
      ? claims.find(
          (candidate) =>
            candidate.rank === 8 &&
            candidate.tokens[0] > chosen.tokens[0] &&
            BASE_ASSIGNMENT.test(tokens[candidate.tokens[0]]),
        )
      : undefined
  return {
    target: assigned?.target ?? chosen?.target,
    tokens: [...(chosen?.tokens ?? []), ...(assigned?.tokens ?? [])],
  }
}

type Token =
  | { readonly kind: "guidance" }
  | { readonly kind: "effort"; readonly effort: Effort; readonly tokens: readonly number[] }
  | { readonly kind: "parallelism"; readonly value: number; readonly tokens: readonly number[] }
  | { readonly kind: "claim"; readonly claim: Claim; readonly tokens: readonly number[] }

function readToken(
  tokens: readonly string[],
  index: number,
  refs: ReadonlySet<string>,
): Token | { readonly reason: string } {
  const token = tokens[index]
  const word = token.toLowerCase()
  if (token === "--effort") return effort(tokens[index + 1], [index, index + 1])
  if (word === "--parallelism") return parallelism(tokens[index + 1], [index, index + 1])
  const assignedParallelism = PARALLELISM_ASSIGNMENT.exec(token)?.[1]
  if (assignedParallelism !== undefined) return parallelism(assignedParallelism, [index])
  if (QUICK.has(word)) return { kind: "effort", effort: "quick", tokens: [index] }
  if (DEEP.has(word)) return { kind: "effort", effort: "deep", tokens: [index] }
  // Own keys only: guidance like "constructor" must not match an inherited `Object.prototype` member.
  const scope = Object.hasOwn(SCOPES, word) ? SCOPES[word] : undefined
  if (scope) return claim({ rank: scope.rank, target: scope.target, tokens: [index] })
  if (word === "branch") {
    const base = readBase(tokens, index + 1, refs, true)
    if (base && "reason" in base) return base
    return claim({ rank: 5, target: { kind: "branch", base: base?.ref }, tokens: [index, ...(base?.tokens ?? [])] })
  }
  if (COMMIT.test(token)) return claim({ rank: 6, target: { kind: "commit", ref: token }, tokens: [index] })
  const pr = readPullRequest(tokens, index)
  if (pr) return pr
  const base = readBase(tokens, index, refs, false)
  if (base && "reason" in base) return base
  if (base) return claim({ rank: 8, target: { kind: "branch", base: base.ref }, tokens: base.tokens })
  return { kind: "guidance" }
}

/** `pull-request <ref>`, `pr <ref>`, a leading number or `#number`, or a github.com PR URL. */
function readPullRequest(tokens: readonly string[], index: number): Token | { readonly reason: string } | undefined {
  const token = tokens[index]
  const word = token.toLowerCase()
  const next = tokens[index + 1]
  if (word === "pull-request" || word === "pr") {
    if (next !== undefined && PULL_REQUEST.test(next))
      return claim({ rank: 7, target: { kind: "pull-request", ref: next.replace(/^#/, "") }, tokens: [index, index + 1] })
    // A bare target word in prose is guidance, so `pull-request` only fails where the user meant it as the target.
    if (index === 0 && word === "pull-request")
      return { reason: "`pull-request` takes a pull request number or GitHub URL." }
  }
  if (index === 0 && PULL_REQUEST.test(token)) {
    return claim({ rank: 7, target: { kind: "pull-request", ref: token.replace(/^#/, "") }, tokens: [index] })
  }
  // A PR URL on another host must not fall through to guidance and silently review something else. A supported
  // GitHub URL anywhere else in the input is guidance, so it is exempt here rather than reported as another host.
  if (OTHER_HOST_PR.test(token) && !PULL_REQUEST.test(token))
    return { reason: "Only github.com pull request URLs are supported." }
}

function claim(input: Claim): Token {
  return { kind: "claim", claim: input, tokens: input.tokens }
}

/**
 * A base named with `base=<ref>`, `base <ref>`, `against <ref>`, `vs <ref>` or `compare to <ref>`, or a bare ref.
 * Assignments and qualified refs after `branch` are kept for the diff to validate. Other refs must resolve so they can
 * be distinguished from guidance.
 */
function readBase(tokens: readonly string[], index: number, refs: ReadonlySet<string>, afterBranch: boolean) {
  const token = tokens[index]
  if (token === undefined) return
  const eligible = (ref: string | undefined): ref is string => !!ref && !ref.startsWith("-")
  const resolves = (ref: string | undefined) => eligible(ref) && (refs.has(ref) || COMMIT.test(ref))
  const assigned = BASE_ASSIGNMENT.exec(token)?.[1]
  const invalid = { reason: "A base ref cannot start with `-`." }
  if (assigned) return assigned.startsWith("-") ? invalid : { ref: assigned, tokens: [index] }
  const word = token.toLowerCase()
  const offset = BASE_WORDS.has(word) ? 1 : word === "compare" && tokens[index + 1]?.toLowerCase() === "to" ? 2 : 0
  if (offset) {
    const ref = tokens[index + offset]
    if (afterBranch && ref?.startsWith("-")) return invalid
    if (eligible(ref) && (afterBranch || resolves(ref))) {
      return { ref, tokens: offset === 1 ? [index, index + 1] : [index, index + 1, index + 2] }
    }
  }
  // A bare ref names a base after `branch`, or on its own; a commit-shaped token on its own is a commit target instead.
  if (resolves(token) && (afterBranch || refs.has(token))) return { ref: token, tokens: [index] }
}

function effort(value: string | undefined, tokens: readonly number[]): Token | { readonly reason: string } {
  const level = Number(value)
  if (!Number.isInteger(level) || level < 1 || level > 10) return { reason: "`--effort` takes a number from 1 to 10." }
  if (level <= 3) return { kind: "effort", effort: "quick", tokens }
  if (level >= 8) return { kind: "effort", effort: "deep", tokens }
  return { kind: "effort", effort: "normal", tokens }
}

function parallelism(value: string | undefined, tokens: readonly number[]): Token | { readonly reason: string } {
  const parsed = value !== undefined && /^\d+$/.test(value) ? Number(value) : Number.NaN
  if (!Number.isInteger(parsed) || parsed < MIN_REVIEW_PARALLELISM || parsed > MAX_REVIEW_PARALLELISM) {
    return { reason: `\`--parallelism\` takes a whole number from ${MIN_REVIEW_PARALLELISM} to ${MAX_REVIEW_PARALLELISM}.` }
  }
  return { kind: "parallelism", value: parsed, tokens }
}

const PARALLELISM_ASSIGNMENT = /^--parallelism=(.*)$/i

const SCOPES: Record<string, { rank: number; target: Target } | undefined> = {
  worktree: { rank: 1, target: { kind: "worktree" } },
  staged: { rank: 2, target: { kind: "staged" } },
  unpushed: { rank: 3, target: { kind: "unpushed" } },
  commits: { rank: 3, target: { kind: "unpushed" } },
  uncommitted: { rank: 4, target: { kind: "uncommitted" } },
}
// The PR segment sits anywhere after the host: GitLab nests it under `group/project/-/`, Bitbucket spells it
// `pull-requests`. GitHub's own URLs are matched by `PULL_REQUEST` and exempted at the call site.
const OTHER_HOST_PR = /^https?:\/\/[^/\s]+\/.+?\/(?:pull|pulls|pull-requests|merge_requests)\/\d+/i
const BASE_WORDS = new Set(["base", "against", "vs"])
const BASE_ASSIGNMENT = /^base=(.+)$/i
const ARGUMENT = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const QUOTE = /^["']|["']$/g
const QUICK = new Set(["quick", "--quick", "-q"])
const DEEP = new Set(["deep", "--deep", "-d"])
const COMMIT = /^[0-9a-f]{7,40}$/i
// A short number (a 7+ digit token reads as a commit hash), `#123`, or a GitHub pull request URL.
const PULL_REQUEST = /^(?:#?\d{1,6}|https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\S*)$/
