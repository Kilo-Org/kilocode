import fs from "node:fs/promises"
import path from "node:path"
import { containsDirectory } from "@opencode/util/path"
import { Effect } from "effect"
import { run, runRaw } from "./exec"
import { githubPullRequestRepo } from "./github"
import type { Scope } from "./scope"

const FILE = "REVIEW.md"
const MAX_SYMLINK_HOPS = 5
const MAX_SYMLINK_BYTES = 4096

/** Maximum raw byte size and escaped prompt character length accepted for `REVIEW.md` (32 KiB). */
export const MAX_POLICY_BYTES = 32 * 1024

export type PolicyResult =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "none" }
  | { readonly kind: "too-large" }

/**
 * Resolves the repository's review policy (`REVIEW.md` at the worktree root) for a review target:
 * - Cross-repository pull request URLs fall back to the built-in policy (`none`).
 * - When `REVIEW.md` (or its symlink target) is modified in the reviewed target, reads the policy from the target's
 *   Git base revision so reviewed changes cannot rewrite their own review rules.
 * - Otherwise reads the live `REVIEW.md` from disk (regular files, or symlinks resolving to a Git-tracked regular
 *   file inside the checkout).
 * - Bounds both the disk/blob read and the escaped prompt length to `MAX_POLICY_BYTES`.
 */
export const readPolicyText = Effect.fn("KiloReview.readPolicyText")(function* (input: {
  readonly directory: string
  readonly scope?: Scope
  readonly githubRepos?: ReadonlySet<string>
  readonly path?: string
}) {
  if (input.scope && isCrossRepoPullRequest(input.scope, input.githubRepos ?? new Set())) {
    return { kind: "none" } as PolicyResult
  }
  const pathEnv = input.path ?? process.env.PATH
  return yield* Effect.promise(async (): Promise<PolicyResult> => {
    if (input.scope) {
      const paths = await livePolicyPaths(input.directory)
      const diff = await baseRevisionIfModified(input.directory, input.scope, paths, pathEnv)
      if (diff.modified) {
        return diff.base ? readFromGit(input.directory, diff.base, pathEnv) : { kind: "none" }
      }
    }
    return readFromDisk(input.directory, pathEnv)
  })
})

function isCrossRepoPullRequest(scope: Scope, githubRepos: ReadonlySet<string>): boolean {
  if (scope.target !== "pull-request") return false
  // An inferred PR belongs to the current checkout (including fork PRs targeting an upstream base repo).
  if (scope.context?.pullRequest?.url === scope.ref) return false
  const repo = githubPullRequestRepo(scope.ref)
  return repo !== undefined && !githubRepos.has(repo)
}

async function livePolicyPaths(directory: string): Promise<readonly string[]> {
  const file = path.join(directory, FILE)
  const stat = await fs.lstat(file).catch(() => undefined)
  if (!stat?.isSymbolicLink()) return [FILE]
  const [target, root] = await Promise.all([
    fs.realpath(file).catch(() => undefined),
    fs.realpath(directory).catch(() => undefined),
  ])
  if (target === undefined || root === undefined || !containsDirectory(root, target)) return [FILE]
  const relative = path.relative(root, target).split(path.sep).join("/")
  return relative && relative !== FILE ? [FILE, relative] : [FILE]
}

type GitRunner = {
  readonly raw: (args: readonly string[]) => Promise<string | undefined>
  readonly trimmed: (args: readonly string[]) => Promise<string | undefined>
}

