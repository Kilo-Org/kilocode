import util from "node:util"
import { Model } from "@opencode/schema/model"
import { Cause, Exit, Schema, SchemaIssue } from "effect"
import { MAX_REVIEW_PARALLELISM, MIN_REVIEW_PARALLELISM, parseModelRef, parseParallelismFlag } from "./settings"

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i
const GITHUB_PR_PATTERN = /^(?:#?[1-9]\d*|https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\S*)$/
const OTHER_HOST_PR_PATTERN = /^https?:\/\/[^/\s]+\/.+?\/(?:pull|pulls|pull-requests|merge_requests)\/\d+/i
const EFFORT_PATTERN = /^\d+$/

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
    ref: Schema.String.check(Schema.isPattern(COMMIT_PATTERN)).annotate({
      description: "The commit's 7-40 character hexadecimal hash.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("pull-request"),
    ref: Schema.String.check(
      Schema.isPattern(/^(?:[1-9]\d*|https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\S*)$/),
    ).annotate({
      description: "The pull request number without `#`, or its GitHub URL.",
    }),
  }),
]).annotate({
  identifier: "KiloReview.Target",
  description:
    'What to review. Omit to infer from repository state: "uncommitted", "staged", "unpushed", "branch", "worktree", "commit", or "pull-request".',
})
export type Target = typeof Target.Type

export const Effort = Schema.Literals(["quick", "normal", "deep"]).annotate({
  identifier: "KiloReview.Effort",
  description: '"quick" for a fast or light review, "deep" for a thorough one, otherwise "normal".',
})
export type Effort = typeof Effort.Type

/** Validated arguments for a single `/review` execution. */
export const Args = Schema.Struct({
  target: Schema.optional(Target),
  effort: Effort,
  parallelism: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: MIN_REVIEW_PARALLELISM, maximum: MAX_REVIEW_PARALLELISM })).annotate({
      description: `Maximum review sub-agents to run in parallel (${MIN_REVIEW_PARALLELISM}-${MAX_REVIEW_PARALLELISM}) for this run.`,
    }),
  ),
  model: Schema.optional(Model.Ref),
  variant: Schema.optional(Model.VariantID),
  inheritModel: Schema.optional(Schema.Boolean),
  guidance: Schema.String.annotate({
    description: 'Focus instructions supplied via `--attn`. "" when there is none.',
  }),
}).annotate({ identifier: "KiloReview.Args" })
export type Args = typeof Args.Type

export const ReviewCommand = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("help") }),
  Schema.Struct({ kind: Schema.Literal("cancel") }),
  Schema.Struct({ kind: Schema.Literal("run"), args: Args }),
]).annotate({ identifier: "KiloReview.Command" })
export type ReviewCommand = typeof ReviewCommand.Type

const BaseFlag = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const trimmed = value.trim()
    if (!trimmed) return "`--base` requires a non-empty ref."
    if (trimmed.startsWith("-")) return "A base ref cannot start with `-`."
    return undefined
  }),
)

const CommitFlag = Schema.String.check(
  Schema.makeFilter((value: string) =>
    COMMIT_PATTERN.test(value.trim()) ? undefined : "`--commit` takes a 7-40 character hexadecimal commit hash.",
  ),
)

const PullRequestFlag = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const trimmed = value.trim()
    if (GITHUB_PR_PATTERN.test(trimmed)) return undefined
    if (OTHER_HOST_PR_PATTERN.test(trimmed)) return "Only github.com pull request URLs are supported."
    return "`--pr` takes a pull request number or github.com pull request URL."
  }),
)

const EffortFlag = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const trimmed = value.trim()
    const level = EFFORT_PATTERN.test(trimmed) ? Number(trimmed) : Number.NaN
    return Number.isInteger(level) && level >= 1 && level <= 10
      ? undefined
      : "`--effort` takes a number from 1 to 10."
  }),
)

const ParallelismFlag = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const parsed = parseParallelismFlag(value)
    return parsed.kind === "set"
      ? undefined
      : `\`--parallelism\` takes a whole number from ${MIN_REVIEW_PARALLELISM} to ${MAX_REVIEW_PARALLELISM}.`
  }),
)

