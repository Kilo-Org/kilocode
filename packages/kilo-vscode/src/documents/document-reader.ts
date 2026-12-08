import * as fs from "fs"
import * as os from "os"
import * as path from "path"

const MAX_TEXT_BYTES = 2_000_000
const MAX_IMAGE_BYTES = 5_000_000

export type DocumentResult =
  | { file: string; kind: "text"; content: string }
  | { file: string; kind: "image"; mime: string; data: string }
  | { error: string }

/**
 * Whether `resolved` is `root` or lives inside it.
 *
 * Windows and default macOS filesystems are case-insensitive, and
 * `fs.realpathSync` keeps the case of its input instead of normalizing it, so an
 * absolute file path can arrive with a different case than the session
 * directory. Compare folded on those platforms, matching the package's
 * `samePath` policy, and exactly on Linux, where case can name two real paths.
 */
export function isInsideWorktree(
  root: string,
  resolved: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const fold = platform === "win32" || platform === "darwin"
  const sep = platform === "win32" ? path.win32.sep : path.sep
  const base = fold ? root.toLowerCase() : root
  const target = fold ? resolved.toLowerCase() : resolved
  return target === base || target.startsWith(base + sep)
}

/**
 * Canonical plans dir for non-git projects, mirroring the CLI's
 * `Global.Path.data` resolution (`XDG_DATA_HOME` or `~/.local/share`, same
 * fallback pattern as `config-file.ts` and `cli-resources.ts`). For non-git
 * projects plan files legitimately live here, outside the worktree, and the
 * CLI's plan-file logic already admits the dir — see #14588.
 */
export function plansDir(dataHome = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share")): string {
  return path.join(dataHome, "kilo", "plans")
}

/**
 * Canonical plans dir for git repositories (`<projectRoot>/.kilo/plans`),
 * mirroring `Session.plan` in `packages/opencode`. In worktree sessions, plans
 * are stored under the main repository root rather than the worktree checkout.
 */
export function projectPlansDir(projectRoot: string): string {
  return path.join(projectRoot, ".kilo", "plans")
}

/**
 * Resolve `file` if it points to an existing entry inside `<projectRoot>/.kilo/plans`.
 * Accepts both relative paths (e.g. `.kilo/plans/123-plan.md`) and absolute paths
 * under that directory. Real paths are compared so symlinks and `..` segments
 * cannot escape `.kilo/plans`.
 */
export function resolveProjectPlan(projectRoot: string | undefined, file: string): string | undefined {
  if (!projectRoot || !file) return undefined
  const dir = projectPlansDir(projectRoot)
  if (!fs.existsSync(dir)) return undefined
  try {
    const realDir = fs.realpathSync(dir)
    const target = path.isAbsolute(file) ? file : path.resolve(projectRoot, file)
    const resolved = fs.realpathSync(target)
    if (resolved === realDir || !isInsideWorktree(realDir, resolved)) return undefined
    return resolved
  } catch {
    return undefined
  }
}

/** Whether `resolved` lives in the canonical plans dir (realpath-folded for tmpfs/symlink cases). */
function isPlan(resolved: string): boolean {
  const dir = plansDir()
  if (!fs.existsSync(dir)) return false
  return isInsideWorktree(fs.realpathSync(dir), resolved)
}

function mime(file: string): string | undefined {
  const ext = path.extname(file).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg"
  if (ext === ".gif") return "image/gif"
  if (ext === ".webp") return "image/webp"
  if (ext === ".svg") return "image/svg+xml"
  return undefined
}

export function readDocument(root: string, file: string, projectRoot?: string): DocumentResult {
  if (!file) return { error: "Invalid document path." }

  try {
    const base = fs.realpathSync(root)
    const target = path.isAbsolute(file) ? file : path.resolve(root, file)
    let resolved: string | undefined
    let inside = false
    let projectPlan = false
    try {
      resolved = fs.realpathSync(target)
      inside = isInsideWorktree(base, resolved)
    } catch (err) {
      resolved = resolveProjectPlan(projectRoot, file)
      if (!resolved) throw err
      projectPlan = true
    }
    if (!inside && !projectPlan) {
      projectPlan = resolveProjectPlan(projectRoot, resolved) !== undefined
    }
    if (!inside && !projectPlan && !isPlan(resolved)) return { error: "Document is outside the worktree." }

    const stat = fs.statSync(resolved)
    if (!stat.isFile()) return { error: "Document is not a file." }

    const type = mime(resolved)
    const limit = type ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES
    if (stat.size > limit) return { error: "Document is too large to preview." }

    const relative = inside
      ? path.relative(base, resolved).split(path.sep).join("/")
      : projectPlan && projectRoot
        ? path.relative(fs.realpathSync(projectRoot), resolved).split(path.sep).join("/")
        : resolved
    if (type) return { file: relative, kind: "image", mime: type, data: fs.readFileSync(resolved).toString("base64") }

    const content = fs.readFileSync(resolved)
    if (content.includes(0)) return { error: "Binary files cannot be previewed." }
    return { file: relative, kind: "text", content: content.toString("utf8") }
  } catch (error) {
    console.error("[Kilo New] AgentManagerProvider: Cannot read document:", error)
    return { error: "Document could not be read." }
  }
}
