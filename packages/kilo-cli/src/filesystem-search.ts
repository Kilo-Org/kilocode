export * as KiloFileSystemSearch from "./filesystem-search"

import { allowed } from "@kilocode/kilo-plugin/indexing/root"
import { FileSystemSearch } from "@opencode/core/filesystem/search"
import { Location } from "@opencode/core/location"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"

function truthy(value?: string) {
  return value === "1" || value?.toLowerCase() === "true"
}

export function fffEnabled(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const value = env.OPENCODE_DISABLE_FFF ?? env.KILO_DISABLE_FFF
  if (value === undefined) return platform !== "win32"
  return !truthy(value)
}

export const layer = Layer.effect(
  FileSystemSearch.Service,
  Effect.gen(function* () {
    const search = yield* FileSystemSearch.Service
    const location = yield* Location.Service
    const global = yield* Global.Service
    return FileSystemSearch.Service.of({
      find: (input) => {
        if (!allowed(location.directory, global.home)) return Effect.succeed([])
        return search.find(input)
      },
    })
  }),
)

/**
 * Wraps `FileSystemSearch.configured(options)` so `fs.fff` (`KILO_DISABLE_FFF` / `OPENCODE_DISABLE_FFF`) is preserved
 * while blocking broad file enumeration (`file.find`) in the home directory and filesystem roots. Scoped file tools
 * (`read`, `list`, `write`, `glob`, `grep`) remain available.
 */
export function configured(options?: FileSystemSearch.Options) {
  const base = FileSystemSearch.configured(options).mapLayer((baseLayer) => baseLayer)
  return makeLocationNode({
    service: FileSystemSearch.Service,
    layer,
    deps: [base, Location.node, Global.node],
  })
}

export const node = configured({ fff: fffEnabled() })
