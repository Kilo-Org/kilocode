import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { FileSystemSearch } from "@opencode/core/filesystem/search"
import { Location } from "@opencode/core/location"
import { AbsolutePath, RelativePath } from "@opencode/core/schema"
import { FileSystem } from "@opencode/schema/filesystem"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"
import { KiloFileSystemSearch } from "../src/filesystem-search"

function makeLocation(directory: string) {
  return Location.Service.of({
    directory: AbsolutePath.make(directory),
    project: {
      id: "prj-test" as never,
      directory: AbsolutePath.make(directory),
      canonical: AbsolutePath.make(directory),
    },
  } as Location.Interface)
}

function runGuarded(input: { directory: string; home: string; inner: () => Effect.Effect<FileSystem.Entry[]> }) {
  const layer = KiloFileSystemSearch.layer.pipe(
    Layer.provide(Layer.succeed(FileSystemSearch.Service, { find: () => input.inner() })),
    Layer.provide(Layer.succeed(Location.Service, makeLocation(input.directory))),
    Layer.provide(Layer.succeed(Global.Service, Global.make({ home: input.home }))),
  )
  return Effect.runPromise(
    Effect.gen(function* () {
      const search = yield* FileSystemSearch.Service
      return yield* search.find({ query: "file" })
    }).pipe(Effect.provide(layer)),
  )
}

describe("KiloFileSystemSearch", () => {
  test("blocks broad search for filesystem roots, home directory, and symlinks to them", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-fs-search-"))
    const root = path.parse(tmp).root
    const project = path.join(tmp, "project")
    const homeAlias = path.join(tmp, "home-alias")
    const rootAlias = path.join(tmp, "root-alias")
    const kind = process.platform === "win32" ? "junction" : "dir"
    await fs.mkdir(project)
    await fs.writeFile(path.join(project, "file.ts"), "export const ok = true\n")
    await fs.symlink(tmp, homeAlias, kind)
    await fs.symlink(root, rootAlias, kind)

    let calls = 0
    const inner = () => {
      calls++
      return Effect.succeed([FileSystem.Entry.make({ path: RelativePath.make("file.ts"), type: "file" })])
    }

    try {
      for (const directory of [root, tmp, homeAlias, rootAlias]) {
        const result = await runGuarded({ directory, home: tmp, inner })
        expect(result).toEqual([])
      }
      expect(calls).toBe(0)

      const allowedResult = await runGuarded({ directory: project, home: tmp, inner })
      expect(allowedResult.map((item) => item.path)).toEqual([RelativePath.make("file.ts")])
      expect(calls).toBe(1)

      // Exercise the real composed node against the project directory (finds real file) and home directory (returns []).
      const realProjectLayer = LayerNode.compile(KiloFileSystemSearch.node, {
        replacements: [
          Location.node.replace(Layer.succeed(Location.Service, makeLocation(project))),
          Global.node.replace(Layer.succeed(Global.Service, Global.make({ home: tmp }))),
        ],
      })
      const realFound = await Effect.runPromise(
        Effect.gen(function* () {
          const search = yield* FileSystemSearch.Service
          return yield* search.find({ query: "file", type: "file" })
        }).pipe(Effect.provide(realProjectLayer)),
      )
      expect(realFound.map((item) => item.path)).toEqual([RelativePath.make("file.ts")])

      const realHomeLayer = LayerNode.compile(KiloFileSystemSearch.node, {
        replacements: [
          Location.node.replace(Layer.succeed(Location.Service, makeLocation(tmp))),
          Global.node.replace(Layer.succeed(Global.Service, Global.make({ home: tmp }))),
        ],
      })
      const realHomeFound = await Effect.runPromise(
        Effect.gen(function* () {
          const search = yield* FileSystemSearch.Service
          return yield* search.find({ query: "file", type: "file" })
        }).pipe(Effect.provide(realHomeLayer)),
      )
      expect(realHomeFound).toEqual([])
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test("re-checks symlink targets on each find call", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-fs-recheck-"))
    const project = path.join(tmp, "project")
    const alias = path.join(tmp, "alias")
    const kind = process.platform === "win32" ? "junction" : "dir"
    await fs.mkdir(project)
    await fs.symlink(project, alias, kind)

    let calls = 0
    const layer = KiloFileSystemSearch.layer.pipe(
      Layer.provide(
        Layer.succeed(FileSystemSearch.Service, {
          find: () =>
            Effect.sync(() => {
              calls++
              return [FileSystem.Entry.make({ path: RelativePath.make("a.ts"), type: "file" })]
            }),
        }),
      ),
      Layer.provide(Layer.succeed(Location.Service, makeLocation(alias))),
      Layer.provide(Layer.succeed(Global.Service, Global.make({ home: tmp }))),
    )

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const search = yield* FileSystemSearch.Service
          expect((yield* search.find({ query: "a" })).map((item) => item.path)).toEqual([RelativePath.make("a.ts")])
          expect(calls).toBe(1)

          yield* Effect.promise(() => fs.unlink(alias).then(() => fs.symlink(tmp, alias, kind)))
          expect(yield* search.find({ query: "a" })).toEqual([])
          expect(calls).toBe(1)
        }).pipe(Effect.provide(layer)),
      )
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test("preserves KILO_DISABLE_FFF and OPENCODE_DISABLE_FFF selection", () => {
    expect(KiloFileSystemSearch.fffEnabled({}, "darwin")).toBe(true)
    expect(KiloFileSystemSearch.fffEnabled({}, "linux")).toBe(true)
    expect(KiloFileSystemSearch.fffEnabled({}, "win32")).toBe(false)
    expect(KiloFileSystemSearch.fffEnabled({ OPENCODE_DISABLE_FFF: "1" }, "darwin")).toBe(false)
    expect(KiloFileSystemSearch.fffEnabled({ OPENCODE_DISABLE_FFF: "true" }, "darwin")).toBe(false)
    expect(KiloFileSystemSearch.fffEnabled({ OPENCODE_DISABLE_FFF: "TRUE" }, "darwin")).toBe(false)
    expect(KiloFileSystemSearch.fffEnabled({ OPENCODE_DISABLE_FFF: "0" }, "win32")).toBe(true)
    expect(KiloFileSystemSearch.fffEnabled({ KILO_DISABLE_FFF: "1" }, "darwin")).toBe(false)
    expect(KiloFileSystemSearch.fffEnabled({ KILO_DISABLE_FFF: "false" }, "win32")).toBe(true)
  })
})
