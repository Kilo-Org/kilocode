import fs from "node:fs/promises"
import path from "node:path"
import { Effect, Option, Schema } from "effect"

/**
 * The base of an Agent Manager worktree review, from the metadata Agent Manager recorded when it created the
 * worktree. Candidates, in order: the Git administrative metadata file, then `.kilo/metadata.json`, then
 * `.kilocode/metadata.json` in the checkout. A symlinked candidate or legacy directory is skipped. The first candidate
 * with a valid shape is authoritative, even if its base later fails to resolve.
 */
export const readWorktreeBase = Effect.fn("KiloReview.readWorktreeBase")(function* (worktree: string) {
  const candidates = [
    ...(yield* adminCandidate(worktree)),
    ...(yield* legacyCandidate(worktree, ".kilo")),
    ...(yield* legacyCandidate(worktree, ".kilocode")),
  ]
  for (const file of candidates) {
    const metadata = yield* readMetadata(file)
    if (Option.isSome(metadata)) return worktreeBase(metadata.value)
  }
  return { reason: "Valid Agent Manager worktree metadata is required for a worktree review." } as const
})

/** The base ref from metadata: `<remote>/<parentBranch>`, unless `parentBranch` already carries the remote. */
export function worktreeBase(metadata: Metadata): { readonly ref: string } | { readonly reason: string } {
  const parent = metadata.parentBranch.trim()
  const remote = metadata.remote?.trim()
  const ref = !remote || parent.startsWith(`${remote}/`) ? parent : `${remote}/${parent}`
  if (parent.startsWith("-") || remote?.startsWith("-")) {
    return { reason: "The worktree metadata names an option-like base ref, which is not supported." }
  }
  return { ref }
}

type Metadata = { readonly parentBranch: string; readonly remote?: string }

const decodeMetadata = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ parentBranch: Schema.String, remote: Schema.optional(Schema.String) })),
)

const readMetadata = (file: string) =>
  Effect.gen(function* () {
    if (!(yield* regularFile(file))) return Option.none<Metadata>()
    const text = yield* Effect.promise(() => fs.readFile(file, "utf8").catch(() => ""))
    return decodeMetadata(text).pipe(
      Option.filter(
        (value) => value.parentBranch.trim() !== "" && (value.remote === undefined || value.remote.trim() !== ""),
      ),
    )
  })

// A linked worktree's `.git` is a file pointing at its administrative directory, which may sit outside the checkout.
const adminCandidate = (worktree: string) =>
  Effect.gen(function* () {
    const dotGit = path.join(worktree, ".git")
    const stat = yield* lstat(dotGit)
    if (stat?.isDirectory()) return [path.join(dotGit, ADMIN_FILE)]
    if (!stat?.isFile()) return []
    const text = yield* Effect.promise(() => fs.readFile(dotGit, "utf8").catch(() => ""))
    const gitdir = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim()
    return gitdir ? [path.join(path.resolve(worktree, gitdir), ADMIN_FILE)] : []
  })

const legacyCandidate = (worktree: string, directory: string) =>
  Effect.gen(function* () {
    const stat = yield* lstat(path.join(worktree, directory))
    return stat?.isDirectory() ? [path.join(worktree, directory, "metadata.json")] : []
  })

const regularFile = (file: string) => lstat(file).pipe(Effect.map((stat) => stat?.isFile() ?? false))

// `lstat`, not `stat`: a symlink is reported as one and never followed.
const lstat = (file: string) => Effect.promise(() => fs.lstat(file).catch(() => undefined))

const ADMIN_FILE = "kilo-agent-manager-metadata.json"
