import { Integration } from "@opencode/core/integration"
import { Effect } from "effect"
// kilocode_change start - managed-account: answer the managed throttle without changing the endpoint contract
import { HttpServerResponse } from "effect/http"
// kilocode_change end
import { isLocalAccountPeer } from "../kilocode/account-local-peer" // kilocode_change
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import {
  ForbiddenError, // kilocode_change
  IntegrationAttemptNotFoundError,
  IntegrationMethodNotFoundError,
  IntegrationNotFoundError,
  InvalidRequestError,
} from "@opencode/protocol/errors"
import { awaitPlugins, response } from "../location" // kilocode_change(location-boot)
import { WellKnown } from "@opencode/core/wellknown"
import { Config } from "@opencode/core/config"
import { ManagedPolicy } from "@opencode/core/managed-policy"

const statements = Effect.fnUntraced(function* () {
  const config = yield* Config.Service
  return ManagedPolicy.statements(yield* config.entries())
})

// MCP OAuth logins skip integration policy: whether an MCP server is available at all is decided by `mcp.use` and by
// managed policy withholding the documents of denied integrations.
const isMcp = (integration: { readonly metadata?: { readonly source?: unknown } } | undefined) =>
  integration?.metadata?.source === "mcp"

// `integration.connect` decides which integrations are listed and can be connected. Credential creation shares it.
export const requireConnectable = Effect.fnUntraced(function* (integrationID: Integration.ID) {
  const integrations = yield* Integration.Service
  if (isMcp(yield* integrations.get(integrationID))) return
  const denied = ManagedPolicy.match(yield* statements(), "integration.connect", integrationID)
  if (denied?.effect !== "deny") return
  return yield* new InvalidRequestError({
    message: `${denied.message}: connecting ${integrationID} is not allowed`,
    kind: "integration_policy",
  })
})

// kilocode_change start - managed-account: a closed rate_limited outcome and its bounded Retry-After
const MAX_RETRY_AFTER_SECONDS = 600
const retryAfterSeconds = (value: number | undefined) =>
  value === undefined || !Number.isFinite(value) ? 60 : Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(value)))

type Authorized<A> =
  | { readonly type: "result"; readonly value: A }
  | { readonly type: "throttled"; readonly retryAfterSeconds: number }
// kilocode_change end

// kilocode_change start - managed-account: the managed OAuth surface admits only the local peer, like confirm
// The declared endpoint schemas carry no ForbiddenError, so the refusal is a raw 403 like the rate-limit answer.
const denyNonLocalKilo = (ctx: {
  readonly params: { readonly integrationID: Integration.ID }
  readonly request: Parameters<typeof isLocalAccountPeer>[0]
}) =>
  ctx.params.integrationID === "kilo" && !isLocalAccountPeer(ctx.request)
    ? HttpServerResponse.jsonUnsafe(
        { error: "forbidden", message: "Managed account changes require a local request" },
        { status: 403 },
      )
    : undefined
// kilocode_change end

const authorize = <A, R>(effect: Effect.Effect<A, Integration.AuthorizationError, R>) =>
  effect.pipe(
    // kilocode_change start - managed-account: keep the typed managed failure instead of echoing its cause
    Effect.map((value): Authorized<A> => ({ type: "result", value })),
    Effect.catch((error) => {
      if (error.cause instanceof Integration.ManagedFailure) {
        if (error.cause.reason === "rate_limited")
          return Effect.succeed<Authorized<A>>({
            type: "throttled",
            retryAfterSeconds: retryAfterSeconds(error.cause.retryAfterSeconds),
          })
        return Effect.fail(
          new InvalidRequestError({ message: error.cause.message, kind: "integration_authorization" }),
        )
      }
      return Effect.fail(
        new InvalidRequestError({
          message:
            error.cause instanceof Error && error.cause.message.trim() ? error.cause.message : "Authentication failed",
          kind: "integration_authorization",
        }),
      )
    }),
    // kilocode_change end
  )

