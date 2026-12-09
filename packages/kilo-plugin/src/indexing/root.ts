import { realpathSync } from "node:fs"
import os from "os"
import path from "path"
import { KiloIndexingRpc } from "@opencode/schema/kilocode/indexing"

export const message = KiloIndexingRpc.RESTRICTED_ROOT_MESSAGE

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

function clean(value: string | undefined) {
  if (value === undefined) return undefined
  const stripped = value.replace(/[\r\n]+/g, "").trim()
  return stripped || undefined
}

function defaultHome() {
  return (
    clean(process.env.KILO_TEST_HOME) ??
    clean(process.env.OPENCODE_TEST_HOME) ??
    clean(process.env.OPENCODE_HOME_DIR) ??
    clean(os.homedir()) ??
    ""
  )
}

/** False for a filesystem root or the home directory, where indexing would walk the whole disk. */
export function allowed(directory: string, home?: string) {
  const value = path.win32.normalize(directory)
  const prefix = "\\\\?\\UNC\\"
  const windows = value.toUpperCase().startsWith(prefix) ? `\\\\${value.slice(prefix.length)}` : value
  if (root(directory, path.posix) || root(windows, path.win32)) return false
  const resolved = real(directory)
  if (root(resolved, path)) return false
  const cleaned = clean(home) ?? defaultHome()
  if (!cleaned) return false
  const base = real(cleaned)
  if (process.platform === "win32" || process.platform === "darwin") {
    return resolved.toLowerCase() !== base.toLowerCase()
  }
  return resolved !== base
}
