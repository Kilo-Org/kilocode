import { parse } from "jsonc-parser/lib/esm/main.js"
import { sessionSyncFiles } from "@opencode/util/kilocode/config/session-sync"
import { applyConfigEdits, isKiloConfigFile } from "./config-file-edit"
import type { ConfigEdit, ConfigScope } from "./protocol"
import { canonicalPath } from "./settings-paths"

const config = sessionSyncFiles(parse)
export const sessionSyncConfig = config.read

export function writeSessionSyncConfig(directory: string, panelTarget: string, edits: ConfigEdit[]) {
  return config.write(directory, async (target) => {
    const file = await canonicalPath(target.file)
    if (file !== panelTarget && edits.some((edit) => edit.path[0] !== "session_sync"))
      throw new Error("These edits target different global configuration files")
    if (!isKiloConfigFile(file)) throw new Error(`Refused a config write outside a Kilo config file: ${file}`)
    return { file, text: applyConfigEdits(target.text, edits) }
  })
}

/** Imports use the same host message as the switch. Validate the incoming value before any edit reaches disk. */
export function sessionSyncEdit(scope: ConfigScope, edits: ConfigEdit[]) {
  let enabled: boolean | undefined
  for (const edit of edits) {
    if (edit.path[0] !== "session_sync") continue
    if (scope !== "global" || edit.path.length !== 1 || typeof edit.value !== "boolean")
      throw new Error("session_sync must be a global boolean")
    enabled = edit.value
  }
  return enabled
}
