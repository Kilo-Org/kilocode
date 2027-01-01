import { ToolFailure } from "@opencode/ai/effect"
import type { Source } from "@opencode/schema/plugin"
import type { Info } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect } from "effect"
import { Permission } from "../../permission.js"
import { effectiveName } from "../../tool/runtime.js"

export type CustomToolSource = "plugin" | "project"

const stamp = Symbol.for("@kilocode/custom-tool-source")
const guarded = new WeakMap<object, { action: string; source: CustomToolSource; permission: Permission.Interface }>()

/**
 * Classify a configured plugin's generated source as a custom tool source. Host built-ins (internal or SDK
 * plugins) are not custom. A local plugin is `project` only when its physical directory is inside the Location's
 * worktree or canonical checkout; packages and other local paths are `plugin`.
 */
export function pluginToolSource(
  source: Source | undefined,
  project: { readonly directory: string; readonly canonical: string },
): CustomToolSource | undefined {
  if (source?.type === "package") return "plugin"
  if (source?.type !== "local") return undefined
  const resolved = FSUtil.resolve(source.path)
  return [project.directory, project.canonical].some((root) => FSUtil.contains(FSUtil.resolve(root), resolved))
    ? "project"
    : "plugin"
}

/**
 * Wrap a registered plugin tool with its trusted custom source and a permission assert carrying the custom origin.
 * The wrapper runs before the tool handler on every call, including nested Code Mode calls.
 */
export function customPluginTool(
  tool: Info,
  source: CustomToolSource,
  permission: Permission.Interface,
  action = effectiveName(tool),
): Info {
  const execute = tool.execute
  const existing = guarded.get(execute)
  const guardedExecute: Info["execute"] =
    existing?.action === action && existing.source === source && existing.permission === permission
      ? execute
      : (input, context) =>
          Effect.gen(function* () {
            yield* permission.assert({
              sessionID: context.sessionID,
              agent: context.agent,
              action,
              resources: ["*"],
              save: ["*"],
              metadata: { origins: [{ kind: "custom", key: action, source }] },
              source: { type: "tool", messageID: context.messageID, id: context.id },
            }).pipe(
              Effect.mapError((error) => {
                if (error instanceof Permission.BlockedError) return new ToolFailure({ message: error.message, error })
                if (error instanceof Permission.CorrectedError) return new ToolFailure({ message: error.feedback, error })
                return new ToolFailure({ message: `Unable to execute ${action}`, error })
              }),
            )
            return yield* execute(input, context)
          })
  if (guardedExecute !== execute) guarded.set(guardedExecute, { action, source, permission })
  const stamped = { ...tool, execute: guardedExecute }
  Object.defineProperty(stamped, stamp, { value: source, enumerable: true })
  return stamped
}

export function customToolSource(tool: unknown): CustomToolSource | undefined {
  if (typeof tool !== "object" || tool === null) return undefined
  const value = (tool as { [stamp]?: CustomToolSource })[stamp]
  return value === "plugin" || value === "project" ? value : undefined
}
