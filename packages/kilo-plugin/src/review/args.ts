import { Effect, Schema } from "effect"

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
    ref: Schema.String.check(Schema.isPattern(/^(?:\d+|https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\S*)$/)).annotate({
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
  guidance: Schema.String.annotate({
    description:
      'Everything else the user asked for, such as a focus area, in their words, without target words or effort flags. "" when there is none.',
  }),
})
export type Args = typeof Args.Type

/** The model request, so tests can repair arguments without a provider. */
export type Runtime = { readonly text: (prompt: string) => Effect.Effect<string, unknown> }

type ParseFailure = { readonly reason: string; readonly repair?: false }

/**
 * Reads the arguments deterministically, and asks the model to repair ambiguous input. An option-like base is rejected
 * without repair. The model's answer is decoded against `Args`; `refs` are the repository's branch names, so a token can
 * be recognized as a base ref.
 */
export const resolveArgs = Effect.fn("KiloReview.resolveArgs")(function* (
  runtime: Runtime,
  text: string,
  refs: ReadonlySet<string> = new Set(),
) {
  const parsed = parseArgs(text, refs)
  if (!("reason" in parsed)) return parsed
  // Repair must not discard a rejected explicit base and silently infer a different one.
  if (parsed.repair === false) return yield* Effect.fail(new Error(parsed.reason))
  const reply = yield* runtime.text(repairPrompt(text, parsed.reason)).pipe(
    Effect.mapError(() => new Error(parsed.reason)),
  )
  return yield* decodeReply(reply).pipe(Effect.mapError(() => new Error(parsed.reason)))
})

const decodeReply = (reply: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Args))(
    reply
      .trim()
      .replace(/^```(?:json)?\s*/, "")
      .replace(/\s*```$/, ""),
  )

// Derived from `Args`, field descriptions included, so the model is shown the same shape its reply is decoded against.
// The JSON Schema omits the commit hash pattern, which decoding still enforces; the `ref` description states it.
const SHAPE = JSON.stringify(Schema.toJsonSchemaDocument(Args).schema)

export function help() {
  const shape = JSON.parse(SHAPE) as {
    properties: { target: { anyOf: { description?: string }[] }; effort: { description: string }; guidance: { description: string } }
  }
  return [
    "Usage: /review [target] [effort] [guidance]",
    "",
    shape.properties.target.anyOf[0].description,
    "Target forms: uncommitted, staged, unpushed, worktree, branch [base], <commit hash>, <PR number>, #<PR number>, or a GitHub PR URL. A recognized branch name or base=<ref> also selects a branch review.",
    shape.properties.effort.description,
    "Effort aliases: --quick, -q, --deep, -d, --effort 1-10.",
    shape.properties.guidance.description,
    "Use --help to show this help.",
  ].join("\n")
}

function repairPrompt(text: string, reason: string) {
  return `Convert the text a user typed after the \`/review\` command into JSON arguments.

Return only one JSON object matching this JSON Schema, with no markdown fences or explanation:
${SHAPE}

The parser rejected the text because: ${reason}

User text:
${text}`
}

/**
 * Splits the text like config commands do, then reads each token. When several targets are named, the one first in
 * this order wins and the others stay guidance: worktree, staged, unpushed, uncommitted, branch, commit, pull request,
 * base ref. A later `base=<ref>` supplies a branch that otherwise has no base. An unmarked token that does not resolve
 * as a commit or ref is guidance, not a failed target.
 */
