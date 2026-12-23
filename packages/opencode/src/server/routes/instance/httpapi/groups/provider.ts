import { ProviderAuth } from "@/provider/auth"
import { Provider } from "@/provider/provider"

import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi" // kilocode_change
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery, WorkspaceRoutingQueryFields } from "../middleware/workspace-routing" // kilocode_change
import { described } from "./metadata"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { AccountFailureReason, ManagedAccountApiError, ReconnectCompletion, RetryAfterSeconds } from "@/kilocode/account/wire" // kilocode_change

// kilocode_change start
export const OAuthAuthorizeInput = Schema.Struct({
  ...ProviderAuth.AuthorizeInput.fields,
  flow: Schema.optional(Schema.Literals(["device", "loopback"])),
  reconnect: Schema.optional(Schema.Boolean), // kilocode_change - explicit managed reconnect selector
})
export const OAuthCallbackInput = Schema.Struct({
  ...ProviderAuth.CallbackInput.fields,
  attemptID: Schema.optional(Schema.String),
})
const OAuthAuthorization = Schema.Struct({
  ...ProviderAuth.Authorization.fields,
  attemptID: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.Int.annotate({ description: "Managed reconnect device deadline as Unix milliseconds" })),
}).annotate({ identifier: "ProviderAuthAuthorization" })

export const KiloAuthorizeRateLimited = Schema.Struct({
  name: Schema.Literal("BadRequest"),
  data: Schema.Struct({
    reason: Schema.Literal("rate_limited"),
    retryAfterSeconds: RetryAfterSeconds,
  }),
}).annotate({
  identifier: "KiloAuthorizeRateLimited",
  description: "Managed Kilo device authorization is rate limited. The Retry-After header gives the wait in seconds.",
  httpApiStatus: 429,
})
// kilocode_change end

const root = "/provider"

const ProviderAuthErrorName = Schema.Union([
  Schema.Literal("BadRequest"),
  Schema.Literal("ProviderAuthOauthMissing"),
  Schema.Literal("ProviderAuthOauthCodeMissing"),
  Schema.Literal("ProviderAuthOauthCallbackFailed"),
  Schema.Literal("ProviderAuthValidationFailed"),
])
export class ProviderAuthApiError extends Schema.ErrorClass<ProviderAuthApiError>("ProviderAuthError")(
  {
    name: ProviderAuthErrorName,
    data: Schema.Struct({
      providerID: Schema.optional(ProviderV2.ID),
      field: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
      reason: Schema.optional(AccountFailureReason), // kilocode_change
    }),
  },
  { httpApiStatus: 400 },
) {}

export const ProviderApi = HttpApi.make("provider")
  .add(
    HttpApiGroup.make("provider")
      .add(
        HttpApiEndpoint.get("list", root, {
          query: WorkspaceRoutingQuery,
          success: described(Provider.ListResult, "List of providers"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.list",
            summary: "List providers",
            description: "Get a list of all available AI providers, including both available and connected ones.",
          }),
        ),
        HttpApiEndpoint.get("auth", `${root}/auth`, {
          query: WorkspaceRoutingQuery,
          success: described(ProviderAuth.Methods, "Provider auth methods"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.auth",
            summary: "Get provider auth methods",
            description: "Retrieve available authentication methods for all AI providers.",
          }),
        ),
        HttpApiEndpoint.post("authorize", `${root}/:providerID/oauth/authorize`, {
          params: { providerID: ProviderV2.ID },
          query: WorkspaceRoutingQuery,
          payload: OAuthAuthorizeInput, // kilocode_change
          success: described(Schema.UndefinedOr(OAuthAuthorization), "Authorization URL and method"), // kilocode_change
          error: [ProviderAuthApiError, KiloAuthorizeRateLimited], // kilocode_change
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.oauth.authorize",
            summary: "Start OAuth authorization",
            description: "Start the OAuth authorization flow for a provider.",
          }),
        ),
        HttpApiEndpoint.post("callback", `${root}/:providerID/oauth/callback`, {
          params: { providerID: ProviderV2.ID },
          query: WorkspaceRoutingQuery,
          payload: OAuthCallbackInput, // kilocode_change
          success: described(Schema.Union([Schema.Boolean, ReconnectCompletion]), "OAuth callback processed successfully"), // kilocode_change
          error: ProviderAuthApiError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.oauth.callback",
            summary: "Handle OAuth callback",
            description: "Handle the OAuth callback from a provider after user authorization.",
          }),
        ),
        // kilocode_change start
        HttpApiEndpoint.delete("cancelKiloOAuth", `${root}/kilo/oauth`, {
          query: Schema.Struct({ ...WorkspaceRoutingQueryFields, attemptID: Schema.optional(Schema.String) }),
          success: described(Schema.Boolean, "Pending managed enrollment canceled"),
          error: [HttpApiError.NotFound, HttpApiError.Forbidden, ManagedAccountApiError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.oauth.cancelKilo",
            summary: "Cancel pending Kilo OAuth authorization",
            description: "Cancel managed enrollment without signing out an active Kilo account.",
          }),
        ),
        HttpApiEndpoint.post("confirmKiloOAuth", `${root}/kilo/oauth/confirm`, {
          payload: Schema.Struct({ attemptID: Schema.String }),
          success: described(ReconnectCompletion, "Managed reconnect confirmed"),
          error: [HttpApiError.NotFound, HttpApiError.Forbidden, ManagedAccountApiError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.oauth.confirmKilo",
            summary: "Confirm a held Kilo reconnect",
            description: "Publish the issuer-verified account of one held reconnect attempt.",
          }),
        ),
        // kilocode_change end
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "provider",
          description: "Experimental HttpApi provider routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
