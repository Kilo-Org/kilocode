import { ScratchpadPath } from "@opencode/util/kilocode/scratchpad"
import { lstatSync, realpathSync, watch } from "node:fs"
import { opendir } from "node:fs/promises"
import path from "node:path"
import { isInsideWorktree, plansDir } from "../../documents/document-reader"
import type { ScratchpadMessage, ScratchpadRequest } from "../../shared/agent-documents"
import type { WorktreeStateManager } from "../WorktreeStateManager"
import { rootSession } from "./root-session"

const dataDir = () => path.dirname(plansDir())
const MAX_ENTRIES = 512
const MAX_DEPTH = 8

/** Only the host chooses the directory, using the same isolated server profile as plan links. */
export function scratchpadDirectory(state: WorktreeStateManager | undefined, sessionId: string, allowMissing = false) {
  const session = state?.getSession(sessionId)
  if (!session && !state?.getFreedChild?.(sessionId)) return
  const shared = session?.sharedSessionId
  if (shared) {
    const tree = session.worktreeId
    if (!tree || (state?.getSession(shared)?.worktreeId !== tree && !state?.isSessionClosed(shared, tree))) return
  }
  const id = shared ?? rootSession(state, sessionId)
  if (!id) return
  const dir = ScratchpadPath.directory(dataDir(), id)
  try {
    if (dir && ScratchpadPath.safeDirectory(dir, allowMissing)) return dir
  } catch {
    // A missing or inaccessible data directory must not break ordinary worktree documents.
    return
  }
}

/** Absolute links normally open directly in the editor. Scratchpad links must belong to this session. */
export function editorPath(state: WorktreeStateManager | undefined, sessionId: string, file: string) {
  // Do not probe a UNC path to classify it.
  if (file.startsWith("\\\\") || file.startsWith("//")) return
  const base = ScratchpadPath.root(dataDir())
  const direct = isInsideWorktree(base, path.resolve(file))
  const root = real(base)
  if (!root) return direct ? undefined : file
  const target = real(file)
  if (!target) return direct || missingInScratchpad(root, file) ? undefined : file
  if (!direct && !isInsideWorktree(root, target)) return file
  const dir = scratchpadDirectory(state, sessionId)
  if (!dir || !isInsideWorktree(path.join(root, path.basename(dir)), target)) return
  if (lstatSync(target, { throwIfNoEntry: false })?.isFile()) return target
}

// Preserve ordinary missing file links, but don't pass through an alias into a scratchpad or a dangling link.
function missingInScratchpad(root: string, file: string): boolean {
  try {
    let current = file
    while (!lstatSync(current, { throwIfNoEntry: false })) {
      const parent = path.dirname(current)
      if (parent === current) return true
      current = parent
    }
    const ancestor = realpathSync.native(current)
    return isInsideWorktree(root, ancestor)
  } catch {
    return true
  }
}

function real(file: string) {
  try {
    return realpathSync.native(file)
  } catch {
    return undefined
  }
}

const priority = (file: string) => (file === "AGENTS.md" ? 0 : file === "plan.md" ? 1 : 2)

// Visit shallow notes first and count every entry, including directories with no files.
async function filesIn(directory: string, current: () => boolean): Promise<string[]> {
  const pending = [{ prefix: "", depth: 0 }]
  const files: string[] = []
  let count = 0
  for (const folder of pending) {
    if (!current()) break
    const entries = await opendir(path.join(directory, folder.prefix))
    for await (const entry of entries) {
      const name = folder.prefix + entry.name
      if (entry.isFile()) files.push(name)
      if (entry.isDirectory() && folder.depth < MAX_DEPTH) {
        pending.push({ prefix: name + "/", depth: folder.depth + 1 })
      }
      if (++count >= MAX_ENTRIES || !current()) return files
    }
  }
  return files
}

/** Watch only the visible reader and, when borrowing a preview, the active chat's first note. */
export class ScratchpadDocuments {
  private readonly subscriptions: (() => void)[] = []

  constructor(
    private readonly post: (message: ScratchpadMessage) => void,
    private readonly reveal: (directory: string) => void,
    private readonly log: (error: unknown) => void,
  ) {}

  dispose() {
    for (const close of this.subscriptions.splice(0)) close()
  }

  async handle(message: ScratchpadRequest, state: WorktreeStateManager | undefined) {
    const sessionId = message.sessionId
    if (message.type === "agentManager.scratchpad.list") this.dispose()
    if (!sessionId) return
    if (message.type === "agentManager.scratchpad.reveal") {
      const directory = scratchpadDirectory(state, sessionId)
      if (directory) this.reveal(directory)
      return
    }
    await Promise.all([sessionId, message.candidate].map((id) => id && this.list(id, message, state)))
  }

  private async list(
    sessionId: string,
    message: Extract<ScratchpadRequest, { type: "agentManager.scratchpad.list" }>,
    state: WorktreeStateManager | undefined,
  ) {
    const directory = scratchpadDirectory(state, sessionId)
    const send = (files: string[], changed?: string[]) =>
      this.post({ type: "agentManager.scratchpad", sessionId, projectId: message.projectId, directory, files, changed })
    if (!directory) {
      const target = message.watch && scratchpadDirectory(state, sessionId, true)
      if (target) this.watchCreation(target, () => void this.list(sessionId, message, state))
      return send([])
    }

    let revision = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    this.subscriptions.push(() => {
      revision++
      clearTimeout(timer)
    })
    const refresh = async (changed?: string[]) => {
      const scan = ++revision
      const files = await filesIn(directory, () => scan === revision).catch((error) => {
        this.log(error)
        return []
      })
      if (scan === revision)
        send(
          files.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b)),
          changed,
        )
    }
    if (message.watch) {
      const pending = new Set<string>()
      try {
        const watcher = watch(directory, { recursive: true }, (_, name) => {
          if (name && pending.size < MAX_ENTRIES) pending.add(name.split(path.sep).join("/"))
          clearTimeout(timer)
          timer = setTimeout(() => {
            // An empty change list refreshes all open tabs if the batch overflowed.
            void refresh(pending.size === MAX_ENTRIES ? [] : [...pending])
            pending.clear()
          }, 100)
        }).on("error", this.log)
        this.subscriptions.push(() => watcher.close())
      } catch (error) {
        this.log(error)
      }
    }
    await refresh()
  }

  // Neither scratchpads/ nor the session directory necessarily exists yet.
  // Check only this path until it appears. watchFile can miss a first write
  // that lands before its initial asynchronous stat establishes a baseline.
  private watchCreation(target: string, reload: () => void) {
    const timer = setInterval(() => {
      try {
        if (!lstatSync(target, { throwIfNoEntry: false })) return
        reload()
      } catch (error) {
        this.log(error)
      }
      clearInterval(timer)
    }, 500)
    this.subscriptions.push(() => clearInterval(timer))
  }
}
