export * as Generate from "./generate.js"

import {
  ai,
  AIError,
  DecisionClient,
  ImageClient,
  LLMClient,
  Media,
  VideoClient,
  type VideoAspectRatio,
  type VideoModel,
  type VideoStatus,
} from "@opencode/ai/effect"
import type { GenerationOptionsFields, SystemPart } from "@opencode/ai/effect" // kilocode_change(branch-name) seam - stateless request options
import type {
  DecisionRequest,
  DecisionResult,
  ImageRequest,
  ImageResult,
  VideoRequest,
} from "@opencode/schema/generate"
import { Money } from "@opencode/schema/money"
import { SessionID } from "@opencode/schema/session-id"
import { Context, Effect, Layer, Schema, Stream } from "effect"
import { RequestExecutor, withMiddleware, type HttpMiddleware } from "@opencode/ai/route" // kilocode_change
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { App } from "./app.js" // kilocode_change
import { llmClient, requestExecutor } from "./effect/app-node-platform.js"
import { Integration } from "./integration.js"
import { Location } from "./location.js" // kilocode_change
import { ModelResolver } from "./model-resolver.js"
import { Model } from "./model.js"
import { ModelRetry } from "./model-retry.js"
// kilocode_change start
import * as ManagedGatewaySend from "./kilocode/managed-gateway-send.js"
import * as ManagedGatewayTransport from "./kilocode/managed-gateway-transport.js"
// kilocode_change end

export interface TextInput {
  readonly prompt: string
  readonly model?: Model.Ref
  // kilocode_change start - branch-name seam: optional system prompt and generation settings for a stateless call
  readonly system?: string | ReadonlyArray<SystemPart>
  readonly generation?: GenerationOptionsFields
  // kilocode_change end
}

export interface VideoInput {
  readonly model: Model.Ref
  readonly prompt: string
  readonly start?: Media.ImageAsset
  readonly end?: Media.ImageAsset
  readonly references?: readonly Media.Asset[]
  readonly duration?: number
  readonly aspect?: VideoAspectRatio
  readonly resolution?: string
  readonly sound?: boolean
}

/** A public video request, whose media arrives as inline files. */
export function videoInput(input: VideoRequest): VideoInput {
  return {
    ...input,
    start: input.start && Media.image(Media.base64(input.start.data, input.start.mime)),
    end: input.end && Media.image(Media.base64(input.end.data, input.end.mime)),
    references: input.references?.map((file) => Media.base64(file.data, file.mime)),
  }
}

/** A finished video. `stream` downloads it as it is read, so a long video is never held in memory. */
export interface VideoFile {
  readonly mime: string
  readonly width?: number
  readonly height?: number
  readonly stream: Stream.Stream<Uint8Array, Error>
}

export class UnavailableError extends Schema.TaggedError<UnavailableError>()("Generate.UnavailableError", {
  message: Schema.String,
  service: Schema.optional(Schema.String),
}) {}

export class ModelNotFoundError extends Schema.TaggedError<ModelNotFoundError>()("Generate.ModelNotFoundError", {
  providerID: Schema.String,
  modelID: Schema.String,
  message: Schema.String,
}) {}

/** The model exists but cannot serve this request, such as a chat model asked for images. */
export class UnsupportedModelError extends Schema.TaggedError<UnsupportedModelError>()(
  "Generate.UnsupportedModelError",
  {
    providerID: Schema.String,
    modelID: Schema.String,
    capability: Schema.String,
    message: Schema.String,
  },
) {}

export class InvalidRequestError extends Schema.TaggedError<InvalidRequestError>()("Generate.InvalidRequestError", {
  message: Schema.String,
  field: Schema.optional(Schema.String),
}) {}

export const ProviderFailure = Schema.Literals([
  "authentication",
  "rate_limit",
  "content_filter",
  "invalid_request",
  "overloaded",
  "provider",
])

/** The provider rejected or failed the request after it was sent. */
export class ProviderRequestError extends Schema.TaggedError<ProviderRequestError>()("Generate.ProviderRequestError", {
  providerID: Schema.String,
  reason: ProviderFailure,
  message: Schema.String,
  status: Schema.optional(Schema.Int),
  retryAfterMs: Schema.optional(Schema.Int),
}) {}

export type Error =
  | ModelNotFoundError
  | UnsupportedModelError
  | InvalidRequestError
  | ProviderRequestError
  | UnavailableError

