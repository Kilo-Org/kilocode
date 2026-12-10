import { watch } from "node:fs"
import path from "node:path"
import { RelativePattern, workspace, type Uri } from "vscode"
import type { GitOps } from "./GitOps"
import { KILO_DIR, LEGACY_DIR, STATE_DIR } from "./constants"

const COALESCE_MS = 150

export async function watchWorktreeDiff(
  git: GitOps,
  directory: string,
  signal: AbortSignal,
  invalidate: () => void,
  log: (...args: unknown[]) => void,
) {
  if (signal.aborted) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const changed = () => {
    if (signal.aborted || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      invalidate()
    }, COALESCE_MS)
  }
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true })

  try {
    const files = workspace.createFileSystemWatcher(new RelativePattern(directory, "**/*"))
    signal.addEventListener("abort", () => files.dispose(), { once: true })
    const changeFile = (uri: Uri) => {
      const relative = path.relative(directory, uri.fsPath)
      const [top, nested] = relative.split(path.sep)
      if (top === ".git" || (nested === "worktrees" && (top === KILO_DIR || top === LEGACY_DIR))) return
      // State saves atomically rename a temporary sibling over agent-manager.json.
      if (path.dirname(relative) === STATE_DIR && /^agent-manager\.json(?:\.\d+\.\d+\.tmp)?$/.test(nested)) return
      changed()
    }
    files.onDidCreate(changeFile)
    files.onDidChange(changeFile)
    files.onDidDelete(changeFile)
  } catch (error) {
    log("Unable to watch diff working files; using polling", error)
  }

  // Linked worktrees keep their index and HEAD outside the checkout. A commit
  // often changes the branch ref without rewriting HEAD; logs/HEAD is per checkout.
  const result = await git.execGit(
    ["rev-parse", "--git-path", "index", "--git-path", "HEAD", "--git-path", "logs/HEAD"],
    directory,
    { signal },
  )
  if (signal.aborted || result.code !== 0) return
  const parents = new Map<string, Set<string>>()
  for (const name of result.stdout.trimEnd().split(/\r?\n/).filter(Boolean)) {
    const file = path.resolve(directory, name)
    const folder = path.dirname(file)
    const names = parents.get(folder) ?? new Set<string>()
    names.add(path.basename(file))
    parents.set(folder, names)
  }
  for (const [folder, names] of parents) {
    try {
      // Git replaces index and HEAD atomically; watch their directory, not the inode.
      const watcher = watch(folder, { signal, persistent: false }, (_event, file) => {
        if (file === null || names.has(file)) changed()
      })
      watcher.on("error", (error) => {
        watcher.close()
        log("Unable to watch diff Git metadata; using polling", error)
      })
    } catch (error) {
      log("Unable to watch diff Git metadata; using polling", error)
    }
  }
}
