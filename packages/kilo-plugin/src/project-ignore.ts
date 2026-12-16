import { canonicalize } from "@kilocode/sandbox/path"
import { Environment } from "@opencode/core/environment/index"
import { EnvironmentPath } from "@opencode/core/environment/path"
import { Flag } from "@opencode/core/flag"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { scopedText } from "@opencode/core/kilocode/config/project-markdown"
import { Wildcard } from "@opencode/core/util/wildcard"
import { define } from "@opencode/plugin/effect/plugin"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Option } from "effect"
import path from "node:path"

// These are permission wildcards: * crosses directory boundaries. Exceptions are applied after denies.
export function ignoredPaths(text: string, platform = process.platform) {
  const rules = new Map([["*", false]])
  const exceptions: string[] = []
  for (const line of text.split("\n")) {
    const pattern = line.trim()
    if (!pattern || pattern.startsWith("#")) continue
    const negated = pattern.startsWith("!")
    const glob = (negated ? pattern.slice(1) : pattern)
      .replace(/\/$/, "/*")
      .replace(/^\//, "")
      .replaceAll("**/", "*")
      .replace(/\/\*\*$/, "/*")
    if (negated) exceptions.push(glob)
    else rules.set(glob, true)
  }
  // Reassigning an existing pattern preserves its position relative to later, more specific rules.
  for (const glob of exceptions) rules.set(glob, false)
  const ordered = [...rules]
  const ignoreCase = platform === "darwin" || platform === "win32"
  return (resource: string) => ordered.findLast(([pattern]) => Wildcard.match(resource, pattern, ignoreCase))?.[1] === true
}

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

async function policy(root: string, directory: string) {
  try {
    const text = await scopedText(root, path.join(directory, ".kilocodeignore"))
    if (text.trim()) return ignoredPaths(text)
  } catch (error) {
    if (!missing(error)) throw error
  }
}

export const deniedResource = Effect.fnUntraced(function* (
  root: string,
  cwd: string,
  resources: readonly string[],
  directory = root,
  machines = false,
) {
  const sources = directory === root ? [root] : [root, directory]
  const rules = (yield* Effect.tryPromise(() => Promise.all(sources.map((source) => policy(root, source))))).filter(
    (rule) => rule !== undefined,
  )
  if (!rules.length) return
  const ignored = (file: string) => FSUtil.contains(root, file) && rules.some((rule) => rule(path.relative(root, file)))
  for (const resource of resources) {
    // Virtual skill URIs and machine-qualified resources are not paths in this repository.
    if (resource.startsWith("skill://") || (machines && EnvironmentPath.parse(resource.replace("://", ":/")))) continue
    const absolute = path.resolve(cwd, resource)
    if (ignored(absolute)) return resource
    const real = yield* canonicalize(absolute)
    if (ignored(real)) return resource
  }
})

export const ProjectIgnorePlugin = define({
  id: "kilocode.project-ignore",
  effect: Effect.fn(function* (ctx) {
    if (ctx.location.workspaceID) return
    const discovery = yield* Effect.serviceOption(InstructionDiscovery.Service)
    if (Option.isNone(discovery) || !discovery.value.project) return
    const flags = yield* Effect.serviceOption(Flag.Service)
    const project = ctx.location.project.directory
    const root = project === path.parse(project).root ? ctx.location.directory : project
    yield* ctx.permission.hook("evaluate", (event) =>
      Effect.gen(function* () {
        if (event.effect === "deny" || (event.action !== "read" && event.action !== "edit")) return
        const cwd = yield* Environment.CurrentWorkingDirectory
        const directory = cwd?.environment.id === Environment.localID ? cwd.absolute : ctx.location.directory
        const machines = Option.isSome(flags) && (yield* flags.value.enabled("machines"))
        const reason = yield* deniedResource(root, directory, event.resources, ctx.location.directory, machines).pipe(
          Effect.map((resource) =>
            resource === undefined ? undefined : `.kilocodeignore denies ${event.action} access to ${resource}`,
          ),
          Effect.orElseSucceed(() => "Could not evaluate repository .kilocodeignore"),
        )
        if (!reason) return
        event.effect = "deny"
        event.message = reason
      }),
    )
  }),
})