export interface Interface {
  readonly text: (input: TextInput) => Effect.Effect<string, Error>
  readonly image: (input: ImageRequest) => Effect.Effect<ImageResult, Error>
  readonly decisions: (input: DecisionRequest) => Effect.Effect<DecisionResult, Error>
  /**
   * A video is a job: `start` submits it and returns the provider's job ID, which `status`, `result` and `cancel` read.
   * `result` returns every video the job made, at least one.
   */
  readonly video: {
    readonly start: (input: VideoInput) => Effect.Effect<{ readonly id: string }, Error>
    readonly status: (model: Model.Ref, id: string) => Effect.Effect<VideoStatus, Error>
    readonly result: (model: Model.Ref, id: string) => Effect.Effect<readonly VideoFile[], Error>
    /** Fails with `InvalidRequestError` when the provider has no way to cancel a job. */
    readonly cancel: (model: Model.Ref, id: string) => Effect.Effect<void, Error>
  }
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Generate") {}

// Image and decision clients are built here, on the shared request executor, so only Generate depends on them.
export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const llm = yield* LLMClient.Service
    const resolver = yield* ModelResolver.Service
    const models = yield* Model.Service
    const executor = yield* RequestExecutor.Service
    const images = yield* ImageClient.Service
    const decisionClient = yield* DecisionClient.Service
    const videos = yield* VideoClient.Service
    const location = yield* Location.Service // kilocode_change
    // kilocode_change start - the Kilo host provides this capability through its App layer; every other host defaults
    // to false and keeps its configured `kilo` transport.
    const managedRouting = yield* ManagedGatewayTransport.Routing
    // kilocode_change end

    // kilocode_change start
    // Every Kilo generation path sends through the one managed boundary; another provider gets ordinary transport.
    const boundary = (
      ref: Model.Ref,
      outboundModelID: string,
      settings: Readonly<Record<string, unknown>> | undefined,
      media: "image" | "decision" | "video",
    ): HttpMiddleware => {
      if (!managedRouting) return (request, handler) => handler(request)
      const input = {
        location: { directory: location.directory, workspaceID: location.workspaceID },
        ref,
        outboundModelID,
        media,
        accountVersion: ManagedGatewayTransport.accountVersion(settings),
      }
      return ManagedGatewaySend.boundary(input)
    }
    // kilocode_change end

    const runText = Effect.fn("Generate.text")(function* (input: TextInput) {
      const resolved = yield* resolver
        .resolve(input.model)
        .pipe(
          Effect.catchTag(
            [
              "SessionRunnerModel.VariantUnavailableError",
              "SessionRunnerModel.UnsupportedPackageError",
              "SessionRunnerModel.ModelConfigurationError",
              "SessionRunnerModel.ModelInitializationError",
              "SessionRunnerModel.UnresolvedProviderVariablesError",
              "SessionRunnerModel.UnsupportedCompactionError",
            ],
            (error) =>
              Effect.fail(
                input.model
                  ? resolutionError(input.model, "chat", error)
                  : new UnavailableError({ message: error.message, service: error.providerID }),
              ),
          ),
        )
      if (!resolved && input.model) return yield* missing(input.model, "chat")
      if (!resolved)
        return yield* new UnavailableError({ message: "No model specified and no supported model is available" })
      const response = yield* llm
        .generate(
          ai.request({
            model: resolved.model,
            prompt: input.prompt,
            // kilocode_change start - branch-name seam: pass through the optional system prompt and generation settings
            system: input.system,
            ...input.generation,
            // kilocode_change end
            // Gateways require session attribution even for a stateless call; no Session is stored.
            headers: { "x-opencode-session": SessionID.create() },
          }),
          // kilocode_change start
          {
            http: managedRouting
              ? ManagedGatewaySend.boundary({
                  location: { directory: location.directory, workspaceID: location.workspaceID },
                  ref: resolved.ref,
                  outboundModelID: resolved.model.id,
                  accountVersion: ManagedGatewayTransport.accountVersion(resolved.settings),
                })
              : undefined,
          },
          // kilocode_change end
        )
        .pipe(
          ModelRetry.retryOneShot,
          Effect.mapError((error) => providerError(resolved.ref, error)),
        )
      return response.text
    })

