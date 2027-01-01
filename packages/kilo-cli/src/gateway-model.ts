export * as KiloGatewayModel from "./gateway-model"

import { KiloErrors } from "@kilocode/gateway-core"
import { Bus } from "@opencode/core/bus"
import { accountVersion, Routing } from "@opencode/core/kilocode/managed-gateway-transport"
import { ModelResolver } from "@opencode/core/model-resolver"
import { Rpc } from "@opencode/core/rpc"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Model } from "@opencode/core/model"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Effect, Layer } from "effect"
import { KiloGatewayImage } from "./gateway-image"
import { withModelAvailability } from "./model-availability"

const imageResolverLayer = Layer.effect(
  ModelResolver.Service,
  Effect.gen(function* () {
    const resolver = yield* ModelResolver.Service
    const models = yield* Model.Service
    const managed = yield* Routing
    return ModelResolver.Service.of({
      ...resolver,
      resolveImage: (ref) => Effect.gen(function* () {
        if (ref.providerID !== "kilo") return yield* resolver.resolveImage(ref)
        const info = (yield* models.available(["image"], ref.providerID)).find((model) => model.id === ref.id)
        if (!info || (info.package !== "@kilocode/gateway-images" && !(managed && accountVersion(info.settings))))
          return yield* resolver.resolveImage(ref)
        const selected = yield* ModelResolver.withVariant(info, ref.variant)
        const settings = selected.settings
        if (typeof settings?.baseURL !== "string") return undefined
        const model = KiloGatewayImage.model({ id: selected.modelID ?? selected.id, baseURL: settings.baseURL, headers: selected.headers })
        return ModelResolver.resolvedMedia(model, settings)
      }),
    })
  }),
)

export const resolverLayer = <E, R>(base: Layer.Layer<ModelResolver.Service, E, R>) =>
  imageResolverLayer.pipe(Layer.provide(base))

const resolverBase = ModelResolver.node.mapLayer((layer) => layer)
export const resolverNode = makeLocationNode({
  service: ModelResolver.Service,
  layer: imageResolverLayer,
  deps: [resolverBase, Model.node],
})

class CatalogModelNotSelectedError extends SessionRunnerModel.ModelNotSelectedError {
  constructor(
    input: ConstructorParameters<typeof SessionRunnerModel.ModelNotSelectedError>[0],
    readonly detail: string,
  ) {
    super(input)
  }

  override get message() {
    return this.detail
  }
}

class CatalogModelUnavailableError extends SessionRunnerModel.ModelUnavailableError {
  constructor(
    input: ConstructorParameters<typeof SessionRunnerModel.ModelUnavailableError>[0],
    readonly detail: string,
  ) {
    super(input)
  }

  override get message() {
    return this.detail
  }
}

// A distinct base node retains upstream resolution and its wiring without replacing itself recursively.
const base = SessionRunnerModel.node.mapLayer((layer) => layer)
const layer = Layer.effect(
  SessionRunnerModel.Service,
  Effect.gen(function* () {
    const runner = yield* SessionRunnerModel.Service
    const bus = yield* Bus.Service
    const catalog = yield* Model.Service
    const recovery = withModelAvailability(bus, catalog, runner)
    const rpc = yield* Rpc.Service
    const diagnostic = rpc
      .client(KiloGatewayRpc.Definition)
      .models({})
      .pipe(
        Effect.match({
          onSuccess: () => undefined,
          // Format validated failure data, never a free-form RPC message that can contain private details. A failure
          // caused by KILO_API_KEY carries the host's own message about the key (masked, reason sanitized).
          onFailure: (error) =>
            "type" in error && error.type === "failed"
              ? error.data.credential === "key"
                ? error.message
                : KiloErrors.catalogMessage(error.data)
              : undefined,
        }),
      )
    return SessionRunnerModel.Service.of({
      select: recovery.select,
      resolve: (session, available, request) =>
        recovery.resolve(session, available, request).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (
                !(error instanceof SessionRunnerModel.ModelNotSelectedError) &&
                !(error instanceof SessionRunnerModel.ModelUnavailableError && error.providerID === "kilo")
              )
                return yield* error
              const detail = yield* diagnostic
              if (!detail) return yield* error
              return yield* error instanceof SessionRunnerModel.ModelNotSelectedError
                ? new CatalogModelNotSelectedError({ sessionID: error.sessionID }, detail)
                : new CatalogModelUnavailableError({ providerID: error.providerID, modelID: error.modelID }, detail)
            }),
          ),
        ),
    })
  }),
)

export const node = makeLocationNode({
  service: SessionRunnerModel.Service,
  layer,
  deps: [base, Rpc.node, Bus.node, Model.node],
})
