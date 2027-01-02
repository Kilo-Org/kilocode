import * as fs from "fs"
import * as path from "path"
import { validateGitRefArgument } from "./git-import"

const GIT_METADATA = "kilo-agent-manager-metadata.json"
const LEGACY_METADATA = "metadata.json"
const DIRS = [".kilo", ".kilocode"]

async function linkedGitDir(root: string): Promise<string | undefined> {
  const file = path.join(root, ".git")
  const stat = await fs.promises.stat(file).catch(() => undefined)
  if (!stat?.isFile()) return undefined
  try {
    const content = await fs.promises.readFile(file, "utf-8")
    const match = content.match(/^gitdir:\s*(.+)$/m)
    if (!match) return undefined
    return path.resolve(root, match[1].trim())
  } catch {
    return undefined
  }
}

function ref(value: unknown, label: string): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  try {
    validateGitRefArgument(trimmed, label)
    return trimmed
  } catch {
    return undefined
  }
}

async function baseFrom(file: string): Promise<string | undefined> {
  try {
    const data = JSON.parse(await fs.promises.readFile(file, "utf-8")) as {
      sessionId?: unknown
      parentBranch?: unknown
      remote?: unknown
    }
    if (typeof data.sessionId !== "string" || !data.sessionId.trim()) return undefined
    const parentBranch = ref(data.parentBranch, "parent branch")
    if (!parentBranch) return undefined
    if (data.remote == null) return parentBranch
    const remote = ref(data.remote, "remote")
    if (!remote) return undefined
    if (parentBranch.startsWith(`${remote}/`)) return parentBranch
    return `${remote}/${parentBranch}`
  } catch {
    return undefined
  }
}

/**
 * Resolve the base ref recorded for an Agent Manager worktree directory.
 * Returns undefined for ordinary checkouts or unreadable or invalid metadata.
 */
export async function readWorktreeBase(root: string): Promise<string | undefined> {
  const dir = await linkedGitDir(root)
  if (!dir) return undefined
  const base = await baseFrom(path.join(dir, GIT_METADATA))
  if (base) return base
  for (const name of DIRS) {
    const legacy = await baseFrom(path.join(root, name, LEGACY_METADATA))
    if (legacy) return legacy
  }
  return undefined
}