    // A ref no model of this type has: another type's model (422) or no model at all (404).
    const missing = Effect.fnUntraced(function* (ref: Model.Ref, type: Model.Type) {
      const other = (yield* models.available(["chat", "image", "video", "decision"])).find(
        (model) => model.providerID === ref.providerID && model.id === ref.id,
      )
      if (other && (other.type ?? "chat") !== type) // kilocode_change
        return yield* new UnsupportedModelError({
          providerID: ref.providerID,
          modelID: ref.id,
          capability: type,
          message: `${ref.providerID}/${ref.id} is a ${other.type ?? "chat"} model, not a ${type} model`,
        })
      return yield* new ModelNotFoundError({
        providerID: ref.providerID,
        modelID: ref.id,
        message: `Model not found: ${ref.providerID}/${ref.id}`,
      })
    })

    const image = Effect.fn("Generate.image")(function* (input: ImageRequest) {
      const resolved = yield* resolver // kilocode_change
        .resolveImage(input.model)
        .pipe(Effect.mapError((error) => resolutionError(input.model, "image", error)))
      // kilocode_change start
      if (!resolved) return yield* missing(input.model, "image")
      const { model, settings } = resolved
      const unsupported = input.images?.find((file) => !file.mime.startsWith("image/"))
      if (unsupported)
        return yield* new InvalidRequestError({
          message: `Unsupported image media type: ${unsupported.mime}`,
          field: "images",
        })
      const http = boundary(input.model, model.id, settings, "image")
      // kilocode_change end
      // `ai.image.generate` turns an invalid request into a typed error; building it with `ai.image.request` would throw.
      const response = yield* ai.image
        .generate({
          model,
          prompt: input.prompt,
          images: input.images?.map((file) => Media.base64(file.data, file.mime)),
          n: input.n,
          aspect: input.aspect,
          resolution: input.resolution,
        })
        .pipe(
          withMiddleware(http), // kilocode_change
          Effect.provideService(ImageClient.Service, images),
          ModelRetry.retryOneShot,
          Effect.mapError((error) => providerError(input.model, error)),
        )
      // URL results are downloaded so every image comes back inline, like the request's own files.
      // Materializing also detects the type of a downloaded image from its bytes when the URL didn't say.
      const outputs = yield* Effect.forEach(response.images, (asset) =>
        asset.materialize().pipe(
          Effect.flatMap((image) =>
            image.base64().pipe(Effect.map((data) => ({ type: "image" as const, data, mime: image.mediaType }))),
          ),
          Effect.provideService(RequestExecutor.Service, executor),
          Effect.mapError((error) => providerError(input.model, error)),
        ),
      )
      const usage = response.usage?.type === "tokens" ? response.usage : undefined
      return {
        images: outputs,
        ...(usage?.input === undefined && usage?.output === undefined
          ? {}
          : { tokens: { input: usage.input, output: usage.output } }),
        ...(response.providerMetadata ? { native: plainJson(response.providerMetadata) } : {}),
      } satisfies ImageResult
    })

    const decisions = Effect.fn("Generate.decisions")(function* (input: DecisionRequest) {
      const resolved = yield* resolver // kilocode_change
        .resolveDecision(input.model)
        .pipe(Effect.mapError((error) => resolutionError(input.model, "decision", error)))
      // kilocode_change start
      if (!resolved) return yield* missing(input.model, "decision")
      const { model, settings } = resolved
      const http = boundary(input.model, model.id, settings, "decision")
      // kilocode_change end
      const response = yield* ai.decision
        .generate({
          model,
          input: input.input.map((part) =>
            part.type === "file"
              ? { type: "media" as const, media: Media.base64(part.data, part.mime), filename: part.name }
              : part,
          ),
          questions: input.questions,
        })
        .pipe(
          withMiddleware(http), // kilocode_change
          Effect.provideService(DecisionClient.Service, decisionClient),
          ModelRetry.retryOneShot,
          Effect.mapError((error) => providerError(input.model, error)),
        )
      const usage = response.usage
      return {
        answers: response.answers,
        ...(usage?.cost === undefined ? {} : { cost: Money.USD.make(usage.cost) }),
        ...(usage?.inputTokens === undefined && usage?.outputTokens === undefined
          ? {}
          : { tokens: { input: usage.inputTokens, output: usage.outputTokens } }),
        ...(response.providerMetadata ? { native: plainJson(response.providerMetadata) } : {}),
      } satisfies DecisionResult
    })

