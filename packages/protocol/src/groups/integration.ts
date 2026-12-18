import { Integration } from "@opencode/schema/integration"
import { Location } from "@opencode/schema/location"
import { Form } from "@opencode/schema/form"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import {
  ForbiddenError, // kilocode_change
  IntegrationAttemptNotFoundError,
  IntegrationMethodNotFoundError,
  IntegrationNotFoundError,
  InvalidRequestError,
} from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

// kilocode_change start - build both profiles from the same endpoint definitions
const oauthConnect = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  HttpApiEndpoint.post("integration.oauth.connect", "/api/integration/:integrationID/connect/oauth", {
    params: { integrationID: Integration.ID },
    query: LocationQuery,
    payload: Schema.Struct({
      methodID: Integration.MethodID,
      answer: Schema.optional(Form.Answer),
      label: Schema.optional(Schema.String),
      ...fields,
    }),
    success: Location.response(Integration.Attempt),
    error: [InvalidRequestError, ForbiddenError], // kilocode_change(managed-account) - the local-peer refusal is declared
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      OpenApi.annotations({
        identifier: "integration.oauth.connect",
        summary: "Begin OAuth connection",
        description: "Start an OAuth attempt and return the authorization details.",
      }),
    )

const oauthStatus = <Status extends Schema.Top>(status: Status) =>
  HttpApiEndpoint.get("integration.oauth.status", "/api/integration/:integrationID/connect/oauth/:attemptID", {
    params: { integrationID: Integration.ID, attemptID: Integration.AttemptID },
    query: LocationQuery,
    success: Location.response(status),
    error: [IntegrationNotFoundError, IntegrationAttemptNotFoundError, ForbiddenError], // kilocode_change(managed-account)
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      OpenApi.annotations({
        identifier: "integration.oauth.status",
        summary: "Get OAuth attempt status",
        description: "Poll the current status of an OAuth attempt.",
      }),
    )

const cancelName = "integration.oauth.cancel"
const cancelPath = "/api/integration/:integrationID/connect/oauth/:attemptID"
const cancelOptions = {
  params: { integrationID: Integration.ID, attemptID: Integration.AttemptID },
  query: LocationQuery,
  success: HttpApiSchema.NoContent,
}
const cancelOpenApi = OpenApi.annotations({
  identifier: cancelName,
  summary: "Cancel OAuth connection",
  description: "Cancel an OAuth attempt and release its resources.",
})
const legacyCancel = HttpApiEndpoint.delete(cancelName, cancelPath, cancelOptions)
  .annotateMerge(locationQueryOpenApi)
  .annotateMerge(cancelOpenApi)
const oauthCancel = HttpApiEndpoint.delete(cancelName, cancelPath, { ...cancelOptions, error: ForbiddenError })
  .annotateMerge(locationQueryOpenApi)
  .annotateMerge(cancelOpenApi)

const oauthConfirm = HttpApiEndpoint.post(
  "integration.oauth.confirm",
  "/api/integration/:integrationID/connect/oauth/:attemptID/confirm",
  {
    params: { integrationID: Integration.ID, attemptID: Integration.AttemptID },
    query: LocationQuery,
    payload: Schema.Struct({ accept: Schema.Literal(true) }),
    success: Integration.Confirmation,
    error: [IntegrationNotFoundError, IntegrationAttemptNotFoundError, InvalidRequestError, ForbiddenError],
  },
)
  .annotateMerge(locationQueryOpenApi)
  .annotateMerge(
    OpenApi.annotations({
      identifier: "integration.oauth.confirm",
      summary: "Confirm a held managed connection",
      description:
        "Publish the profile-verified grant of a held managed Kilo attempt. Only that attempt can be confirmed; a stale, cancelled, or mismatched attempt publishes nothing.",
    }),
  )

const makeIntegrationGroup = <
  Connect extends HttpApiEndpoint.Constraint,
  Status extends HttpApiEndpoint.Constraint,
  const Tail extends readonly [HttpApiEndpoint.Constraint, ...HttpApiEndpoint.Constraint[]],
>(connect: Connect, status: Status, tail: Tail) =>
  HttpApiGroup.make("server.integration")
// kilocode_change end
  .add(
    HttpApiEndpoint.get("integration.list", "/api/integration", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Integration.Info)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.list",
          summary: "List integrations",
          description: "Retrieve available integrations and their authentication methods.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("integration.get", "/api/integration/:integrationID", {
      params: { integrationID: Integration.ID },
      query: LocationQuery,
      success: Location.response(Integration.Info),
      error: IntegrationNotFoundError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.get",
          summary: "Get integration",
          description: "Retrieve one integration and its authentication methods.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("integration.wellknown.add", "/api/experimental/integration/wellknown", {
      query: LocationQuery,
      payload: Schema.Struct({ url: Schema.String }),
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.integration.wellknown.add",
          summary: "Add wellknown integration",
          description: "Discover and persist an experimental wellknown integration source.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("integration.connect.key", "/api/integration/:integrationID/connect/key", {
      params: { integrationID: Integration.ID },
      query: LocationQuery,
      payload: Schema.Struct({
        key: Schema.String,
        answer: Schema.optional(Form.Answer),
        label: Schema.optional(Schema.String),
      }),
      success: HttpApiSchema.NoContent,
      error: [IntegrationNotFoundError, InvalidRequestError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.connect.key",
          summary: "Connect with key",
          description: "Run a key authentication method and store the resulting credential.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("integration.connect.external", "/api/integration/:integrationID/connect/external", {
      params: { integrationID: Integration.ID },
      query: LocationQuery,
      payload: Schema.Struct({
        methodID: Integration.MethodID,
        answer: Schema.optional(Form.Answer),
        label: Schema.optional(Schema.String),
      }),
      success: HttpApiSchema.NoContent,
      error: [IntegrationNotFoundError, InvalidRequestError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.connect.external",
          summary: "Connect with external credentials",
          description: "Run an external authentication method and store a reference to its credential source.",
        }),
      ),
  )
  .add(connect, status) // kilocode_change(managed-account) - documents the selected wire profile
  .add(
    HttpApiEndpoint.post(
      "integration.oauth.complete",
      "/api/integration/:integrationID/connect/oauth/:attemptID/complete",
      {
        params: { integrationID: Integration.ID, attemptID: Integration.AttemptID },
        query: LocationQuery,
        payload: Schema.Struct({ code: Schema.optional(Schema.String) }),
        success: HttpApiSchema.NoContent,
        error: [IntegrationNotFoundError, IntegrationAttemptNotFoundError, InvalidRequestError, ForbiddenError], // kilocode_change(managed-account)
      },
    )
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.oauth.complete",
          summary: "Complete OAuth connection",
          description:
            "Complete a code-based OAuth attempt and store the resulting credential. For an automatic attempt with `paste`, `code` is the redirect URL copied from the browser, and the result arrives through the attempt status.",
        }),
      ),
  )
  .add(...tail) // kilocode_change(managed-account) - legacy has no confirm route or forbidden cancel response
  .add(
    HttpApiEndpoint.post("integration.command.connect", "/api/integration/:integrationID/connect/command", {
      params: { integrationID: Integration.ID },
      query: LocationQuery,
      payload: Schema.Struct({
        methodID: Integration.MethodID,
        label: Schema.optional(Schema.String),
      }),
      success: Location.response(Integration.CommandAttempt),
      error: [IntegrationNotFoundError, IntegrationMethodNotFoundError, InvalidRequestError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.command.connect",
          summary: "Begin command connection",
          description: "Start a command authentication attempt.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("integration.command.status", "/api/integration/:integrationID/connect/command/:attemptID", {
      params: { integrationID: Integration.ID, attemptID: Integration.AttemptID },
      query: LocationQuery,
      success: Location.response(Integration.CommandAttemptStatus),
      error: [IntegrationNotFoundError, IntegrationAttemptNotFoundError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.command.status",
          summary: "Get command attempt status",
          description: "Poll the current status and output of a command authentication attempt.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.delete("integration.command.cancel", "/api/integration/:integrationID/connect/command/:attemptID", {
      params: { integrationID: Integration.ID, attemptID: Integration.AttemptID },
      query: LocationQuery,
      success: HttpApiSchema.NoContent,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "integration.command.cancel",
          summary: "Cancel command connection",
          description: "Cancel a command authentication attempt and terminate its process.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({ title: "integration", description: "Integration discovery and authentication routes." }),
  )

// kilocode_change start - generated SDKs retain the complete opt-in wire; runtime may document the legacy profile
export const IntegrationGroup = makeIntegrationGroup(
  oauthConnect({ reconnect: Schema.optionalKey(Schema.Literal(true)) }),
  oauthStatus(Integration.AttemptStatus),
  [oauthConfirm, oauthCancel],
)
export const LegacyIntegrationGroup = makeIntegrationGroup(
  oauthConnect({}),
  oauthStatus(Integration.LegacyAttemptStatus.annotate({ identifier: "Integration.AttemptStatus" })),
  [legacyCancel],
)
// kilocode_change end
