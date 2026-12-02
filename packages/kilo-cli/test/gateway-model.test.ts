import { expect } from "bun:test"
import { Routing } from "@opencode/core/kilocode/managed-gateway-transport"
import { ModelResolver } from "@opencode/core/model-resolver"
import { Provider } from "@opencode/core/provider"
import { Model } from "@opencode/schema/model"
import { Effect, Layer } from "effect"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { KiloGatewayModel } from "../src/gateway-model"

const it = testEffect(PluginTestLayer)
const kilo = Provider.ID.make("kilo")
const other = Provider.ID.make("openrouter")

it.effect("delegates configured media providers it does not own without changing account selection", () =>
  Effect.gen(function* () {
    const calls: string[] = []
    const base = Layer.succeed(ModelResolver.Service, {
      resolve: () => Effect.undefined,
      fallback: () => Effect.undefined,
      resolveModel: () => Effect.die("not used"),
      resolveImage: (ref) => Effect.sync(() => calls.push(`image:${ref.providerID}`)).pipe(Effect.as(undefined)),
      resolveVideo: () => Effect.undefined,
      resolveDecision: (ref) => Effect.sync(() => calls.push(`decision:${ref.providerID}`)).pipe(Effect.as(undefined)),
    })
    const media = Effect.gen(function* () {
      const resolver = yield* ModelResolver.Service
      for (const providerID of [kilo, other]) {
        const ref = Model.Ref.make({ providerID, id: Model.ID.make("image") })
        expect(yield* resolver.resolveImage(ref)).toBeUndefined()
        expect(yield* resolver.resolveDecision(ref)).toBeUndefined()
      }
    }).pipe(Effect.provide(KiloGatewayModel.resolverLayer(base)))

    yield* media
    expect(calls).toEqual(["image:kilo", "decision:kilo", "image:openrouter", "decision:openrouter"])
  }),
)

it.effect("uses the Kilo image route for native images and managed aliases of chat-capable models", () =>
  Effect.gen(function* () {
    const calls: string[] = []
    const base = Layer.succeed(ModelResolver.Service, {
      resolve: () => Effect.undefined,
      fallback: () => Effect.undefined,
      resolveModel: () => Effect.die("not used"),
      resolveImage: (ref) => Effect.sync(() => calls.push(`image:${ref.providerID}`)).pipe(Effect.as(undefined)),
      resolveVideo: () => Effect.undefined,
      resolveDecision: (ref) => Effect.sync(() => calls.push(`decision:${ref.providerID}`)).pipe(Effect.as(undefined)),
    })
    const providers = yield* Provider.Service
    const native = Model.Info.make({
      id: Model.ID.make("google/image"),
      modelID: Model.ID.make("google/image"),
      providerID: kilo,
      type: "image",
      name: "Image",
      package: "@kilocode/gateway-images",
      settings: { baseURL: "https://gateway.test/v1", kiloManagedAccountVersion: "image-selected-version" },
      capabilities: { tools: false, input: ["text"], output: ["image"] },
      variants: [],
      time: { released: 0 },
      cost: [],
      status: "active",
      enabled: true,
      limit: { context: 0, output: 0 },
    })
    const alias = Model.Info.make({
      ...native,
      id: Model.ID.make("google/image-alias"),
      package: "@opencode/ai/providers/openrouter",
    })
    yield* providers.transform((editor) =>
      editor.add({
        info: {
          id: kilo,
          name: "Kilo Gateway",
          activation: "enabled",
          package: "@opencode/ai/providers/openrouter",
          settings: { baseURL: "https://gateway.test/v1" },
        },
        models: [native, alias],
      }),
    )
    const resolve = (id: Model.ID, managed: boolean) =>
      Effect.gen(function* () {
        const resolver = yield* ModelResolver.Service
        return yield* resolver.resolveImage(Model.Ref.make({ providerID: kilo, id }))
      }).pipe(Effect.provide(KiloGatewayModel.resolverLayer(base)), Effect.provideService(Routing, managed))

    expect(String((yield* resolve(native.id, false))?.model.id)).toBe("google/image")
    const resolved = yield* resolve(alias.id, true)
    expect(String(resolved?.model.provider)).toBe("kilo")
    expect(String(resolved?.model.id)).toBe("google/image")
    expect(resolved?.settings?.kiloManagedAccountVersion).toBe("image-selected-version")
    expect(yield* resolve(alias.id, false)).toBeUndefined()
    expect(calls).toEqual(["image:kilo"])
  }),
)
