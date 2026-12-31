import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { Agent } from "../../src/agent/agent"
import { KiloToolRegistry } from "../../src/kilocode/tool/registry"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { ToolRegistry } from "../../src/tool/registry"
import { disposeAllInstances, provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const node = AppNodeBuilder.build(CrossSpawnSpawner.node)
const it = testEffect(Layer.mergeAll(AppNodeBuilder.build(Agent.node), AppNodeBuilder.build(ToolRegistry.node), node))

afterEach(async () => {
  await disposeAllInstances()
})

describe("apply_patch model selection", () => {
  test("recognizes supported GPT families", () => {
    const cases = [
      { modelID: "routed-model", family: "gpt", expected: true },
      { modelID: "routed-model", family: "gpt-codex", expected: true },
      { modelID: "routed-model", family: "gpt-mini", expected: true },
      { modelID: "routed-model", family: "gpt-oss", expected: false },
      { modelID: "routed-model", family: "gpt-image", expected: false },
      { modelID: "routed-model", family: "claude", expected: false },
      { modelID: "gpt-4.1", family: undefined, expected: false },
      { modelID: "gpt-5.3-codex", family: undefined, expected: true },
      { modelID: "gpt-image-1", family: "gpt-image", expected: false },
      { modelID: "gpt-5-alias", family: "gpt-oss", expected: false },
    ]

    for (const item of cases) {
      expect(KiloToolRegistry.usePatch(item)).toBe(item.expected)
    }
  })

  test("ignores KILO_E2E_LLM_URL when selecting patch tooling", () => {
    const previous = process.env.KILO_E2E_LLM_URL
    process.env.KILO_E2E_LLM_URL = "http://127.0.0.1:9999/api/v1"
    try {
      expect(KiloToolRegistry.usePatch({ modelID: "routed-model", family: "claude" })).toBe(false)
      expect(KiloToolRegistry.usePatch({ modelID: "routed-model", family: "gpt" })).toBe(true)
      expect(KiloToolRegistry.usePatch({ modelID: "gpt-5-codex", family: "gpt" })).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.KILO_E2E_LLM_URL
      else process.env.KILO_E2E_LLM_URL = previous
    }
  })

  it.live("uses family metadata when filtering editing tools", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          const agent = yield* agents.get("build")
          const registry = yield* ToolRegistry.Service
          const tools = yield* registry.tools({
            providerID: ProviderV2.ID.make("kilo"),
            modelID: ModelV2.ID.make("routed-model"),
            family: "gpt-codex",
            agent,
          })
          const ids = tools.map((tool) => tool.id)

          expect(ids).toContain("apply_patch")
          expect(ids).not.toContain("edit")
        }),
      { git: true },
    ),
  )

  it.live("ignores KILO_E2E_LLM_URL when filtering editing tools", () => {
    const previous = process.env.KILO_E2E_LLM_URL
    const restore = Effect.sync(() => {
      if (previous === undefined) delete process.env.KILO_E2E_LLM_URL
      else process.env.KILO_E2E_LLM_URL = previous
    })
    process.env.KILO_E2E_LLM_URL = "http://127.0.0.1:9999/api/v1"
    return provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          const agent = yield* agents.get("build")
          const registry = yield* ToolRegistry.Service
          const tools = yield* registry.tools({
            providerID: ProviderV2.ID.make("kilo"),
            modelID: ModelV2.ID.make("routed-model"),
            family: "claude",
            agent,
          })
          const ids = tools.map((tool) => tool.id)

          expect(ids).toContain("edit")
          expect(ids).not.toContain("apply_patch")
        }).pipe(Effect.ensuring(restore)),
      { git: true },
    )
  })
})
