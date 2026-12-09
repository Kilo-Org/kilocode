export * as KiloFileSystemSearch from "./filesystem-search"

import { allowed } from "@kilocode/kilo-plugin/indexing/root"
import { FileSystemSearch } from "@opencode/core/filesystem/search"
import { Location } from "@opencode/core/location"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"

const base = FileSystemSearch.node.mapLayer((layer) => layer)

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
 * Blocks broad file indexing (`file.find`) in the home directory and filesystem roots so neither FFF nor Ripgrep
 * enumerates the whole disk. Scoped file tools (`read`, `list`, `write`, `glob`, `grep`) remain available.
 */
export const node = makeLocationNode({
  service: FileSystemSearch.Service,
  layer,
  deps: [base, Location.node, Global.node],
})
