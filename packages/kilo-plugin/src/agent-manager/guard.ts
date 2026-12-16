import { Environment } from "@opencode/core/environment/index"
import type { FileAccess } from "@opencode/core/file-access"
import { Skill } from "@opencode/core/skill"
import { Tool } from "@opencode/schema/tool"
import { Patch } from "@opencode/util/patch"
import { Effect, Result } from "effect"
import { assertMutablePath, MESSAGE } from "./protection"

// Only these tools expose their write targets. This guard is not a filesystem sandbox:
// shell commands and the programs they run are subject to their own permissions.
const mutations = new Set(["patch", "edit", "write"])
const reads = new Set(["read", "grep", "glob"])

/**
 * Resolve once for both guards, using the same session cwd and machine rules as the file tools.
 * Only local paths can refer to this host's scratchpads.
 */
export const guard = Effect.fn("AgentManager.guard")(function* (
  access: FileAccess.Interface,
  tool: string,
  input: unknown,
  swarm: boolean,
) {
  const read = swarm && reads.has(tool)
  const paths = read ? readTargets(tool, input) : mutationTargets(tool, input)
  if (!paths.length) return
  const targets = yield* Effect.forEach(paths, (file) => access.locate(file)).pipe(
    Effect.mapError((error) => new Tool.Error({ message: error.message, error })),
  )
  if (!read)
    yield* Effect.try({
      try: () => targets.forEach((target) => assertMutablePath(target.absolute)),
      catch: () => new Tool.Error({ message: MESSAGE }),
    })
  return {
    read,
    paths: targets.flatMap((target) => target.environment.id === Environment.localID ? [target.absolute] : []),
  }
})

function readTargets(tool: string, input: unknown) {
  if (!isRecord(input)) return []
  if (tool === "read") return typeof input.path === "string" && !Skill.isUri(input.path) ? [input.path] : []
  if (tool === "glob" && (input.path === "undefined" || input.path === "null")) return ["."]
  return [typeof input.path === "string" ? input.path : "."]
}

export function mutationTargets(tool: string, input: unknown) {
  if (!mutations.has(tool) || !isRecord(input)) return []
  if (tool !== "patch") return typeof input.path === "string" ? [input.path] : []
  if (typeof input.patchText !== "string") return []
  const parsed = Patch.parse(input.patchText)
  if (Result.isFailure(parsed)) return []
  return parsed.success.flatMap((hunk) =>
    hunk.type === "update" && hunk.movePath ? [hunk.path, hunk.movePath] : [hunk.path],
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
