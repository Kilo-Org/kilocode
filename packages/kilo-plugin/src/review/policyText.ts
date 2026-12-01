import fs from "node:fs/promises"
import type { FSUtil } from "@opencode/util/fs-util"
import { containsDirectory } from "@opencode/util/path"
import { Effect } from "effect"
import path from "node:path"

const FILE = "REVIEW.md"

/**
 * The repository's review policy: the text of `REVIEW.md` at the worktree root. Undefined when the file is missing,
 * unreadable, blank, not a regular file, or a symlink resolving outside the checkout, so a repository without one
 * reviews as before.
 */
export const readPolicyText = Effect.fn("KiloReview.readPolicyText")(function* (
  utils: Pick<FSUtil.Interface, "readFileStringSafe">,
  directory: string,
) {
  const file = path.join(directory, FILE)
  if (!(yield* readablePolicy(file, directory))) return undefined
  const text = yield* utils.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined))
  return text?.trim() ? text : undefined
})

/**
 * Whether `REVIEW.md` may be read: a regular file, or a symlink that resolves inside the checkout. The checkout
 * controls the link, so it must not point the prompt at a file outside it. `lstat` avoids following the link before
 * that check, and both paths are resolved so a checkout reached through a symlink (`/var` on macOS) still counts as
 * inside.
 */
function readablePolicy(file: string, directory: string) {
  return Effect.promise(async () => {
    const stat = await fs.lstat(file).catch(() => undefined)
    if (!stat) return false
    if (stat.isFile()) return true
    if (!stat.isSymbolicLink()) return false
    const [target, root] = await Promise.all([
      fs.realpath(file).catch(() => undefined),
      fs.realpath(directory).catch(() => undefined),
    ])
    return target !== undefined && root !== undefined && containsDirectory(root, target)
  })
}
