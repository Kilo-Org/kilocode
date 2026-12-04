import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { run } from "./exec"
import { githubPullRequestRepo, githubRepoSpec } from "./github"
import type { Scope } from "./scope"

const FILE = "REVIEW.md"
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

/** Maximum byte size accepted for `REVIEW.md` (32 KiB). */
export const MAX_POLICY_BYTES = 32 * 1024
/** Matches the `read` tool's per-call line count and line length limits so a preflight-approved file is never truncated. */
export const MAX_POLICY_LINES = 2000
export const MAX_POLICY_LINE_CHARS = 2000

export type PolicySource =
  | { readonly kind: "git"; readonly revision: string }
  | { readonly kind: "local"; readonly path: string }
  | { readonly kind: "none"; readonly reason?: string }

/**
 * Resolves where the reviewer should read `REVIEW.md` from without injecting repository markdown into the user prompt:
 * - Cross-repository pull requests (explicit URL or bare number with a mismatched `GH_REPO`) fall back to `none`.
 * - With `localPolicy: true` (`--local-policy`), validates a regular, readable, non-binary, non-blank `REVIEW.md` on
 *   disk within the `read` tool's exact limits (<= 32 KiB, <= 2,000 lines, <= 2,000 chars per line).
 * - Otherwise validates a regular, non-binary, non-blank `REVIEW.md` blob <= 32 KiB at the target's trusted Git base
 *   revision (40- or 64-char SHA) so the model can read it via `git show <sha>:REVIEW.md`.
 * - Returns `{ kind: "none", reason }` when a policy file exists but fails validation so the harness can notify the user
 *   and fall back to the built-in policy.
 */
export const resolvePolicySource = Effect.fn("KiloReview.resolvePolicySource")(function* (input: {
  readonly directory: string
  readonly scope?: Scope
  readonly githubRepos?: ReadonlySet<string>
  readonly localPolicy?: boolean
  readonly ghRepo?: string
  readonly path?: string
}) {
  const ghRepo = input.ghRepo ?? process.env.GH_REPO
  if (input.scope && isCrossRepoPullRequest(input.scope, input.githubRepos ?? new Set(), ghRepo)) {
    return { kind: "none" } as PolicySource
  }
  const pathEnv = input.path ?? process.env.PATH
  return yield* Effect.promise(async (): Promise<PolicySource> => {
    if (input.localPolicy) return checkLocalPolicy(input.directory)
    return checkGitPolicy(input.directory, input.scope, pathEnv)
  })
})

function isCrossRepoPullRequest(scope: Scope, githubRepos: ReadonlySet<string>, ghRepo: string | undefined): boolean {
  if (scope.target !== "pull-request") return false
  // An inferred PR belongs to the current checkout (including fork PRs targeting an upstream base repo).
  if (scope.context?.pullRequest?.url === scope.ref) return false
  const explicit = githubPullRequestRepo(scope.ref)
  if (explicit !== undefined) return !githubRepos.has(explicit)
  if (!ghRepo?.trim()) return false
  const envRepo = githubRepoSpec(ghRepo)
  return envRepo === undefined || !githubRepos.has(envRepo)
}

async function checkLocalPolicy(directory: string): Promise<PolicySource> {
  const file = path.join(directory, FILE)
  const stat = await fs.lstat(file).catch(() => undefined)
  if (!stat) return { kind: "none" }
  if (!stat.isFile()) return skipped("REVIEW.md is not a regular file")
  if (stat.size <= 0) return { kind: "none" }
  if (stat.size > MAX_POLICY_BYTES) return skipped("REVIEW.md exceeds the 32 KiB limit")
  const handle = await fs.open(file, "r").catch(() => undefined)
  if (!handle) return skipped("REVIEW.md could not be read")
  const buffer = Buffer.alloc(MAX_POLICY_BYTES + 1)
  let total = 0
  let failed = false
  while (total < buffer.length) {
    const read = await handle.read(buffer, total, buffer.length - total, null).catch(() => undefined)
    if (!read) {
      failed = true
      break
    }
    if (read.bytesRead === 0) break
    total += read.bytesRead
  }
  await handle.close().catch(() => undefined)
  if (failed) return skipped("REVIEW.md could not be read")
  if (total === 0) return { kind: "none" }
  if (total > MAX_POLICY_BYTES) return skipped("REVIEW.md exceeds the 32 KiB limit")
  return validateLocalBuffer(buffer.subarray(0, total), file)
}

