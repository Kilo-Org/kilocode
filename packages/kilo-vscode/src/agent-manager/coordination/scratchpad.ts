import { lstatSync, watch, type FSWatcher } from "node:fs"
import { readdir } from "node:fs/promises"
import path from "node:path"
import { isInsideWorktree, plansDir, resolveDocumentPath } from "../../documents/document-reader"
import type { ScratchpadMessage, ScratchpadRequest } from "../../shared/agent-documents"
import type { WorktreeStateManager } from "../WorktreeStateManager"
import { rootSession } from "./root-session"

const baseDir = () => path.join(path.dirname(plansDir()), "scratchpads")

/** Only the host chooses the directory, using the same isolated server profile as plan links. */
export function scratchpadDirectory(state: WorktreeStateManager | undefined, sessionId: string) {
  if (!state?.getSession(sessionId) && !state?.getFreedChild?.(sessionId)) return
  const id = rootSession(state, sessionId)
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return
  const base = baseDir()
  const dir = path.join(base, id)
  try {
    if (!lstatSync(base, { throwIfNoEntry: false })?.isDirectory()) return
    if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return dir
  } catch {
    // A missing or inaccessible data directory must not break ordinary worktree documents.
    return
  }
}

/** Absolute links normally open directly in the editor. Scratchpad links must belong to this session. */
export function editorPath(state: WorktreeStateManager | undefined, sessionId: string, file: string) {
  if (!isInsideWorktree(baseDir(), path.resolve(file))) return file
  const dir = scratchpadDirectory(state, sessionId)
  if (!dir) return
  const target = resolveDocumentPath(dir, file, { quiet: true })
  if (!("error" in target)) return target.resolved
}

const priority = (file: string) => (file === "AGENTS.md" ? 0 : file === "plan.md" ? 1 : 2)

async function filesIn(directory: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(path.join(directory, prefix), { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const name = prefix + entry.name
    if (entry.isFile()) files.push(name)
    if (entry.isDirectory()) files.push(...(await filesIn(directory, name + "/")))
  }
  return files
}

/** A single subscription for the visible Documents panel. A later selection supersedes any pending scan. */
export class ScratchpadDocuments {
  private watcher?: FSWatcher
  private timer?: ReturnType<typeof setTimeout>
  private revision = 0

  constructor(
    private readonly post: (message: ScratchpadMessage) => void,
    private readonly reveal: (directory: string) => void,
    private readonly log: (error: unknown) => void,
  ) {}

  dispose() {
    this.revision++
    clearTimeout(this.timer)
    this.watcher?.close()
    this.watcher = undefined
  }

  async handle(message: ScratchpadRequest, state: WorktreeStateManager | undefined) {
    const sessionId = message.sessionId
    if (message.type === "agentManager.scratchpad.list") this.dispose()
    if (!sessionId) return
    const directory = scratchpadDirectory(state, sessionId)
    if (message.type === "agentManager.scratchpad.reveal") {
      if (directory) this.reveal(directory)
      return
    }
    const send = (files: string[], changed?: string[]) =>
      this.post({ type: "agentManager.scratchpad", sessionId, directory, files, changed })
    if (!directory) return send([])

    const refresh = async (changed?: string[]) => {
      const revision = ++this.revision
      const files = await filesIn(directory).catch((error) => {
        this.log(error)
        return []
      })
      if (revision === this.revision)
        send(
          files.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b)),
          changed,
        )
    }
    if (message.watch) {
      const pending = new Set<string>()
      try {
        this.watcher = watch(directory, { recursive: true }, (_, name) => {
          if (name) pending.add(name.split(path.sep).join("/"))
          clearTimeout(this.timer)
          this.timer = setTimeout(() => {
            void refresh([...pending])
            pending.clear()
          }, 100)
        }).on("error", this.log)
      } catch (error) {
        this.log(error)
      }
    }
    await refresh()
  }
}
