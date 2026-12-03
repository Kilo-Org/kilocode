import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { run } from "./exec"
import { githubPullRequestRepo, githubRepoSpec } from "./github"
import type { Scope } from "./scope"

const FILE = "REVIEW.md"

/** Maximum byte size accepted for `REVIEW.md` (32 KiB). */
export const MAX_POLICY_BYTES = 32 * 1024

export type PolicySource =
  | { readonly kind: "git"; readonly revision: string }
  | { readonly kind: "local" }
  | { readonly kind: "none" }

/**
 * Resolves where the reviewer should read `REVIEW.md` from without injecting repository markdown into the user prompt:
 * - Cross-repository pull requests (explicit URL or bare number with a mismatched `GH_REPO`) fall back to `none`.
 * - With `localPolicy: true` (`--local-policy`), verifies a regular, readable, non-blank `REVIEW.md` <= 32 KiB on disk.
 * - Otherwise verifies a regular, non-blank `REVIEW.md` blob <= 32 KiB at the target's trusted Git base revision and
 *   returns its verified commit SHA so the model can read it via `git show <sha>:REVIEW.md`.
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
  if (!stat?.isFile() || stat.size <= 0 || stat.size > MAX_POLICY_BYTES) return { kind: "none" }
  const handle = await fs.open(file, "r").catch(() => undefined)
  if (!handle) return { kind: "none" }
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
  if (failed || total === 0 || total > MAX_POLICY_BYTES) return { kind: "none" }
  return buffer.subarray(0, total).toString("utf8").trim().length > 0 ? { kind: "local" } : { kind: "none" }
}

async function checkGitPolicy(
  directory: string,
  scope: Scope | undefined,
  pathEnv: string | undefined,
): Promise<PolicySource> {
  const git = (args: readonly string[]) => run({ directory, path: pathEnv, command: "git", args })
  const base = await trustedBaseRevision(git, scope)
  if (!base) return { kind: "none" }
  const commit = await git(["rev-parse", "--verify", `${base}^{commit}`])
  if (!commit || !/^[0-9a-f]{40}$/i.test(commit)) return { kind: "none" }
  const entry = await git(["ls-tree", commit, "--", FILE])
  const parsed = parseBlobEntry(entry)
  if (!parsed) return { kind: "none" }
  const size = Number(await git(["cat-file", "-s", parsed.object]))
  if (!Number.isFinite(size) || size <= 0 || size > MAX_POLICY_BYTES) return { kind: "none" }
  const content = await git(["cat-file", "blob", parsed.object])
  if (!content) return { kind: "none" }
  return { kind: "git", revision: commit }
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
      return scope.context?.pullRequest?.baseRef ?? defaultBranchBase(git)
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
