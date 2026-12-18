import * as path from "node:path"
import { canonicalizePath } from "./project/paths"
import { cleanHome } from "../util/env-paths"

function isFilesystemRoot(dir: string, api: typeof path.posix): boolean {
  if (!api.isAbsolute(dir)) return false
  return api.normalize(dir) === api.normalize(api.parse(dir).root)
}

/** Whether `dir` is exactly the home directory or a filesystem root. */
export function isRestrictedRoot(dir: string | undefined, home = cleanHome()): boolean {
  if (!dir) return false
  const value = path.win32.normalize(dir)
  const prefix = "\\\\?\\UNC\\"
  const windows = value.toUpperCase().startsWith(prefix) ? `\\\\${value.slice(prefix.length)}` : value
  if (isFilesystemRoot(dir, path.posix) || isFilesystemRoot(windows, path.win32)) return true
  const resolved = canonicalizePath(dir)
  if (isFilesystemRoot(resolved, path.posix) || isFilesystemRoot(resolved, path.win32)) return true
  const cleaned = home.replace(/[\r\n]+/g, "").trim()
  if (!cleaned) return false
  const same = (a: string, b: string) =>
    process.platform === "darwin" || process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b
  return same(resolved, canonicalizePath(cleaned))
}