const ModelOptionFlag = Schema.String.check(
  Schema.makeFilter((value: string) =>
    parseModelRef(value) ? undefined : "`--model` takes `<provider>/<model>` or `<provider>/<model>#<variant>`.",
  ),
)

const VariantOptionFlag = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const trimmed = value.trim()
    if (!trimmed || /\s/.test(trimmed) || trimmed.includes("#") || trimmed.includes("/")) {
      return "`--variant` requires a non-empty variant name without whitespace."
    }
    return undefined
  }),
)

const AttnFlag = Schema.String.check(
  Schema.makeFilter((value: string) => (value.trim() ? undefined : "`--attn` requires a non-empty prompt.")),
)

/** Explicit schema for the raw options object produced by `node:util` `parseArgs`. */
export const CliFlags = Schema.Struct({
  help: Schema.optional(Schema.Boolean),
  cancel: Schema.optional(Schema.Boolean),
  uncommitted: Schema.optional(Schema.Boolean),
  staged: Schema.optional(Schema.Boolean),
  unpushed: Schema.optional(Schema.Boolean),
  worktree: Schema.optional(Schema.Boolean),
  branch: Schema.optional(Schema.Boolean),
  base: Schema.optional(BaseFlag),
  commit: Schema.optional(CommitFlag),
  pr: Schema.optional(PullRequestFlag),
  quick: Schema.optional(Schema.Boolean),
  deep: Schema.optional(Schema.Boolean),
  effort: Schema.optional(EffortFlag),
  model: Schema.optional(ModelOptionFlag),
  variant: Schema.optional(VariantOptionFlag),
  "inherit-model": Schema.optional(Schema.Boolean),
  parallelism: Schema.optional(ParallelismFlag),
  attn: Schema.optional(Schema.Array(AttnFlag)),
})
  .check(Schema.makeFilter(validateFlagCombinations))
  .annotate({ identifier: "KiloReview.CliFlags" })
export type CliFlags = typeof CliFlags.Type

const PARSE_OPTIONS = {
  help: { type: "boolean" },
  cancel: { type: "boolean" },
  uncommitted: { type: "boolean" },
  staged: { type: "boolean" },
  unpushed: { type: "boolean" },
  worktree: { type: "boolean" },
  branch: { type: "boolean" },
  base: { type: "string" },
  commit: { type: "string" },
  pr: { type: "string" },
  quick: { type: "boolean" },
  deep: { type: "boolean" },
  effort: { type: "string" },
  model: { type: "string" },
  variant: { type: "string" },
  "inherit-model": { type: "boolean" },
  parallelism: { type: "string" },
  attn: { type: "string", multiple: true },
} as const

const REPEATABLE_OPTIONS = new Set<string>(["attn"])
const decodeCliFlags = Schema.decodeUnknownExit(CliFlags)
const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1()

export function help() {
  return `Usage: /review [options]

Review code changes. With no target flag, picks one from the repository state.
All options must use double-dash (\`--flag\`) syntax.

Targets (at most one):
  --uncommitted                    working tree changes, staged and unstaged
  --staged                         staged changes only
  --unpushed                       local commits not yet pushed upstream
  --worktree                       this Agent Manager worktree against its parent branch
  --branch                         all changes on this branch since its base
  --base <ref>                     compare branch against <ref> (implies --branch)
  --commit <hash>                  a single commit (7-40 hex characters)
  --pr <number | #number | url>    a GitHub pull request by number or URL

Effort (at most one):
  --quick                          fast, lighter review (no sub-agents)
  --deep                           thorough review (one sub-agent per track)
  --effort <1-10>                  1-3 quick, 4-7 normal, 8-10 deep (default: normal)

Execution overrides (for this run only):
  --model <provider/model[#var]>   override sub-agent model (and optional #variant)
  --variant <name>                 override sub-agent reasoning variant
  --inherit-model                  use the top-level session's model and variant for all sub-agents
  --parallelism <${MIN_REVIEW_PARALLELISM}-${MAX_REVIEW_PARALLELISM}>              max parallel review sub-agents for this run

Guidance:
  --attn "<prompt>"                focus instructions for the reviewer (repeatable)

Actions:
  --cancel                         cancel an in-progress review for this session
  --help                           show this help text

Examples:
  /review
  /review --staged --quick
  /review --base main --parallelism 4 --attn "focus on error handling"
  /review --pr 1234 --deep --inherit-model
  /review --branch --model anthropic/claude-sonnet-4#high
  /review --cancel
  /review --help`
}

