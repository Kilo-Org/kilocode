import { Environment } from "@opencode/core/environment/index"
import type { FileAccess } from "@opencode/core/file-access"
import { Skill } from "@opencode/core/skill"
import { Tool } from "@opencode/schema/tool"
import { Patch } from "@opencode/util/patch"
import { Effect, Result } from "effect"
import { assertMutablePath, MESSAGE } from "./protection"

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
  const request = toolTargets(tool, input, swarm)
  if (!request) return
  const targets = yield* Effect.forEach(request.paths, (file) => access.locate(file)).pipe(
    Effect.mapError((error) => new Tool.Error({ message: error.message, error })),
  )
  if (!request.read)
    yield* Effect.try({
      try: () => targets.forEach((target) => assertMutablePath(target.absolute)),
      catch: () => new Tool.Error({ message: MESSAGE }),
    })
  return {
    read: request.read,
    paths: targets.flatMap((target) => target.environment.id === Environment.localID ? [target.absolute] : []),
  }
})

// Shell commands and the programs they run are subject to their own permissions.
export function toolTargets(tool: string, input: unknown, swarm: boolean) {
  if (!isRecord(input)) return
  const path = typeof input.path === "string" ? input.path : undefined
  if (tool === "patch") {
    const paths = patchTargets(input.patchText)
    return paths.length ? { read: false, paths } : undefined
  }
  if (tool === "edit" || tool === "write") return path === undefined ? undefined : { read: false, paths: [path] }
  if (!swarm) return
  if (tool === "read" && path !== undefined && !Skill.isUri(path)) return { read: true, paths: [path] }
  if (tool !== "glob" && tool !== "grep") return
  const root = tool === "glob" && (path === "undefined" || path === "null") ? undefined : path
  return { read: true, paths: [root ?? "."] }
}

function patchTargets(text: unknown) {
  if (typeof text !== "string") return []
  const parsed = Patch.parse(text)
  if (Result.isFailure(parsed)) return []
  return parsed.success.flatMap((hunk) =>
    hunk.type === "update" && hunk.movePath ? [hunk.path, hunk.movePath] : [hunk.path],
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
