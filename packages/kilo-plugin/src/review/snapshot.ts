import type { FileDiff } from "@opencode/schema/file-diff"
import { Effect } from "effect"
import { run } from "./exec"
import type { Github, PullRequest as RawPullRequest } from "./github"
import { readRepoFileText, resolveCanonicalRoot } from "./safe-read"
import type { PullRequest } from "./scope"

/** Local git context that needs no provider: the upstream ref and how far HEAD diverges from it. */
export type LocalRepository = {
  readonly upstream: string | null | undefined
  readonly ahead?: number
  readonly behind?: number
}

/** Reads the local upstream/divergence context. Undefined fields mean the read failed; `null` means no upstream. */
export function loadLocal(directory: string, path = process.env.PATH): Effect.Effect<LocalRepository> {
  return Effect.promise(async () => {
    const command = (args: string[]) => run({ directory, path, command: "git", args })
    const branch = await command(["symbolic-ref", "--quiet", "HEAD"])
    const upstream = branch ? await command(["for-each-ref", "--format=%(upstream:short)", branch]) : undefined
    const counts = upstream ? await command(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]) : undefined
    const match = counts?.match(/^(\d+)\s+(\d+)$/)
    return {
      upstream: upstream === "" ? null : upstream,
      ...(match ? { ahead: Number(match[1]), behind: Number(match[2]) } : {}),
    }
  })
}

/**
 * Files with both staged and unstaged changes. Their net working-tree patch can hide the staged edit (staged, then
 * reverted in the working tree), so such a review must read the index and the working tree separately. Undefined when
 * Git cannot be read. `git diff --cached` compares against the empty tree before the first commit, so this needs no HEAD.
 */
export function loadSplit(directory: string, path = process.env.PATH): Effect.Effect<readonly string[] | undefined> {
  return Effect.promise(async () => {
    const names = (args: string[]) =>
      run({
        directory,
        path,
        command: "git",
        args: ["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", ...args],
      })
    const [staged, unstaged] = await Promise.all([names(["--cached"]), names([])])
    if (staged === undefined || unstaged === undefined) return undefined
    const working = new Set(unstaged.split("\0").filter(Boolean))
    return staged.split("\0").filter((file) => file && working.has(file))
  })
}

/** Fetches the open PR and adds the local anchors that PR inference compares against. */
export function loadPullRequest(
  remote: Github,
  directory: string,
  path = process.env.PATH,
): Effect.Effect<PullRequest | undefined> {
  return Effect.gen(function* () {
    const pr = yield* remote.pullRequest()
    if (!pr) return undefined
    return yield* anchors(pr, directory, path)
  })
}

const anchors = (pr: RawPullRequest, directory: string, path: string | undefined): Effect.Effect<PullRequest> =>
  Effect.promise(async () => {
    const command = (args: string[]) => run({ directory, path, command: "git", args })
    const [localHead, localBase, baseMerge] = await Promise.all([
      command(["rev-parse", "--verify", "HEAD^{commit}"]),
      command(["merge-base", pr.head, "HEAD"]),
      command(["merge-base", pr.baseRefOid, "HEAD"]),
    ])
    return {
      number: pr.number,
      base: pr.base,
      url: pr.url,
      head: pr.head,
      ...(localHead ? { localHead } : {}),
      ...(localBase ? { localBase } : {}),
      ...(baseMerge ? { baseRef: pr.baseRefOid } : {}),
    }
  })

export type RenameQuery =
  | { readonly mode: "working" }
  | { readonly mode: "staged" }
  | { readonly mode: "branch"; readonly base: string }
  | { readonly mode: "commit"; readonly ref: string }

/**
 * Loads Git rename pairs (`newPath -> oldPath`) for a review target without altering core VCS's `--no-renames`
 * adapter. Returns an empty map when Git is unavailable or no renames exist.
 */
