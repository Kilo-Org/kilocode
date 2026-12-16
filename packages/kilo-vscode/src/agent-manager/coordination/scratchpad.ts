import type { OpenCodeClient } from "@opencode/client"
import { KiloPlanRpc } from "@opencode/schema/kilocode/plan"
import { ScratchpadPath } from "@opencode/util/kilocode/scratchpad"
import { lstatSync, realpathSync, watch, type FSWatcher } from "node:fs"
import { opendir } from "node:fs/promises"
import path from "node:path"
import { documentExists, isInsideWorktree, isMarkdownPath, plansDir, readDocument } from "../../documents/document-reader"
import type { ScratchpadMessage, ScratchpadRequest } from "../../shared/agent-documents"
import type { WorktreeStateManager } from "../WorktreeStateManager"
import { coordinationRoot } from "./links"
import { rootSession } from "./root-session"

const dataDir = () => path.dirname(plansDir())
const MAX_ENTRIES = 512
const MAX_DEPTH = 8

/** Only the host chooses the directory, using the same isolated server profile as plan links. */
export function scratchpadDirectory(state: WorktreeStateManager | undefined, sessionId: string) {
  if (!state?.getSession(sessionId) && !state?.getFreedChild?.(sessionId)) return
  const id = rootSession(state, sessionId)
  if (!id) return
  const dir = ScratchpadPath.directory(dataDir(), id)
  try {
    if (dir && ScratchpadPath.safeDirectory(dir)) return dir
  } catch {
    // A missing or inaccessible data directory must not break ordinary worktree documents.
    return
  }
}

export function sessionDocuments(
  host: { getStateManager(): WorktreeStateManager | undefined; client(): Promise<OpenCodeClient> },
  root: string,
  sessionID: string,
  paths: string[],
) {
  return documentAccess(host.getStateManager(), root, sessionID, paths, async () => {
    const client = await host.client()
    return client.rpc(KiloPlanRpc.Definition).shared({ sessionID }, { location: { directory: root } })
  })
}

/** Revalidate the exact plan for each preview. Host filing and server membership must agree on its owner. */
export async function documentAccess(
  state: WorktreeStateManager | undefined,
  root: string,
  sessionID: string,
  files: string[],
  lookup: () => Promise<{ owner: string; path: string } | null>,
) {
  const scratchpad = scratchpadDirectory(state, sessionID)
  const owner = state && scratchpad && coordinationRoot(state, sessionID)
  const external = (file: string) =>
    path.isAbsolute(file) &&
    isMarkdownPath(file) &&
    !isInsideWorktree(root, file) &&
    !(scratchpad && isInsideWorktree(scratchpad, file))
  const shared = owner && owner !== sessionID && files.some(external) ? await lookup().catch(() => undefined) : undefined
  const plan = shared && shared.owner === owner ? shared.path : undefined
  return {
    exists: (file: string) => documentExists(root, file, scratchpad, plan),
    read: (file: string) => readDocument(root, file, scratchpad, plan),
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
      const files = await filesIn(directory, () => revision === this.revision).catch((error) => {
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
          if (name && pending.size < MAX_ENTRIES) pending.add(name.split(path.sep).join("/"))
          clearTimeout(this.timer)
          this.timer = setTimeout(() => {
            // An empty change list refreshes all open tabs if the batch overflowed.
            void refresh(pending.size === MAX_ENTRIES ? [] : [...pending])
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