function validateLocalBuffer(data: Buffer, file: string): PolicySource {
  if (data.includes(0)) return skipped("REVIEW.md appears to be a binary file")
  const text = data.toString("utf8")
  if (!text.trim()) return { kind: "none" }
  const lines = policyLines(text)
  if (lines.length > MAX_POLICY_LINES) return skipped(`REVIEW.md exceeds ${MAX_POLICY_LINES} lines`)
  if (lines.some((line) => line.length > MAX_POLICY_LINE_CHARS)) {
    return skipped(`REVIEW.md has a line exceeding ${MAX_POLICY_LINE_CHARS} characters`)
  }
  return { kind: "local", path: file }
}

async function checkGitPolicy(
  directory: string,
  scope: Scope | undefined,
  pathEnv: string | undefined,
): Promise<PolicySource> {
  const git = (args: readonly string[], trim = true) =>
    run({ directory, path: pathEnv, command: "git", args, trim })
  const base = await trustedBaseRevision(git, scope)
  if (!base) return { kind: "none" }
  const commit = await git(["rev-parse", "--verify", `${base}^{commit}`])
  if (!commit || !OBJECT_ID.test(commit)) return { kind: "none" }
  const entry = await git(["ls-tree", commit, "--", FILE])
  const parsed = parseBlobEntry(entry)
  if (!parsed) return { kind: "none" }
  const size = Number(await git(["cat-file", "-s", parsed.object]))
  if (!Number.isFinite(size) || size <= 0) return { kind: "none" }
  if (size > MAX_POLICY_BYTES) return skipped("REVIEW.md at the base revision exceeds the 32 KiB limit")
  // Untrimmed: a trailing blank line is a physical line that `git show` prints and the shell preview counts.
  const content = await git(["cat-file", "blob", parsed.object], false)
  if (content === undefined || !content.trim()) return { kind: "none" }
  if (content.includes("\0")) return skipped("REVIEW.md at the base revision appears to be a binary file")
  if (policyLines(content).length > MAX_POLICY_LINES) {
    return skipped(`REVIEW.md at the base revision exceeds ${MAX_POLICY_LINES} lines`)
  }
  return { kind: "git", revision: commit }
}

/** Physical lines: the empty string after a final newline is not a line, but a trailing blank line is. */
function policyLines(text: string) {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === "") lines.pop()
  return lines
}

async function trustedBaseRevision(
  git: (args: readonly string[]) => Promise<string | undefined>,
  scope: Scope | undefined,
): Promise<string | undefined> {
  if (!scope) return "HEAD"
  switch (scope.target) {
    case "uncommitted":
    case "staged":
      return "HEAD"
    case "branch":
    case "worktree":
      return (await git(["merge-base", "HEAD", scope.base.ref])) ?? scope.base.ref
    case "unpushed":
      return (await git(["merge-base", "@{u}", "HEAD"])) ?? defaultBranchBase(git)
    case "commit":
      return `${scope.ref}^`
    case "pull-request":
    case "pull-request-local":
      // Explicit PR targets do not populate `pullRequest.baseRef`; use the built-in policy rather than guessing `origin/HEAD`.
      return scope.context?.pullRequest?.baseRef
    default: {
      const _: never = scope
      throw new Error(`Unhandled review target: ${JSON.stringify(_)}`)
    }
  }
}

async function defaultBranchBase(git: (args: readonly string[]) => Promise<string | undefined>) {
  const remoteHead = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
  if (!remoteHead) return undefined
  return (await git(["merge-base", remoteHead, "HEAD"])) ?? remoteHead
}

function parseBlobEntry(output: string | undefined) {
  if (!output) return undefined
  const line = output.split("\n")[0]
  const match = /^(100644|100755)\s+blob\s+([0-9a-f]+)\t/.exec(line)
  return match ? { object: match[2] } : undefined
}

function skipped(detail: string): PolicySource {
  return { kind: "none", reason: `${detail}; using the built-in review policy instead.` }
}
