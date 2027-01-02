import * as fs from "fs"
import * as path from "path"

const GIT_METADATA = "kilo-agent-manager-metadata.json"
const LEGACY_METADATA = "metadata.json"
const DIRS = [".kilo", ".kilocode"]

async function gitDir(root: string): Promise<string | undefined> {
  const file = path.join(root, ".git")
  const stat = await fs.promises.stat(file).catch(() => undefined)
  if (!stat) return undefined
  if (stat.isDirectory()) return file
  if (!stat.isFile()) return undefined
  const content = await fs.promises.readFile(file, "utf-8")
  const match = content.match(/^gitdir:\s*(.+)$/m)
  if (!match) return undefined
  return path.resolve(root, match[1].trim())
}

async function baseFrom(file: string): Promise<string | undefined> {
  try {
    const data = JSON.parse(await fs.promises.readFile(file, "utf-8")) as {
      parentBranch?: unknown
      remote?: unknown
    }
    if (typeof data.parentBranch !== "string" || !data.parentBranch) return undefined
    if (typeof data.remote === "string" && data.remote) return `${data.remote}/${data.parentBranch}`
    return data.parentBranch
  } catch {
    return undefined
  }
}

/**
 * Resolve the base ref recorded for an Agent Manager worktree directory.
 * Returns undefined for ordinary checkouts or unreadable metadata.
 */
export async function readWorktreeBase(root: string): Promise<string | undefined> {
  const dir = await gitDir(root)
  if (dir) {
    const base = await baseFrom(path.join(dir, GIT_METADATA))
    if (base) return base
  }
  for (const name of DIRS) {
    const base = await baseFrom(path.join(root, name, LEGACY_METADATA))
    if (base) return base
  }
  return undefined
}