/**
 * Parses `/review` CLI arguments strictly using `node:util` `parseArgs` and validates against `CliFlags`.
 * Rejects bare words, free text, single-dash options, unknown flags, duplicates, and conflicting flags.
 */
export function parseCommand(text: string): ReviewCommand | { readonly reason: string } {
  const argv = tokenizeArgs(text)
  if ("reason" in argv) return argv
  const parsed = parseCliTokens(argv)
  if ("reason" in parsed) return parsed
  if (parsed.values.help === true) return { kind: "help" }
  const decoded = decodeCliFlags(parsed.values)
  if (Exit.isFailure(decoded)) {
    const error = Cause.squash(decoded.cause)
    const message =
      error instanceof Schema.SchemaError
        ? formatIssue(error.issue)
            .issues.flatMap((issue) => (issue.message ? [issue.message] : []))
            .join(" ")
        : ""
    return { reason: message || "Invalid `/review` arguments. Use `--help` for usage." }
  }
  return toReviewCommand(decoded.value)
}

/** Splits a raw command string into shell-like tokens supporting double quotes, single quotes, and escapes. */
export function tokenizeArgs(text: string): readonly string[] | { readonly reason: string } {
  const tokens: string[] = []
  let current = ""
  let hasToken = false
  let quote: '"' | "'" | undefined
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quote === "'") {
      if (ch === "'") {
        quote = undefined
        continue
      }
      current += ch
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = undefined
        continue
      }
      if (ch === "\\" && i + 1 < text.length && (text[i + 1] === '"' || text[i + 1] === "\\")) {
        current += text[++i]!
        continue
      }
      current += ch
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ""
        hasToken = false
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === "\\") {
      if (i + 1 >= text.length) return { reason: "Incomplete escape sequence at end of `/review` arguments." }
      current += text[++i]!
      hasToken = true
      continue
    }
    current += ch
    hasToken = true
  }
  if (quote !== undefined) return { reason: "Unclosed quote in `/review` arguments." }
  if (hasToken) tokens.push(current)
  return tokens
}

function parseCliTokens(
  argv: readonly string[],
): { readonly values: Record<string, unknown> } | { readonly reason: string } {
  try {
    const result = util.parseArgs({
      args: [...argv],
      options: PARSE_OPTIONS,
      strict: true,
      allowPositionals: false,
      allowNegative: false,
      tokens: true,
    })
    const tokenError = checkParsedTokens(result.tokens)
    if (tokenError) return { reason: tokenError }
    return { values: result.values }
  } catch (error) {
    return { reason: formatParseArgsError(error) }
  }
}

function checkParsedTokens(
  tokens: ReadonlyArray<{ readonly kind: string; readonly name?: string }>,
): string | undefined {
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind === "option-terminator") {
      return "Unexpected `--` option terminator. Use `--help` to see supported `/review` flags."
    }
    if (token.kind !== "option" || !token.name) continue
    if (!REPEATABLE_OPTIONS.has(token.name) && seen.has(token.name)) {
      return `Option \`--${token.name}\` may only be specified once.`
    }
    seen.add(token.name)
  }
  return undefined
}

function formatParseArgsError(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : ""
  const message = error instanceof Error ? error.message : String(error)
  if (code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") {
    return `${message}. All \`/review\` options must use \`--flag\` syntax (use \`--attn "..."\` for guidance, or \`--help\` for usage).`
  }
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    return `${message}. Use \`--help\` to see supported \`/review\` flags.`
  }
  return message
}

