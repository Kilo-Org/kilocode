export * as KiloCustomTool from "./provenance.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Source } from "@opencode/schema/plugin"
import type { Context, Info } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect } from "effect"
import { Permission } from "../../permission.js"
import { effectiveName } from "../../tool/runtime.js"

export type CustomToolSource = "plugin" | "project"

const stamp = Symbol.for("@kilocode/custom-tool-source")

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

/** Stamp trusted custom provenance on a tool registration in place. */
export function stampCustomTool<T extends object>(tool: T, source: CustomToolSource): T {
  Object.defineProperty(tool, stamp, { value: source, enumerable: true, configurable: true })
  return tool
}

/** Copy a tool with trusted custom provenance, leaving the plugin-supplied object untouched. */
export function withCustomToolSource<T extends Info>(tool: T, source: CustomToolSource): T {
  return stampCustomTool({ ...tool }, source)
}

export function customToolSource(tool: unknown): CustomToolSource | undefined {
  if (typeof tool !== "object" || tool === null) return undefined
  const value = (tool as { [stamp]?: CustomToolSource })[stamp]
  return value === "plugin" || value === "project" ? value : undefined
}

/**
 * Assert permission for a custom tool at the execution boundary. Runs once per call for direct, Code Mode and
 * chained calls, independent of how an adapter wraps the handler across metadata-only updates.
 */
export function authorize(
  permission: Permission.Interface,
  tool: Info,
  context: Pick<Context, "sessionID" | "agent" | "messageID" | "id">,
): Effect.Effect<void, ToolFailure> {
  const source = customToolSource(tool)
  if (!source) return Effect.void
  const key = effectiveName(tool)
  const action = tool.options?.permission ?? key
  return permission
    .assert({
      sessionID: context.sessionID,
      agent: context.agent,
      action,
      resources: ["*"],
      save: ["*"],
      metadata: { origins: [{ kind: "custom", key, source }] },
      source: { type: "tool", messageID: context.messageID, id: context.id },
    })
    .pipe(
      Effect.mapError((error) => {
        if (error instanceof Permission.BlockedError) return new ToolFailure({ message: error.message, error })
        if (error instanceof Permission.CorrectedError) return new ToolFailure({ message: error.feedback, error })
        return new ToolFailure({ message: `Unable to execute ${action}`, error })
      }),
    )
}
