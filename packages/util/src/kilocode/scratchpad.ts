export * as ScratchpadPath from "./scratchpad.js"

import { lstatSync } from "node:fs"
import path from "node:path"

export function root(data: string) {
  return path.join(data, "scratchpads")
}

export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id)
}

export function directory(data: string, id: string) {
  if (!validId(id)) return undefined
  return path.join(root(data), id)
}

// A symlink at either level would make a different folder the trusted root for every relative check.
export function safeDirectory(dir: string, allowMissing = false) {
  return [path.dirname(dir), dir].every(
    (part) => lstatSync(part, { throwIfNoEntry: false })?.isDirectory() ?? allowMissing,
  )
}
