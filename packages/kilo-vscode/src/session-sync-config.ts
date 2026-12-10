import { readFile } from "node:fs/promises"
import path from "node:path"
import { parse, type ParseError } from "jsonc-parser/lib/esm/main.js"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import type { ConfigEdit, ConfigScope } from "./protocol"

function preference(text: string): boolean | undefined {
  const errors: ParseError[] = []
  const value: unknown = parse(text, errors, { allowTrailingComma: true, allowEmptyContent: true })
  if (errors.length || (value !== undefined && (value === null || typeof value !== "object" || Array.isArray(value))))
    throw new Error("Invalid global configuration")
  const enabled = (value as Record<string, unknown> | undefined)?.session_sync
  if (enabled !== undefined && typeof enabled !== "boolean") throw new Error("session_sync must be a boolean")
  return enabled
}

/** Match the sync service: validate both files, inherit the last explicit value, write the last existing file. */
export async function sessionSyncConfig(directory: string) {
  let target = { file: path.join(directory, KiloConfigFiles.names.at(-1)!), text: "" }
  let enabled = true
  for (const name of KiloConfigFiles.names) {
    const file = path.join(directory, name)
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (text === undefined) continue
    enabled = preference(text) ?? enabled
    target = { file, text }
  }
  return { ...target, enabled }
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