export function parseArgs(text: string, refs: ReadonlySet<string> = new Set()): Args | ParseFailure {
  const tokens = (text.match(ARGUMENT) ?? []).map((token) => token.replace(QUOTE, ""))
  const claims: Claim[] = []
  const efforts: { effort: Effort; tokens: readonly number[] }[] = []
  for (let index = 0; index < tokens.length; index++) {
    const read = readToken(tokens, index, refs)
    if ("reason" in read) return read
    if (read.kind === "effort") efforts.push({ effort: read.effort, tokens: read.tokens })
    if (read.kind === "claim") claims.push(read.claim)
    index = Math.max(index, ...(read.kind === "guidance" ? [] : read.tokens))
  }
  if (efforts.length > 1) return { reason: "Give at most one effort flag." }
  const selected = selectTarget(claims, tokens)
  const used = new Set([...selected.tokens, ...(efforts[0]?.tokens ?? [])])
  return {
    target: selected.target,
    effort: efforts[0]?.effort ?? "normal",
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
  return { target: assigned?.target ?? chosen?.target, tokens: [...(chosen?.tokens ?? []), ...(assigned?.tokens ?? [])] }
}

type Token =
  | { readonly kind: "guidance" }
  | { readonly kind: "effort"; readonly effort: Effort; readonly tokens: readonly number[] }
  | { readonly kind: "claim"; readonly claim: Claim; readonly tokens: readonly number[] }
  | ParseFailure

function readToken(tokens: readonly string[], index: number, refs: ReadonlySet<string>): Token {
  const token = tokens[index]
  const word = token.toLowerCase()
  if (token === "--effort") return effort(tokens[index + 1], [index, index + 1])
  if (QUICK.has(word)) return { kind: "effort", effort: "quick", tokens: [index] }
  if (DEEP.has(word)) return { kind: "effort", effort: "deep", tokens: [index] }
  const scope = SCOPES[word]
  if (scope) return claim({ rank: scope.rank, target: scope.target, tokens: [index] })
  if (word === "branch") {
    const base = readBase(tokens, index + 1, refs, true)
    if (base && "reason" in base) return base
    return claim({ rank: 5, target: { kind: "branch", base: base?.ref }, tokens: [index, ...(base?.tokens ?? [])] })
  }
  if (COMMIT.test(token)) return claim({ rank: 6, target: { kind: "commit", ref: token }, tokens: [index] })
  if (index === 0 && PULL_REQUEST.test(token)) {
    return claim({ rank: 7, target: { kind: "pull-request", ref: token.replace(/^#/, "") }, tokens: [index] })
  }
  const base = readBase(tokens, index, refs, false)
  if (base && "reason" in base) return base
  if (base) return claim({ rank: 8, target: { kind: "branch", base: base.ref }, tokens: base.tokens })
  if (token.startsWith("-")) return { reason: `Unknown option \`${token}\`.` }
  return { kind: "guidance" }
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
  const invalid = { reason: "A base ref cannot start with `-`.", repair: false as const }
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

function effort(value: string | undefined, tokens: readonly number[]): Token {
  const level = Number(value)
  if (!Number.isInteger(level) || level < 1 || level > 10) return { reason: "`--effort` takes a number from 1 to 10." }
  if (level <= 3) return { kind: "effort", effort: "quick", tokens }
  if (level >= 8) return { kind: "effort", effort: "deep", tokens }
  return { kind: "effort", effort: "normal", tokens }
}

const SCOPES: Record<string, { rank: number; target: Target } | undefined> = {
  worktree: { rank: 1, target: { kind: "worktree" } },
  staged: { rank: 2, target: { kind: "staged" } },
  unpushed: { rank: 3, target: { kind: "unpushed" } },
  commits: { rank: 3, target: { kind: "unpushed" } },
  uncommitted: { rank: 4, target: { kind: "uncommitted" } },
}
const BASE_WORDS = new Set(["base", "against", "vs"])
const BASE_ASSIGNMENT = /^base=(.+)$/i
const ARGUMENT = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const QUOTE = /^["']|["']$/g
const QUICK = new Set(["quick", "--quick", "-q"])
const DEEP = new Set(["deep", "--deep", "-d"])
const COMMIT = /^[0-9a-f]{7,40}$/i
// A short number (a 7+ digit token reads as a commit hash), `#123`, or a GitHub pull request URL.
const PULL_REQUEST = /^(?:#?\d{1,6}|https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\S*)$/