    const video = Effect.fnUntraced(function* <A, R>(
      ref: Model.Ref,
      run: (model: VideoModel) => Effect.Effect<A, AIError, R>,
    ) {
      const resolved = yield* resolver // kilocode_change
        .resolveVideo(ref)
        .pipe(Effect.mapError((error) => resolutionError(ref, "video", error)))
      // kilocode_change start
      if (!resolved) return yield* missing(ref, "video")
      const { model, settings } = resolved
      const http = boundary(ref, model.id, settings, "video")
      // kilocode_change end
      return yield* run(model).pipe(
        withMiddleware(http), // kilocode_change
        Effect.provideService(VideoClient.Service, videos),
        Effect.mapError((error) => providerError(ref, error)),
      )
    })

    const videoResult = Effect.fnUntraced(function* (ref: Model.Ref, id: string) {
      const response = yield* video(ref, (model) => ai.video.result(model, id))
      if (response.videos.length === 0)
        return yield* new ProviderRequestError({
          providerID: ref.providerID,
          reason: "provider",
          message: `${ref.providerID}/${ref.id} returned no video`,
        })
      return response.videos.map(
        (file): VideoFile => ({
          mime: file.mediaType,
          width: file.info?.width,
          height: file.info?.height,
          stream: file.stream().pipe(
            Stream.provideService(RequestExecutor.Service, executor),
            Stream.mapError((error) => providerError(ref, error)),
          ),
        }),
      )
    })

    const credentials = <A, E, R>(effect: Effect.Effect<A, E | Integration.AuthorizationError, R>) =>
      effect.pipe(
        Effect.catchTag(
          "Integration.Authorization",
          () => new UnavailableError({ message: "Generation credentials are unavailable" }),
        ),
      )

    return Service.of({
      text: (input) => credentials(runText(input)),
      image: (input) => credentials(image(input)),
      decisions: (input) => credentials(decisions(input)),
      video: {
        // Submitting is paid and not idempotent, so it is never retried.
        start: (input) =>
          credentials(
            video(input.model, (model) =>
              ai.video.start({
                ...input,
                model,
                duration: input.duration === undefined ? undefined : (`${input.duration} seconds` as const),
              }),
            ),
          ),
        status: (model, id) => credentials(video(model, (resolved) => ai.video.status(resolved, id))),
        result: (model, id) => credentials(videoResult(model, id)),
        cancel: (model, id) => credentials(video(model, (resolved) => ai.video.cancel(resolved, id))),
      },
    })
  }),
).pipe(Layer.provide([ImageClient.layer, DecisionClient.layer, VideoClient.layer]))

// Provider metadata may hold undefined fields, which the JSON response schema rejects.
function plainJson(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value))
}

function resolutionError(ref: Model.Ref, type: string, error: ModelResolver.Error) {
  if (error._tag === "Integration.Authorization") return error
  if (error._tag === "SessionRunnerModel.VariantUnavailableError")
    return new InvalidRequestError({ message: error.message, field: "model.variant" })
  if (error._tag === "SessionRunnerModel.UnsupportedPackageError")
    return new UnsupportedModelError({
      providerID: ref.providerID,
      modelID: ref.id,
      capability: type,
      message: `${ref.providerID}/${ref.id} has no ${type} API opencode can call (package ${error.package})`,
    })
  return new InvalidRequestError({ message: error.message, field: "model" })
}

function providerError(ref: Model.Ref, error: AIError) {
  const reason = error.reason
  if (reason._tag === "InvalidRequest" && reason.http === undefined)
    return new InvalidRequestError({ message: reason.message })
  if (reason._tag === "UnsupportedOperation") return new InvalidRequestError({ message: reason.message })
  const status = "http" in reason ? reason.http?.status : undefined
  const retryAfterMs = "retryAfterMs" in reason ? reason.retryAfterMs : undefined
  return new ProviderRequestError({
    providerID: ref.providerID,
    reason: failureReason(reason._tag, status),
    message: reason.message,
    ...(status === undefined ? {} : { status }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  })
}

function failureReason(tag: AIError["reason"]["_tag"], status: number | undefined): typeof ProviderFailure.Type {
  if (tag === "Authentication") return "authentication"
  if (tag === "RateLimit" || tag === "QuotaExceeded") return "rate_limit"
  if (tag === "ContentPolicy") return "content_filter"
  if (tag === "InvalidRequest") return "invalid_request"
  if (tag === "ProviderInternal" && (status === 503 || status === 529)) return "overloaded"
  return "provider"
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [ModelResolver.node, Model.node, Location.node, llmClient, requestExecutor, App.node], // kilocode_change
})
