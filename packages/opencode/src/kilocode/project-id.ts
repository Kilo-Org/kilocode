import { Cache, Context, Effect, Layer } from "effect"
import { Instance } from "@/kilocode/instance"
import { registerDisposer } from "@/effect/instance-registry"
import { makeRuntime } from "@/effect/run-service"
import path from "path"

/**
 * Normalize a project identifier: extract repo name from git URLs, truncate to 100 chars
 * @param input - Raw project identifier (URL or plain string)
 * @returns Normalized project ID
 */
function normalizeProjectId(input: string): string {
  const trimmed = input.trim()

  // Try parsing as URL (handles http://, https://, ssh://)
  try {
    const url = new URL(trimmed)
    // Extract last path segment and remove .git extension
    const pathname = url.pathname.replace(/\.git$/i, "")
    const parts = pathname.split("/").filter(Boolean)
    const repo = parts[parts.length - 1]
    return repo ? repo.slice(-100) : trimmed.slice(-100)
  } catch {
    // Not a standard URL - check for git@host:org/repo format (SCP-like syntax)
    const scpPattern = /^git@[^:]+:(.+)/i
    const match = scpPattern.exec(trimmed)
    if (match) {
      const pathPart = match[1].replace(/\.git$/i, "")
      const parts = pathPart.split("/").filter(Boolean)
      const repo = parts[parts.length - 1]
      return repo ? repo.slice(-100) : trimmed.slice(-100)
    }
  }

  // Plain string - return as-is, truncated to 100 chars
  return trimmed.slice(-100)
}

/**
 * Read project ID from .kilo/config.json, falling back to .kilocode/config.json
 * @param directory - Project directory
 * @returns Normalized project ID or undefined
 */
async function getProjectIdFromConfig(directory: string): Promise<string | undefined> {
  // Check .kilo first, then legacy .kilocode
  for (const dir of [".kilo", ".kilocode"]) {
    const file = Bun.file(path.join(directory, dir, "config.json"))
    const text = await file.text().catch(() => undefined)
    if (!text) continue

    try {
      const parsed = JSON.parse(text)
      const id = parsed?.project?.id
      // Trim whitespace/newlines to ensure valid HTTP header value
      if (typeof id === "string" && id.trim()) return normalizeProjectId(id)
    } catch {
      // Malformed JSON - try next location
    }
  }
  return undefined
}

/**
 * Read git origin remote URL using git command
 * @param directory - Project directory
 * @returns Normalized project ID from git origin URL or undefined
 */
async function getProjectIdFromGit(directory: string): Promise<string | undefined> {
  // Spawn git directly with stdin ignored. Bun.$ deadlocks on Windows while
  // an ACP stdin reader is active, stalling the first prompt (#17772).
  // The git command still handles worktrees correctly.
  const url = await (async () => {
    const proc = Bun.spawn(["git", "config", "--get", "remote.origin.url"], {
      cwd: directory,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    })
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return code === 0 ? text.trim() : undefined
  })().catch(() => undefined)

  return url ? normalizeProjectId(url) : undefined
}

/**
 * Resolve project ID with priority: .kilo/config.json -> .kilocode/config.json -> git origin URL
 * @returns Normalized project ID or undefined
 */
async function resolveProjectId(dir: string): Promise<string | undefined> {
  // Priority 1: .kilo/config.json (falls back to .kilocode/config.json)
  const id = await getProjectIdFromConfig(dir)
  if (id) return id

  // Priority 2: git origin URL
  return getProjectIdFromGit(dir)
}

export namespace KiloProjectID {
  export interface Interface {
    readonly get: () => Effect.Effect<string | undefined>
  }

  export class Service extends Context.Service<Service, Interface>()("@kilocode/KiloProjectID") {}

  export const layer = Layer.effect(
    Service,
    Effect.gen(function* () {
      const cache = yield* Cache.make<string, string | undefined>({
        capacity: Number.POSITIVE_INFINITY,
        lookup: (directory) => Effect.promise(() => resolveProjectId(directory)),
      })
      const off = registerDisposer((directory) => Effect.runPromise(Cache.invalidate(cache, directory)))
      yield* Effect.addFinalizer(() => Effect.sync(off))

      return Service.of({
        get: () => Cache.get(cache, Instance.directory),
      })
    }),
  )

  export const defaultLayer = layer
}

const { runPromise } = makeRuntime(KiloProjectID.Service, KiloProjectID.defaultLayer)

/**
 * Get the project ID for the current Instance context (cached per-project)
 * @returns Normalized project ID or undefined
 */
export async function getKiloProjectId(): Promise<string | undefined> {
  return runPromise((svc) => svc.get())
}
