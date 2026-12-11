import fs from "fs"
import path from "path"
import { xdgData } from "xdg-basedir"

// Stops the v1 CLI once Kilo v2 has taken over this machine. Kilo v2 writes
// `<XDG data home>/kilo/v2-install.json` when the user confirms the move (or on a first
// v2 start without v1 data). v1 only checks that the file exists and never parses it to
// decide; the optional backup folder is read for the message alone.
//
// This module must stay light: it runs before any other bootstrap work, so it must not
// import `@opencode-ai/core/global` (which creates folders) or anything that opens kilo.db.
export namespace KiloMoved {
  // Distinct exit code that clients (VS Code, JetBrains, Kilo Desktop) map to their own
  // "moved to v2" message. 78 is EX_CONFIG in sysexits.h and is used nowhere else in Kilo.
  export const CODE = 78
  export const MESSAGE = "You've moved to v2, please update"
  export const RESTORE = "https://kilo.ai/docs/getting-started/restore-v1"
  export const FILE = "v2-install.json"
  // Set by a v1 client that must keep running after the move (v1 JetBrains).
  export const LEGACY = "KILO_V1_LEGACY"

  // Same data root as `Global.Path.data` in @opencode-ai/core/global, without its side effects.
  export function marker(home = xdgData) {
    if (!home) return
    return path.join(home.replace(/[\r\n]+/g, ""), "kilo", FILE)
  }

  export function detect(env: NodeJS.ProcessEnv = process.env, file = marker()) {
    if (env[LEGACY] === "1") return
    if (!file) return
    if (!fs.existsSync(file)) return
    return file
  }

  // A missing, unreadable or malformed field means no backup.
  export function backup(file: string) {
    // The marker belongs to Kilo v2 and may be mid-write or in a newer format; any read or
    // parse failure only drops the backup line from the message.
    const data = (() => {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8")) as unknown
      } catch {
        return undefined
      }
    })()
    if (!data || typeof data !== "object") return
    const migration = (data as { migration?: unknown }).migration
    if (!migration || typeof migration !== "object") return
    const info = (migration as { backup?: unknown }).backup
    if (!info || typeof info !== "object") return
    const dir = (info as { path?: unknown }).path
    if (typeof dir !== "string" || dir.trim() === "") return
    return dir
  }

  export function text(dir?: string) {
    const lines = [MESSAGE, `To go back to Kilo v1, follow the restore steps: ${RESTORE}`]
    if (dir) lines.push(`Your Kilo v1 backup folder: ${dir}`)
    return lines.join("\n") + "\n"
  }

  // Exits the process with CODE when the marker exists. Writes synchronously so the
  // message reaches a piped stderr before the process ends.
  export function check(env: NodeJS.ProcessEnv = process.env, file = marker()) {
    const found = detect(env, file)
    if (!found) return
    fs.writeSync(2, text(backup(found)))
    process.exit(CODE)
  }
}