async function baseRevisionIfModified(
  directory: string,
  scope: Scope,
  paths: readonly string[],
  pathEnv: string | undefined,
): Promise<{ readonly modified: boolean; readonly base?: string }> {
  const git: GitRunner = {
    raw: (args) => runRaw({ directory, path: pathEnv, command: "git", args }),
    trimmed: (args) => run({ directory, path: pathEnv, command: "git", args }),
  }

  switch (scope.target) {
    case "uncommitted":
      return modifiedBase(await git.raw(["status", "--porcelain", "-z", "--", ...paths]), "HEAD")
    case "staged":
      return modifiedBase(await git.raw(["diff", "--cached", "--name-only", "-z", "--", ...paths]), "HEAD")
    case "branch":
    case "worktree":
      return branchBaseIfModified(git, scope.base.ref, paths)
    case "unpushed":
      return unpushedBaseIfModified(git, paths)
    case "commit":
      return modifiedBase(
        await git.raw(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", scope.ref, "--", ...paths]),
        `${scope.ref}^`,
      )
    case "pull-request":
    case "pull-request-local":
      return pullRequestBaseIfModified(git, scope, paths)
    default: {
      const _: never = scope
      throw new Error(`Unhandled review target: ${JSON.stringify(_)}`)
    }
  }
}

function modifiedBase(output: string | undefined, base: string) {
  return output && output.length > 0 ? { modified: true, base } : { modified: false }
}

async function branchBaseIfModified(git: GitRunner, baseRef: string, paths: readonly string[]) {
  const mergeBase = await git.trimmed(["merge-base", "HEAD", baseRef])
  if (!mergeBase) return { modified: false }
  const [changed, untracked] = await Promise.all([
    git.raw(["diff", "--name-only", "-z", mergeBase, "--", ...paths]),
    git.raw(["ls-files", "--others", "--exclude-standard", "-z", "--", ...paths]),
  ])
  return modifiedBase((changed ?? "") + (untracked ?? ""), mergeBase)
}

async function unpushedBaseIfModified(git: GitRunner, paths: readonly string[]) {
  const base = await unpushedBase(git.trimmed)
  if (!base) return { modified: false }
  return modifiedBase(await git.raw(["diff", "--name-only", "-z", base, "HEAD", "--", ...paths]), base)
}

async function pullRequestBaseIfModified(
  git: GitRunner,
  scope: Extract<Scope, { target: "pull-request" | "pull-request-local" }>,
  paths: readonly string[],
) {
  const pr = scope.context?.pullRequest
  if (!pr?.baseRef) return { modified: false }
  const head = scope.target === "pull-request-local" ? "HEAD" : pr.head
  return modifiedBase(await git.raw(["diff", "--name-only", "-z", pr.baseRef, head, "--", ...paths]), pr.baseRef)
}

async function unpushedBase(git: (args: readonly string[]) => Promise<string | undefined>) {
  const upstream = await git(["merge-base", "@{u}", "HEAD"])
  if (upstream) return upstream
  const remoteHead = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
  if (!remoteHead) return undefined
  return git(["merge-base", remoteHead, "HEAD"])
}

async function readFromGit(
  directory: string,
  revision: string,
  pathEnv: string | undefined,
): Promise<PolicyResult> {
  const git = (args: readonly string[]) => run({ directory, path: pathEnv, command: "git", args })
  let current = FILE

  for (let hop = 0; hop <= MAX_SYMLINK_HOPS; hop++) {
    const entry = await git(["ls-tree", revision, "--", current])
    const parsed = parseTreeEntry(entry)
    if (!parsed || parsed.type !== "blob") return { kind: "none" }

    if (parsed.mode === "100644" || parsed.mode === "100755") {
      return readGitBlob(directory, parsed.object, pathEnv)
    }

    if (parsed.mode !== "120000" || hop === MAX_SYMLINK_HOPS) return { kind: "none" }
    const next = await resolveGitSymlink(directory, current, parsed.object, pathEnv)
    if (!next) return { kind: "none" }
    current = next
  }

  return { kind: "none" }
}

function parseTreeEntry(output: string | undefined) {
  if (!output) return undefined
  const line = output.split("\n")[0]
  const match = /^([0-7]{6})\s+(\w+)\s+([0-9a-f]+)\t/.exec(line)
  if (!match) return undefined
  return { mode: match[1], type: match[2], object: match[3] }
}

async function resolveGitSymlink(
  directory: string,
  current: string,
  object: string,
  pathEnv: string | undefined,
) {
  const size = Number(await run({ directory, path: pathEnv, command: "git", args: ["cat-file", "-s", object] }))
  if (!Number.isFinite(size) || size <= 0 || size > MAX_SYMLINK_BYTES) return undefined
  const target = await runRaw({
    directory,
    path: pathEnv,
    command: "git",
    args: ["cat-file", "blob", object],
    maxBuffer: MAX_SYMLINK_BYTES + 256,
  })
  if (!target || target.startsWith("/") || target.includes("\0")) return undefined
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(current), target))
  if (!resolved || resolved === "." || resolved === ".." || resolved.startsWith("../")) return undefined
  return resolved
}

async function readGitBlob(
  directory: string,
  object: string,
  pathEnv: string | undefined,
): Promise<PolicyResult> {
  const size = Number(await run({ directory, path: pathEnv, command: "git", args: ["cat-file", "-s", object] }))
  if (!Number.isFinite(size) || size < 0) return { kind: "none" }
  if (size > MAX_POLICY_BYTES) return { kind: "too-large" }
  const text = await runRaw({
    directory,
    path: pathEnv,
    command: "git",
    args: ["cat-file", "blob", object],
    maxBuffer: MAX_POLICY_BYTES + 1024,
  })
  return validateText(text)
}

async function readFromDisk(directory: string, pathEnv: string | undefined): Promise<PolicyResult> {
  const file = path.join(directory, FILE)
  const stat = await fs.lstat(file).catch(() => undefined)
  if (!stat) return { kind: "none" }
  if (stat.isFile()) {
    if (stat.size > MAX_POLICY_BYTES) return { kind: "too-large" }
    return readBoundedFile(file)
  }
  if (!stat.isSymbolicLink()) return { kind: "none" }
  const [target, root] = await Promise.all([
    fs.realpath(file).catch(() => undefined),
    fs.realpath(directory).catch(() => undefined),
  ])
  if (target === undefined || root === undefined || !containsDirectory(root, target)) return { kind: "none" }
  const resolved = await fs.lstat(target).catch(() => undefined)
  if (!resolved?.isFile()) return { kind: "none" }
  const relative = path.relative(root, target).split(path.sep).join("/")
  const tracked = await run({ directory: root, path: pathEnv, command: "git", args: ["ls-files", "--error-unmatch", "--", relative] })
  if (tracked === undefined) return { kind: "none" }
  if (resolved.size > MAX_POLICY_BYTES) return { kind: "too-large" }
  return readBoundedFile(target)
}

async function readBoundedFile(file: string): Promise<PolicyResult> {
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
  if (failed) return { kind: "none" }
  if (total > MAX_POLICY_BYTES) return { kind: "too-large" }
  return validateText(buffer.subarray(0, total).toString("utf8"))
}

function validateText(text: string | undefined): PolicyResult {
  if (!text?.trim()) return { kind: "none" }
  const escaped = text.trim().replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  if (escaped.length > MAX_POLICY_BYTES) return { kind: "too-large" }
  return { kind: "ok", text }
}
