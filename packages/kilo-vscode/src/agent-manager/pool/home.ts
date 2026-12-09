/**
 * Where pool slots live. Slots are only warmed in a per-user directory outside
 * the project, so pre-warming never creates `.kilo/worktrees/`. A slot is a full
 * checkout, and inside the project every tool that walks the tree sees it:
 * `conda-build .` finds a second recipe, test runners collect duplicate tests,
 * file watchers and language servers index a copy. Ignore rules do not help,
 * because these tools do not read them.
 *
 * A claim moves the slot into `.kilo/worktrees/` with `git worktree move`,
 * which is a plain rename. So a project on another filesystem gets no slot and
 * creates its worktrees on demand. vscode-free.
 */

import * as fs from "fs"
import * as path from "path"
import { createHash } from "crypto"
import { sanitizeBranchName } from "../branch-name"
import { pathKey } from "../project/paths"
import { cleanEnvPath, cleanHome } from "../../util/env-paths"
import { markNoIndex } from "../../util/spotlight"

/**
 * Per-user pool home next to the kilo2 CLI data. Honors `XDG_DATA_HOME` and is never roaming on Windows. Kilo v1 keeps
 * its own pool in `kilo/worktree-pool` and marks its slots with the extension host pid, which v2 shares when both
 * extensions run in one window, so a shared home would let each extension adopt and remove the other's slots.
 *
 * Slots an earlier v2 build warmed in that v1 home are not cleaned up here: the slot metadata is identical for both
 * extensions, so a sweep cannot tell them apart, and v2 never writes the v1 data directory. They stay until v1's own
 * sweep collects them or the user removes them.
 */
export function poolHome(): string {
  const data = cleanEnvPath(process.env.XDG_DATA_HOME) ?? path.join(cleanHome(), ".local", "share")
  return path.join(data, "kilo2", "worktree-pool")
}

/** Stable slot directory for one repository root. The readable prefix helps users who inspect disk usage. */
export function poolDir(home: string, root: string): string {
  const slug = sanitizeBranchName(path.basename(root), 32) || "repo"
  const hash = createHash("sha256").update(pathKey(root)).digest("hex").slice(0, 12)
  return path.join(home, `${slug}-${hash}`)
}

/**
 * Return `shared` when a rename from it into the project can work, otherwise
 * undefined, which means no slots for this project. Creates only the pool
 * home, never anything in the project.
 */
export async function locate(root: string, shared: string, log: (msg: string) => void): Promise<string | undefined> {
  const home = path.dirname(shared)
  const same = await fs.promises
    .mkdir(home, { recursive: true })
    .then(() => Promise.all([fs.promises.stat(root), fs.promises.stat(home)]))
    .then(([a, b]) => a.dev === b.dev)
    .catch((e) => {
      log(`worktree pool: cannot use ${home}: ${e}`)
      return false
    })
  if (!same) {
    log(`worktree pool: ${home} is not on the filesystem of ${root}, not pre-warming worktrees`)
    return undefined
  }
  await markNoIndex(home, log)
  return shared
}
