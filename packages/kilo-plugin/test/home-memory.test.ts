import { expect } from "bun:test"
import { Flag } from "@opencode/core/flag"
import { Plugin } from "@opencode/core/plugin"
import { HomeMemoryPlugin } from "@opencode/core/plugin/home-memory"
import { PluginHost } from "@opencode/core/plugin/host"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Effect } from "effect"
import path from "node:path"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { KiloHomeMemory } from "../src/home-memory"

const it = testEffect(PluginTestLayer)

it.live("keeps the home workspace discoverable without repeating its root or overriding user references", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const host = yield* PluginHost.make(plugins, "test")
    const global = yield* Global.Service
    yield* HomeMemoryPlugin.Plugin.effect(host).pipe(Effect.provide(Flag.testLayer([], { overrides: "home_memory" })))
    yield* KiloHomeMemory.effect(host)
    const files = (yield* host.reference.list()).data.find((item) => item.name === "files")
    expect(files?.path).toBe(AbsolutePath.make(path.join(global.data, "files")))
    expect(files?.description).not.toContain(global.data)
    expect(files?.description).toContain("memory/projects/<name>/")
    expect(files?.description).toContain(path.join(global.config, "skills", "<name>", "SKILL.md"))

    yield* host.reference.transform((editor) => editor.add("files", { type: "local", path: host.location.directory }))
    const configured = (yield* host.reference.list()).data.find((item) => item.name === "files")
    expect(configured?.path).toBe(host.location.directory)
    expect(configured?.description).toBeUndefined()
  }).pipe(Effect.provide(tempGlobalLayer)),
)

it.live("does not introduce a files reference when home memory is off", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const host = yield* PluginHost.make(plugins, "test")
    yield* HomeMemoryPlugin.Plugin.effect(host).pipe(Effect.provide(Flag.testLayer([], { overrides: "-home_memory" })))
    yield* KiloHomeMemory.effect(host)
    expect((yield* host.reference.list()).data.some((item) => item.name === "files")).toBe(false)
  }).pipe(Effect.provide(tempGlobalLayer)),
)