export const IntegrationHandler = HttpApiBuilder.group(Api, "server.integration", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "integration.list",
        Effect.fn(function* () {
          yield* awaitPlugins // kilocode_change(location-boot) - a cold Location lists no integrations yet
          const service = yield* Integration.Service
          const current = yield* statements()
          return yield* response(
            service
              .list()
              .pipe(
                Effect.map((integrations) =>
                  integrations.filter(
                    (integration) =>
                      isMcp(integration) ||
                      ManagedPolicy.decision(current, "integration.connect", integration.id) !== "deny",
                  ),
                ),
              ),
          )
        }),
      )
      .handle(
        "integration.get",
        Effect.fn(function* (ctx) {
          yield* awaitPlugins // kilocode_change(location-boot) - a cold Location 404s its own integrations
          const service = yield* Integration.Service
          const integration = yield* service.get(ctx.params.integrationID)
          if (!integration)
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          return yield* response(Effect.succeed(integration))
        }),
      )
      .handle(
        "integration.wellknown.add",
        Effect.fn(function* (ctx) {
          const wellknown = yield* WellKnown.Service
          const integration = yield* Integration.Service
          // Well-known sources are integrations keyed by their origin as entered.
          yield* requireConnectable(Integration.ID.make(ctx.payload.url.replace(/\/+$/, "")))
          yield* wellknown
            .add(ctx.payload.url)
            .pipe(
              Effect.mapError(
                (error) => new InvalidRequestError({ message: error.message, kind: "well_known_discovery" }),
              ),
            )
          yield* integration.reload()
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.connect.key",
        Effect.fn(function* (ctx) {
          yield* requireConnectable(ctx.params.integrationID)
          const service = yield* Integration.Service
          if (!(yield* service.get(ctx.params.integrationID)))
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          // kilocode_change start - managed-account: answered by the typed authorization result
          const authorized = yield* authorize(
            service.connection.key({
              integrationID: ctx.params.integrationID,
              key: ctx.payload.key,
              answer: ctx.payload.answer,
              label: ctx.payload.label,
            }),
          )
          if (authorized.type === "throttled")
            return HttpServerResponse.jsonUnsafe(
              { error: "rate_limited", retryAfterSeconds: authorized.retryAfterSeconds },
              { status: 429, headers: { "retry-after": String(authorized.retryAfterSeconds) } },
            )
          // kilocode_change end
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.connect.external",
        Effect.fn(function* (ctx) {
          yield* requireConnectable(ctx.params.integrationID)
          const service = yield* Integration.Service
          if (!(yield* service.get(ctx.params.integrationID)))
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          // kilocode_change start - managed-account: answered by the typed authorization result
          const authorized = yield* authorize(
            service.connection.external({
              integrationID: ctx.params.integrationID,
              methodID: ctx.payload.methodID,
              answer: ctx.payload.answer,
              label: ctx.payload.label,
            }),
          )
          if (authorized.type === "throttled")
            return HttpServerResponse.jsonUnsafe(
              { error: "rate_limited", retryAfterSeconds: authorized.retryAfterSeconds },
              { status: 429, headers: { "retry-after": String(authorized.retryAfterSeconds) } },
            )
          // kilocode_change end
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.oauth.connect",
        Effect.fn(function* (ctx) {
          const denied = denyNonLocalKilo(ctx) // kilocode_change(managed-account)
          if (denied) return denied // kilocode_change(managed-account)
          yield* awaitPlugins // kilocode_change(location-boot) - the method is registered by a Location plugin
          yield* requireConnectable(ctx.params.integrationID)
          const service = yield* Integration.Service
          // kilocode_change start - managed-account: a managed throttle becomes a raw 429 with a Retry-After header
          const authorized = yield* authorize(
            service.oauth.connect({
              integrationID: ctx.params.integrationID,
              methodID: ctx.payload.methodID,
              answer: ctx.payload.answer,
              label: ctx.payload.label,
              reconnect: ctx.payload.reconnect === true, // kilocode_change(managed-account)
            }),
          )
          if (authorized.type === "throttled")
            return HttpServerResponse.jsonUnsafe(
              { error: "rate_limited", retryAfterSeconds: authorized.retryAfterSeconds },
              { status: 429, headers: { "retry-after": String(authorized.retryAfterSeconds) } },
            )
          return yield* response(Effect.succeed(authorized.value))
          // kilocode_change end
        }),
      )
      .handle(
        "integration.oauth.status",
        Effect.fn(function* (ctx) {
          const denied = denyNonLocalKilo(ctx) // kilocode_change(managed-account)
          if (denied) return denied // kilocode_change(managed-account)
          const service = yield* Integration.Service
          if (!(yield* service.get(ctx.params.integrationID)))
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          return yield* response(
            service.oauth
              .status({
                integrationID: ctx.params.integrationID,
                attemptID: ctx.params.attemptID,
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new IntegrationAttemptNotFoundError({
                      integrationID: error.integrationID,
                      attemptID: error.attemptID,
                      message: `OAuth attempt not found: ${error.attemptID}`,
                    }),
                ),
              ),
          )
        }),
      )
      .handle(
        "integration.oauth.complete",
        Effect.fn(function* (ctx) {
          const denied = denyNonLocalKilo(ctx) // kilocode_change(managed-account)
          if (denied) return denied // kilocode_change(managed-account)
          const service = yield* Integration.Service
          if (!(yield* service.get(ctx.params.integrationID)))
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          yield* service.oauth
            .complete({
              integrationID: ctx.params.integrationID,
              attemptID: ctx.params.attemptID,
              code: ctx.payload.code,
            })
            .pipe(
              Effect.mapError((error) => {
                if (error._tag === "Integration.AttemptNotFound")
                  return new IntegrationAttemptNotFoundError({
                    integrationID: error.integrationID,
                    attemptID: error.attemptID,
                    message: `OAuth attempt not found: ${error.attemptID}`,
                  })
                if (error._tag === "Integration.CodeRequired")
                  return new InvalidRequestError({
                    message: "Authorization code is required",
                    kind: "integration_code_required",
                  })
                return new InvalidRequestError({
                  message:
                    error.cause instanceof Error && error.cause.message.trim()
                      ? error.cause.message
                      : "Authentication failed",
                  kind: "integration_authorization",
                })
              }),
            )
          return HttpApiSchema.NoContent.make()
        }),
      )
      // kilocode_change start - managed-account: confirm publishes only the held managed attempt
      .handle(
        "integration.oauth.confirm",
        Effect.fn(function* (ctx) {
          if (!isLocalAccountPeer(ctx.request))
            return yield* new ForbiddenError({ message: "Managed account changes require a local request" })
          const service = yield* Integration.Service
          if (!(yield* service.get(ctx.params.integrationID)))
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          const attempt = { integrationID: ctx.params.integrationID, attemptID: ctx.params.attemptID }
          const confirmation = service.oauth.confirm?.(attempt) ?? Effect.fail(new Integration.AttemptNotFoundError(attempt))
          return yield* confirmation.pipe(
            Effect.mapError((error) => {
              if (error._tag === "Integration.AttemptNotFound")
                return new IntegrationAttemptNotFoundError({
                  integrationID: error.integrationID,
                  attemptID: error.attemptID,
                  message: `OAuth attempt not found: ${error.attemptID}`,
                })
              return new InvalidRequestError({
                message:
                  error.cause instanceof Error && error.cause.message.trim()
                    ? error.cause.message
                    : "Authentication failed",
                kind: "integration_authorization",
              })
            }),
          )
        }),
      )
      // kilocode_change end
      .handle(
        "integration.oauth.cancel",
        Effect.fn(function* (ctx) {
          const service = yield* Integration.Service
          // kilocode_change start - the exact attempt supplies its own managed marker
          const denyManaged =
            ctx.params.integrationID === "kilo" && !isLocalAccountPeer(ctx.request)
              ? new ForbiddenError({ message: "Managed account changes require a local request" })
              : undefined
          yield* service.oauth.cancel(
            { integrationID: ctx.params.integrationID, attemptID: ctx.params.attemptID },
            denyManaged,
          )
          // kilocode_change end
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.command.connect",
        Effect.fn(function* (ctx) {
          yield* requireConnectable(ctx.params.integrationID)
          const service = yield* Integration.Service
          const integration = yield* service.get(ctx.params.integrationID)
          if (!integration)
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          if (!integration.methods.some((method) => method.type === "command" && method.id === ctx.payload.methodID))
            return yield* new IntegrationMethodNotFoundError({
              integrationID: ctx.params.integrationID,
              methodID: ctx.payload.methodID,
              message: `Integration method not found: ${ctx.payload.methodID}`,
            })
          // kilocode_change start - managed-account: unwrap the typed authorization result
          const authorized = yield* authorize(
            service.command.connect({
              integrationID: ctx.params.integrationID,
              methodID: ctx.payload.methodID,
              label: ctx.payload.label,
            }),
          )
          if (authorized.type === "throttled")
            return HttpServerResponse.jsonUnsafe(
              { error: "rate_limited", retryAfterSeconds: authorized.retryAfterSeconds },
              { status: 429, headers: { "retry-after": String(authorized.retryAfterSeconds) } },
            )
          return yield* response(Effect.succeed(authorized.value))
          // kilocode_change end
        }),
      )
      .handle(
        "integration.command.status",
        Effect.fn(function* (ctx) {
          const service = yield* Integration.Service
          if (!(yield* service.get(ctx.params.integrationID)))
            return yield* new IntegrationNotFoundError({
              integrationID: ctx.params.integrationID,
              message: `Integration not found: ${ctx.params.integrationID}`,
            })
          return yield* response(
            service.command
              .status({
                integrationID: ctx.params.integrationID,
                attemptID: ctx.params.attemptID,
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new IntegrationAttemptNotFoundError({
                      integrationID: error.integrationID,
                      attemptID: error.attemptID,
                      message: `Command attempt not found: ${error.attemptID}`,
                    }),
                ),
              ),
          )
        }),
      )
      .handle(
        "integration.command.cancel",
        Effect.fn(function* (ctx) {
          const service = yield* Integration.Service
          yield* service.command.cancel({
            integrationID: ctx.params.integrationID,
            attemptID: ctx.params.attemptID,
          })
          return HttpApiSchema.NoContent.make()
        }),
      )
  }),
)
