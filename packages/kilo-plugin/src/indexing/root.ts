import { realpathSync } from "node:fs"
import os from "os"
import path from "path"

export const message =
  "Automatic indexing is disabled in home and filesystem root directories. Open a project folder to enable indexing. File tools remain available."

function root(directory: string, api: typeof path.posix) {
  if (!api.isAbsolute(directory)) return false
  return api.normalize(directory) === api.normalize(api.parse(directory).root)
}

function real(directory: string) {
  try {
    return realpathSync.native(directory)
  } catch {
    return path.resolve(directory)
  }
}

function defaultHome() {
  return process.env.KILO_TEST_HOME ?? process.env.OPENCODE_TEST_HOME ?? process.env.OPENCODE_HOME_DIR ?? os.homedir()
}

/** False for a filesystem root or the home directory, where indexing would walk the whole disk. */
export function allowed(directory: string, home = defaultHome()) {
  const value = path.win32.normalize(directory)
  const prefix = "\\\\?\\UNC\\"
  const windows = value.toUpperCase().startsWith(prefix) ? `\\\\${value.slice(prefix.length)}` : value
  if (root(directory, path.posix) || root(windows, path.win32)) return false
  const resolved = real(directory)
  if (root(resolved, path)) return false
  const cleaned = home.replace(/[\r\n]+/g, "").trim()
  if (!cleaned) return true
  const base = real(cleaned)
  if (process.platform === "win32" || process.platform === "darwin") {
    return resolved.toLowerCase() !== base.toLowerCase()
  }
  return resolved !== base
}
