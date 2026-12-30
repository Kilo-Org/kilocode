import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/unstable/http"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import path from "path"
import { pathToFileURL } from "url"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Config } from "../../src/config/config"
import { Env } from "../../src/env"
import { Git } from "../../src/git" // kilocode_change
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { Plugin } from "../../src/plugin/index"
import { GlobalBus } from "../../src/bus/global" // kilocode_change

import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Auth } from "../../src/auth"
import { Account } from "../../src/account/account"
import { Npm } from "@opencode-ai/core/npm"

const configLayer = AppNodeBuilder.build(Config.node, [
  [Auth.node, AuthTest.empty],
  [Account.node, AccountTest.empty],
  [Npm.node, NpmTest.noop],
])
const it = testEffect(
  Layer.mergeAll(
    AppNodeBuilder.build(Plugin.node, [
      [Config.node, configLayer],
      [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true })],
    ]),
    AppNodeBuilder.build(CrossSpawnSpawner.node),
    configLayer, // kilocode_change
  ),
)
const systemHook = "experimental.chat.system.transform"

function withProject<A, E, R>(source: string, self: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const test = yield* TestInstance
    const file = path.join(test.directory, "plugin.ts")
    yield* Effect.all(
      [
        Effect.promise(() => Bun.write(file, source)),
        Effect.promise(() =>
          Bun.write(
            path.join(test.directory, "opencode.json"),
            JSON.stringify(
              {
                $schema: "https://opencode.ai/config.json",
                plugin: [pathToFileURL(file).href],
              },
              null,
              2,
            ),
          ),
        ),
      ],
      { discard: true, concurrency: 2 },
    )
    return yield* self
  })
}

const triggerSystemTransform = Effect.fn("PluginTriggerTest.triggerSystemTransform")(function* () {
  const plugin = yield* Plugin.Service
  const out = { system: [] as string[] }
  yield* plugin.trigger(
    systemHook,
    {
      model: {
        providerID: ProviderV2.ID.anthropic,
        modelID: ModelV2.ID.make("claude-sonnet-4-6"),
      },
    },
    out,
  )
  return out.system
})

describe("plugin.trigger", () => {
  it.instance("runs synchronous hooks without crashing", () =>
    withProject(
      [
        "export default async () => ({",
        `  ${JSON.stringify(systemHook)}: (_input, output) => {`,
        '    output.system.unshift("sync")',
        "  },",
        "})",
        "",
      ].join("\n"),
      Effect.gen(function* () {
        expect(yield* triggerSystemTransform()).toEqual(["sync"])
      }),
    ),
  )

  // kilocode_change start
  it.instance("reruns config hooks after a config reload", () => {
    ;(globalThis as any).__kiloConfigHookRuns = 0
    return withProject(
      [
        "export default async () => ({",
        "  config: async (cfg) => {",
        "    globalThis.__kiloConfigHookRuns = (globalThis.__kiloConfigHookRuns ?? 0) + 1",
        "    cfg.provider ??= {}",
        '    cfg.provider.demo = { options: { apiKey: "test-key" } }',
        "  },",
        "})",
        "",
      ].join("\n"),
      Effect.gen(function* () {
        const plugin = yield* Plugin.Service
        const config = yield* Config.Service
        yield* plugin.init()
        expect((globalThis as any).__kiloConfigHookRuns).toBe(1)
        expect((yield* config.get()).provider?.demo?.options?.apiKey).toBe("test-key")

        yield* config.invalidate()
        GlobalBus.emit("event", {
          directory: "global",
          payload: { type: "global.config.updated", properties: {} },
        })
        for (let i = 0; i < 100 && (globalThis as any).__kiloConfigHookRuns < 2; i++) {
          yield* Effect.promise(() => Bun.sleep(10))
        }
        expect((globalThis as any).__kiloConfigHookRuns).toBe(2)
        expect((yield* config.get()).provider?.demo?.options?.apiKey).toBe("test-key")
      }),
    )
  })
  // kilocode_change end

  it.instance("awaits asynchronous hooks", () =>
    withProject(
      [
        "export default async () => ({",
        `  ${JSON.stringify(systemHook)}: async (_input, output) => {`,
        "    await Bun.sleep(1)",
        '    output.system.unshift("async")',
        "  },",
        "})",
        "",
      ].join("\n"),
      Effect.gen(function* () {
        expect(yield* triggerSystemTransform()).toEqual(["async"])
      }),
    ),
  )
})