function validateFlagCombinations(flags: {
  readonly help?: boolean
  readonly cancel?: boolean
  readonly uncommitted?: boolean
  readonly staged?: boolean
  readonly unpushed?: boolean
  readonly worktree?: boolean
  readonly branch?: boolean
  readonly base?: string
  readonly commit?: string
  readonly pr?: string
  readonly quick?: boolean
  readonly deep?: boolean
  readonly effort?: string
  readonly model?: string
  readonly variant?: string
  readonly "inherit-model"?: boolean
  readonly parallelism?: string
  readonly attn?: readonly string[]
}): string | undefined {
  if (flags.cancel) {
    const others = Object.entries(flags).filter(([key, value]) => key !== "cancel" && value !== undefined)
    if (others.length > 0) return "`--cancel` cannot be combined with other options."
    return undefined
  }
  const targetError = checkTargetConflict(flags)
  if (targetError) return targetError
  const efforts = [
    flags.quick === true && "--quick",
    flags.deep === true && "--deep",
    flags.effort !== undefined && "--effort",
  ].filter((name): name is string => typeof name === "string")
  if (efforts.length > 1) return "Specify only one effort option (`--quick`, `--deep`, or `--effort`)."
  if (flags.model !== undefined && flags["inherit-model"]) {
    return "`--model` and `--inherit-model` cannot be used together."
  }
  if (flags.model !== undefined && flags.variant !== undefined) {
    const parsed = parseModelRef(flags.model)
    if (parsed?.variant !== undefined) {
      return "Specify a variant with either `--model <provider>/<model>#<variant>` or `--variant <variant>`, not both."
    }
  }
  return undefined
}

function checkTargetConflict(flags: {
  readonly uncommitted?: boolean
  readonly staged?: boolean
  readonly unpushed?: boolean
  readonly worktree?: boolean
  readonly branch?: boolean
  readonly base?: string
  readonly commit?: string
  readonly pr?: string
}): string | undefined {
  const active: string[] = []
  if (flags.uncommitted) active.push("--uncommitted")
  if (flags.staged) active.push("--staged")
  if (flags.unpushed) active.push("--unpushed")
  if (flags.worktree) active.push("--worktree")
  if (flags.branch || flags.base !== undefined) active.push(flags.branch ? "--branch" : "--base")
  if (flags.commit !== undefined) active.push("--commit")
  if (flags.pr !== undefined) active.push("--pr")
  if (active.length > 1) return `Only one review target may be specified (got ${active.join(", ")}).`
  return undefined
}

function toReviewCommand(flags: CliFlags): ReviewCommand {
  if (flags.help) return { kind: "help" }
  if (flags.cancel) return { kind: "cancel" }
  const target = resolveTarget(flags)
  const effort = resolveEffort(flags)
  const parallelism = flags.parallelism !== undefined ? Number(flags.parallelism.trim()) : undefined
  const model = resolveModelFlag(flags)
  const variant =
    flags.model === undefined && flags.variant !== undefined
      ? Model.VariantID.make(flags.variant.trim())
      : undefined
  const guidance = flags.attn ? flags.attn.map((item) => item.trim()).join("\n") : ""
  return {
    kind: "run",
    args: {
      ...(target !== undefined ? { target } : {}),
      effort,
      ...(parallelism !== undefined ? { parallelism } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(variant !== undefined ? { variant } : {}),
      ...(flags["inherit-model"] ? { inheritModel: true } : {}),
      guidance,
    },
  }
}

function resolveTarget(flags: CliFlags): Target | undefined {
  if (flags.uncommitted) return { kind: "uncommitted" }
  if (flags.staged) return { kind: "staged" }
  if (flags.unpushed) return { kind: "unpushed" }
  if (flags.worktree) return { kind: "worktree" }
  if (flags.branch || flags.base !== undefined) {
    return flags.base !== undefined ? { kind: "branch", base: flags.base.trim() } : { kind: "branch" }
  }
  if (flags.commit !== undefined) return { kind: "commit", ref: flags.commit.trim() }
  if (flags.pr !== undefined) return { kind: "pull-request", ref: flags.pr.trim().replace(/^#/, "") }
  return undefined
}

function resolveEffort(flags: CliFlags): Effort {
  if (flags.quick) return "quick"
  if (flags.deep) return "deep"
  if (flags.effort === undefined) return "normal"
  const level = Number(flags.effort.trim())
  if (level <= 3) return "quick"
  if (level >= 8) return "deep"
  return "normal"
}

function resolveModelFlag(flags: CliFlags): Model.Ref | undefined {
  if (flags.model === undefined) return undefined
  const parsed = parseModelRef(flags.model)
  if (!parsed) return undefined
  if (flags.variant === undefined) return parsed
  return Model.Ref.make({
    providerID: parsed.providerID,
    id: parsed.id,
    variant: Model.VariantID.make(flags.variant.trim()),
  })
}
