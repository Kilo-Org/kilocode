import type { FileDiff } from "@opencode/schema/file-diff"
import { Effect } from "effect"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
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
      case "branch": {
        const base = await command(["merge-base", "--", query.base, "HEAD"])
        if (!base) return new Map<string, string>()
        args = ["diff", "--no-ext-diff", "-M", "--diff-filter=R", "--name-status", "-z", base]
        break
      }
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

const exec = promisify(execFile)
const SCOPED_GIT_TIMEOUT_MS = 30_000
const SCOPED_GIT_MAX_BYTES = 10_000_000
const UNTRACKED_READ_BATCH_SIZE = 8

// `core.quotePath=false` leaves UTF-8 as-is but Git still C-quotes control characters, quotes, and backslashes.
function quoteGitPath(path: string) {
  const escaped = Array.from(path, (char) => {
    if (char === "\x07") return "\\a"
    if (char === "\x0b") return "\\v"
    const code = char.charCodeAt(0)
    if (code < 32 || code === 127) {
      const json = JSON.stringify(char).slice(1, -1)
      return json.length === 2 ? json : `\\${code.toString(8).padStart(3, "0")}`
    }
    return char === '"' || char === "\\" ? `\\${char}` : char
  }).join("")
  return escaped === path ? path : `"${escaped}"`
}

function gitHeader(file: string) {
  return `diff --git ${quoteGitPath(`a/${file}`)} ${quoteGitPath(`b/${file}`)}`
}

function parseScopedDiff(raw: string, files: ReadonlySet<string>): FileDiff.Info[] {
  if (raw === "") return []
  const separator = raw.indexOf("\0\0")
  if (separator === -1) throw new Error("Git did not return scoped patch metadata")
  const sections = new Map<string, string>()
  for (const section of raw.slice(separator + 2).split(/(?=^diff --git )/m)) {
    if (!section.startsWith("diff --git ")) continue
    const header = section.slice(0, section.indexOf("\n"))
    // A file type change can emit both an addition and a deletion for the same path. Neither alone is the file diff.
    sections.set(header, sections.has(header) ? "" : section)
  }
  // Match complete headers to paths from NUL-delimited numstat, never by splitting on a space or decoding Git escapes.
  return raw.slice(0, separator).split("\0").flatMap((record) => {
    const stat = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(record)
    if (!stat) throw new Error("Git returned malformed scoped diff statistics")
    const file = stat[3]!
    if (!files.has(file)) return []
    const section = sections.get(gitHeader(file)) ?? ""
    const status = /^new file mode /m.test(section) ? "added" : /^deleted file mode /m.test(section) ? "deleted" : "modified"
    return [{
      file,
      status,
      additions: Number(stat[1]) || 0,
      deletions: Number(stat[2]) || 0,
      patch: /^@@ /m.test(section) ? section : "",
    }]
  })
}

/**
 * Loads only the requested repo-relative paths. A split file has no single source with stable review positions,
 * so it stays visible in the scope but is deliberately not indexed. This also works in an unborn repository.
 */
export function loadScopedUncommittedPatches(
  directory: string,
  files: ReadonlySet<string>,
  path = process.env.PATH,
) {
  const read = async (signal: AbortSignal) => {
    const selected = [...files].filter(Boolean)
    if (selected.length === 0) return { patches: [], split: [] }
    const args = [
      "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-relative", "--no-color", "--submodule=short",
      "--src-prefix=a/", "--dst-prefix=b/", "--numstat", "-z", "--patch", "--unified=3",
      "--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= ",
    ]
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal.aborted) controller.abort()
    else signal.addEventListener("abort", abort, { once: true })
    const command = (args: string[]) =>
      exec("git", ["--literal-pathspecs", "-c", "core.quotePath=false", ...args, "--", ...selected], {
        cwd: directory,
        timeout: SCOPED_GIT_TIMEOUT_MS,
        maxBuffer: SCOPED_GIT_MAX_BYTES,
        signal: controller.signal,
        env: { ...process.env, PATH: path, GIT_TERMINAL_PROMPT: "0" },
      }).then(
        (value) => value.stdout,
        (error: NodeJS.ErrnoException & { killed?: boolean }) => {
          controller.abort()
          const reason = error.killed ? "timed out" : `exit ${error.code ?? "unknown"}`
          const operation = args.includes("--cached") ? "diff --cached" : args[0]
          throw new Error(`Scoped Git ${operation} failed (${reason})`)
        },
      )
    // Wait for all sibling git processes to settle before returning or throwing so none keep `directory` busy on Windows.
    const [indexRes, workingRes, untrackedRes] = await Promise.allSettled([
      command([...args, "--cached"]),
      command(args),
      command(["ls-files", "--others", "--exclude-standard", "-z"]),
    ])
    signal.removeEventListener("abort", abort)
    if (indexRes.status === "rejected") throw indexRes.reason
    if (workingRes.status === "rejected") throw workingRes.reason
    if (untrackedRes.status === "rejected") throw untrackedRes.reason
    const indexRaw = indexRes.value
    const workingRaw = workingRes.value
    const untrackedRaw = untrackedRes.value
    const index = parseScopedDiff(indexRaw, files)
    const working = parseScopedDiff(workingRaw, files)
    const untracked = untrackedRaw.split("\0").filter((file) => file && files.has(file))
    const changedInWorktree = new Set([...working.map((diff) => diff.file), ...untracked])
    const split = new Set(index.filter((diff) => changedInWorktree.has(diff.file)).map((diff) => diff.file))
    const canonicalRoot = untracked.length > 0 ? await resolveCanonicalRoot(directory) : undefined
    const untrackedPatches: FileDiff.Info[] = []
    for (let i = 0; i < untracked.length; i += UNTRACKED_READ_BATCH_SIZE) {
      signal.throwIfAborted()
      const batch = untracked.slice(i, i + UNTRACKED_READ_BATCH_SIZE)
      untrackedPatches.push(...await Promise.all(batch.map((file) => untrackedPatch(directory, file, canonicalRoot, signal))))
    }
    const patches = new Map([...index, ...working, ...untrackedPatches].map((patch) => [patch.file, patch]))
    for (const file of split) patches.set(file, { file, status: "modified", additions: 0, deletions: 0, patch: "" })
    return { patches: [...patches.values()], split: [...split] }
  }
  return Effect.tryPromise({ try: read, catch: (error) => error instanceof Error ? error : new Error(String(error)) })
}

async function untrackedPatch(directory: string, file: string, canonicalRoot: string | undefined, signal: AbortSignal): Promise<FileDiff.Info> {
  // The safe reader treats backslashes as separators, so don't risk reading a different file on POSIX.
  const content = file.includes("\\") ? undefined : await readRepoFileText(directory, file, { canonicalRoot, signal })
  const info = { file, status: "added" as const, deletions: 0 }
  if (!content || content.includes("\0")) return { ...info, additions: 0, patch: "" }
  const lines = content.split("\n")
  if (content.endsWith("\n")) lines.pop()
  const body = lines.map((line) => `+${line}`).join("\n")
  const noFinalNewline = content.endsWith("\n") ? "" : "\\ No newline at end of file\n"
  const patch = `${gitHeader(file)}\nnew file mode 100644\n--- /dev/null\n+++ ${quoteGitPath(`b/${file}`)}\n@@ -0,0 +1,${lines.length} @@\n${body}\n${noFinalNewline}`
  return { ...info, additions: lines.length, patch }
}