export function loadRenames(
  directory: string,
  query: RenameQuery,
  path = process.env.PATH,
): Effect.Effect<ReadonlyMap<string, string>> {
  return Effect.promise(async () => {
    const command = (args: string[]) => run({ directory, path, command: "git", args })
    let args: string[]
    switch (query.mode) {
      case "working": {
        const head = await command(["rev-parse", "--verify", "HEAD^{commit}"])
        args = ["diff", "--no-ext-diff", "-M", "--diff-filter=R", "--name-status", "-z", head ? "HEAD" : "--cached"]
        break
      }
      case "staged":
        args = ["diff", "--no-ext-diff", "-M", "--diff-filter=R", "--name-status", "-z", "--cached"]
        break
      case "branch":
        args = ["diff", "--no-ext-diff", "-M", "--diff-filter=R", "--name-status", "-z", query.base]
        break
      case "commit":
        args = ["diff-tree", "--no-commit-id", "-r", "--no-ext-diff", "-M", "--diff-filter=R", "--name-status", "-z", query.ref]
        break
    }
    const output = await command(args)
    if (!output) return new Map<string, string>()
    const tokens = output.split("\0")
    const renames = new Map<string, string>()
    for (let i = 0; i + 2 < tokens.length; i += 3) {
      const status = tokens[i]
      const oldPath = tokens[i + 1]
      const newPath = tokens[i + 2]
      if (status?.startsWith("R") && oldPath && newPath) {
        renames.set(newPath, oldPath)
      }
    }
    return renames
  })
}

function parseGitDiffSections(raw: string): FileDiff.Info[] {
  if (!raw.trim()) return []
  const sections = raw.split(/(?=^diff --git )/m).filter((section) => section.startsWith("diff --git "))
  const diffs: FileDiff.Info[] = []
  for (const section of sections) {
    const header = section.match(/^diff --git a\/(.+?) b\/(.+)$/m)
    if (!header) continue
    const file = header[2]!
    const isAdded = /^new file mode /m.test(section)
    const isDeleted = /^deleted file mode /m.test(section)
    const isMoved = /^rename from /m.test(section)
    const isBinary = /^Binary files |^GIT binary patch/m.test(section)
    const status: FileDiff.Info["status"] = isAdded ? "added" : isDeleted ? "deleted" : "modified"
    let additions = 0
    let deletions = 0
    const lines = section.split("\n")
    for (const line of lines) {
      if (line.startsWith("+") && !line.startsWith("+++ ")) additions += 1
      else if (line.startsWith("-") && !line.startsWith("--- ")) deletions += 1
    }
    const hasHunk = /^@@ /m.test(section)
    diffs.push({
      file,
      status,
      ...(isMoved ? { moved: true } : {}),
      additions,
      deletions,
      patch: isBinary || !hasHunk ? "" : section,
    })
  }
  return diffs
}

/**
 * Loads working-tree diffs scoped strictly to `files` (handling subdirectory sessions and split-index files that
 * manual `initScope` leaves uninlined). Also synthesizes patches for untracked newly created files using symlink-safe
 * reads. Returns `undefined` when Git itself cannot be read.
 */
export function loadScopedUncommittedPatches(
  directory: string,
  files: ReadonlySet<string>,
  path = process.env.PATH,
): Effect.Effect<FileDiff.Info[] | undefined> {
  return Effect.promise(async () => {
    const list = [...files].filter(Boolean)
    if (list.length === 0) return []
    const command = (args: string[]) => run({ directory, path, command: "git", args })
    const head = await command(["rev-parse", "--verify", "HEAD^{commit}"])
    const diffArgs = [
      "diff",
      "--no-ext-diff",
      "-M",
      "--unified=3",
      ...(head ? ["HEAD"] : ["--cached"]),
      "--",
      ...list,
    ]
    const [trackedRaw, untrackedRaw] = await Promise.all([
      command(diffArgs),
      command(["ls-files", "--others", "--exclude-standard", "-z", "--", ...list]),
    ])
    if (trackedRaw === undefined && untrackedRaw === undefined) return undefined
    const patches = parseGitDiffSections(trackedRaw ?? "")
    const seen = new Set(patches.map((p) => p.file))
    const untracked = (untrackedRaw ?? "").split("\0").filter((file) => file && !seen.has(file))
    if (untracked.length > 0) {
      const canonicalRoot = await resolveCanonicalRoot(directory)
      for (const file of untracked) {
        const content = await readRepoFileText(directory, file, { canonicalRoot })
        if (content === undefined || content.includes("\0")) {
          patches.push({ file, status: "added", additions: 0, deletions: 0, patch: "" })
          continue
        }
        const lines = content.split("\n")
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
        const body = lines.map((line) => `+${line}`).join("\n")
        const patch =
          lines.length > 0
            ? `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`
            : ""
        patches.push({ file, status: "added", additions: lines.length, deletions: 0, patch })
      }
    }
    return patches
  })
}
