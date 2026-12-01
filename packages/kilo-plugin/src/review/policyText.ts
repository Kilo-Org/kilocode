import type { FSUtil } from "@opencode/util/fs-util"
import { Effect } from "effect"
import path from "node:path"

const FILE = "REVIEW.md"

/**
 * The repository's review policy: the text of `REVIEW.md` at the worktree root. Undefined when the file is missing,
 * unreadable or blank, so a repository without one reviews as before.
 */
export const readPolicyText = Effect.fn("KiloReview.readPolicyText")(function* (
  fs: Pick<FSUtil.Interface, "readFileStringSafe">,
  directory: string,
) {
  const text = yield* fs.readFileStringSafe(path.join(directory, FILE)).pipe(Effect.orElseSucceed(() => undefined))
  return text?.trim() ? text : undefined
})
