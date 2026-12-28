import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "@/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "@/server/routes/instance/httpapi/middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRoutingQueryFields,
} from "@/server/routes/instance/httpapi/middleware/workspace-routing"
import { described } from "@/server/routes/instance/httpapi/groups/metadata"
import { QueryBoolean } from "@/server/routes/instance/httpapi/groups/query"
import { AccountState, AccountUnavailable, ManagedAccountApiError } from "@/kilocode/account/wire"
import { AccountContextError, ClientContext, WorkDenied } from "@/kilocode/permission/account-context-wire"

const root = "/kilo"
const ContextQuery = Schema.Struct({ ...WorkspaceRoutingQueryFields, refresh: Schema.optional(QueryBoolean) })
const Scope = Schema.optional(Schema.Literal("policy"))

export const Organization = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
})

export const Profile = Schema.Struct({
  email: Schema.String,
  name: Schema.optional(Schema.String),
  organizations: Schema.optional(Schema.Array(Organization)),
  selectedOrganizationId: Schema.optional(Schema.String),
  hasPersonalAccount: Schema.optional(Schema.Boolean),
})

export const Balance = Schema.Struct({
  balance: Schema.Finite,
})

export const KiloPassState = Schema.Struct({
  currentPeriodBaseCreditsUsd: Schema.Finite,
  currentPeriodUsageUsd: Schema.Finite,
  currentPeriodBonusCreditsUsd: Schema.Finite,
  nextBillingAt: Schema.optional(Schema.NullOr(Schema.String)),
})

export const ProfileWithBalance = Schema.Struct({
  profile: Profile,
  balance: Schema.NullOr(Balance),
  balanceScope: Schema.optional(Schema.Literals(["personal", "organization"])),
  kiloPass: Schema.NullOr(KiloPassState),
  currentOrgId: Schema.NullOr(Schema.String),
  policyOrganization: Schema.optional(Schema.Literal(true)),
  accountVersion: Schema.optional(Schema.NullOr(Schema.String)),
  clientContext: Schema.optional(ClientContext),
  workDenied: Schema.optional(WorkDenied),
})

export const AuthStatus = Schema.Struct({
  authenticated: Schema.Boolean,
  type: Schema.optional(Schema.Literals(["api", "oauth"])),
  organizationId: Schema.optional(Schema.String),
  uts: Schema.optional(AccountState),
  legacyAccount: Schema.optional(Schema.Boolean), // kilocode_change - Kilo auth entry presence only
  clientContext: Schema.optional(ClientContext),
  workDenied: Schema.optional(WorkDenied),
})

export const NotificationAction = Schema.Struct({
  actionText: Schema.String,
  actionURL: Schema.String,
})

export const Notification = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  message: Schema.String,
  action: Schema.optional(NotificationAction),
  showIn: Schema.optional(Schema.Array(Schema.String)),
  suggestModelId: Schema.optional(Schema.String),
})

export const OrganizationBody = Schema.Struct({
  organizationId: Schema.NullOr(Schema.String),
})

export const OrganizationStartBody = Schema.Struct({
  organizationId: Schema.NullOr(Schema.String),
  flow: Schema.optional(Schema.Literals(["auto", "browser", "device"])),
})

export const OrganizationStart = Schema.Union([
  Schema.Struct({ status: Schema.Literal("completed") }),
  Schema.Struct({
    status: Schema.Literal("pending"),
    attemptID: Schema.String,
    kind: Schema.Literal("browser"),
    url: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("pending"),
    attemptID: Schema.String,
    kind: Schema.Literal("device"),
    url: Schema.String,
    completeUrl: Schema.optional(Schema.String),
    code: Schema.String,
    expiresAt: Schema.Finite,
  }),
])

export const OrganizationCompleteBody = Schema.Struct({
  attemptID: Schema.String,
})

const OrganizationErrors = [
  HttpApiError.BadRequest,
  HttpApiError.Unauthorized,
  HttpApiError.Forbidden,
  AccountUnavailable,
  AccountContextError,
  ManagedAccountApiError,
] as const

export const CloudSession = Schema.Struct({
  session_id: Schema.String,
  title: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  version: Schema.Finite,
})

export const CloudSessions = Schema.Struct({
  cliSessions: Schema.Array(CloudSession),
  nextCursor: Schema.NullOr(Schema.String),
})

export const CloudSessionImportBody = Schema.Struct({
  sessionId: Schema.String,
})

export class CloudSessionImportError extends Schema.ErrorClass<CloudSessionImportError>("CloudSessionImportError")(
  { error: Schema.String },
  { httpApiStatus: 500 },
) {}

export class CloudSessionInvalidResponse extends Schema.ErrorClass<CloudSessionInvalidResponse>("CloudSessionInvalidResponse")(
  { error: Schema.Literal("invalid_cloud_session_response") },
  { httpApiStatus: 422 },
) {}

const CloudSessionReadErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.Forbidden,
  HttpApiError.NotFound,
  CloudSessionInvalidResponse,
  ManagedAccountApiError,
  AccountUnavailable,
] as const

const GroupEntry = Schema.Union([
  Schema.String,
  Schema.Tuple([
    Schema.String,
    Schema.Struct({
      fileRegex: Schema.optional(Schema.String),
      description: Schema.optional(Schema.String),
    }),
  ]),
])

export const OrganizationMode = Schema.Struct({
  id: Schema.String,
  organization_id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  created_by: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
  config: Schema.Struct({
    roleDefinition: Schema.optional(Schema.String),
    whenToUse: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    customInstructions: Schema.optional(Schema.String),
    groups: Schema.optional(Schema.Array(GroupEntry)),
  }),
})

export const OrganizationModes = Schema.Struct({
  modes: Schema.Array(OrganizationMode),
})

export const AudioTranscriptionsBody = Schema.Struct({
  model: Schema.String,
  input_audio: Schema.Struct({
    data: Schema.String,
    format: Schema.String,
  }),
  language: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  temperature: Schema.optional(Schema.Finite),
})

export const TranscriptionResponse = Schema.Struct({
  text: Schema.String,
  usage: Schema.optional(Schema.Unknown),
})

export const ImageModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
})

export const TranscriptionModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
})

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const CloudMessage = Schema.StructWithRest(
  Schema.Struct({
    info: Schema.StructWithRest(
      Schema.Struct({
        id: Schema.String,
        sessionID: Schema.String,
        role: Schema.Literals(["user", "assistant"]),
        time: Schema.Struct({
          created: Schema.Finite,
          completed: Schema.optional(Schema.Finite),
        }),
      }),
      [UnknownRecord],
    ),
    parts: Schema.Array(
      Schema.StructWithRest(
        Schema.Struct({
          id: Schema.String,
          sessionID: Schema.String,
          messageID: Schema.String,
          type: Schema.String,
        }),
        [UnknownRecord],
      ),
    ),
  }),
  [UnknownRecord],
)

export const CloudSessionData = Schema.Struct({
  info: Schema.StructWithRest(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      time: Schema.Struct({
        created: Schema.Finite,
        updated: Schema.Finite,
      }),
    }),
    [UnknownRecord],
  ),
  messages: Schema.Array(CloudMessage),
})

export const KiloGatewayPaths = {
  modes: `${root}/modes`,
  profile: `${root}/profile`,
  authStatus: `${root}/auth-status`,
  audioTranscriptions: `${root}/audio/transcriptions`,
  imageModels: `${root}/models/images`,
  transcriptionModels: `${root}/models/transcriptions`,
  notifications: `${root}/notifications`,
  organization: `${root}/organization`,
  organizationStart: `${root}/organization/start`,
  organizationComplete: `${root}/organization/complete`,
  cloudSessions: `${root}/cloud-sessions`,
  cloudSession: `${root}/cloud/session/:id`,
  cloudSessionImport: `${root}/cloud/session/import`,
} as const

export const KiloGatewayApi = HttpApi.make("kilo")
  .add(
    HttpApiGroup.make("kilo")
      .add(
        HttpApiEndpoint.get("profile", KiloGatewayPaths.profile, {
          query: Schema.Struct({ ...ContextQuery.fields, scope: Scope }),
          success: described(ProfileWithBalance, "Profile data"),
          error: [HttpApiError.BadRequest, HttpApiError.Unauthorized, ManagedAccountApiError, AccountUnavailable],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.profile",
            summary: "Get Kilo Gateway profile",
            description: "Fetch user profile and organizations from Kilo Gateway",
          }),
        ),
        HttpApiEndpoint.get("authStatus", KiloGatewayPaths.authStatus, {
          query: ContextQuery,
          success: described(AuthStatus, "Kilo authentication status"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.authStatus",
            summary: "Get Kilo authentication status",
            description: "Report the effective Kilo credential and account context used for Gateway requests",
          }),
        ),
        HttpApiEndpoint.get("modes", KiloGatewayPaths.modes, {
          query: WorkspaceRoutingQuery,
          success: described(OrganizationModes, "Organization modes list"),
          error: AccountUnavailable,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.modes",
            summary: "Get organization custom modes",
            description: "Fetch custom modes defined for the current organization",
          }),
        ),
        HttpApiEndpoint.post("audioTranscriptions", KiloGatewayPaths.audioTranscriptions, {
          query: WorkspaceRoutingQuery,
          payload: AudioTranscriptionsBody,
          success: described(TranscriptionResponse, "Transcription response"),
          error: [HttpApiError.BadRequest, HttpApiError.Unauthorized, AccountUnavailable, AccountContextError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.audio.transcriptions",
            summary: "Speech to text transcription",
            description: "Proxy an audio transcription request to the Kilo Gateway",
          }),
        ),
        HttpApiEndpoint.get("imageModels", KiloGatewayPaths.imageModels, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(ImageModel), "Image-capable model list"),
          error: [HttpApiError.BadRequest, HttpApiError.Unauthorized, AccountUnavailable],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.models.images",
            summary: "Image generation models",
            description: "List image-capable models from the Kilo Gateway OpenRouter passthrough",
          }),
        ),
        HttpApiEndpoint.get("transcriptionModels", KiloGatewayPaths.transcriptionModels, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(TranscriptionModel), "Speech-to-text model list"),
          error: [HttpApiError.BadRequest, HttpApiError.Unauthorized, AccountUnavailable],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.models.transcriptions",
            summary: "Speech-to-text models",
            description: "List transcription-capable models from the Kilo Gateway catalog",
          }),
        ),
        HttpApiEndpoint.get("notifications", KiloGatewayPaths.notifications, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(Notification), "Notifications list"),
          error: [HttpApiError.BadRequest, HttpApiError.Unauthorized, AccountUnavailable],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.notifications",
            summary: "Get Kilo notifications",
            description: "Fetch notifications from Kilo Gateway for CLI display",
          }),
        ),
        HttpApiEndpoint.post("organization", KiloGatewayPaths.organization, {
          query: { ...WorkspaceRoutingQueryFields, scope: Scope },
          payload: OrganizationBody,
          success: described(Schema.Boolean, "Organization updated successfully"),
          error: [...OrganizationErrors],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.organization.set",
            summary: "Update Kilo Gateway organization",
            description: "Switch the Gateway organization in legacy mode, or select a local policy organization with scope=policy in managed mode.",
          }),
        ),
        HttpApiEndpoint.post("organizationStart", KiloGatewayPaths.organizationStart, {
          query: { ...WorkspaceRoutingQueryFields, scope: Scope },
          payload: OrganizationStartBody,
          success: described(OrganizationStart, "Organization switch completed, or its consent challenge"),
          error: [...OrganizationErrors],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.organization.start",
            summary: "Start a Kilo policy organization switch",
            description:
              "Select a local policy organization with scope=policy. Completes at once when no consent is needed; otherwise returns the browser or device challenge and keeps the switch running for kilo.organization.complete.",
          }),
        ),
        HttpApiEndpoint.post("organizationComplete", KiloGatewayPaths.organizationComplete, {
          query: { ...WorkspaceRoutingQueryFields, scope: Scope },
          payload: OrganizationCompleteBody,
          success: described(Schema.Boolean, "Organization updated successfully"),
          error: [...OrganizationErrors],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.organization.complete",
            summary: "Complete a Kilo policy organization switch",
            description:
              "Wait for the switch kilo.organization.start returned as pending. Disconnecting cancels the switch.",
          }),
        ),
        HttpApiEndpoint.delete("organizationCancel", KiloGatewayPaths.organization, {
          query: { ...WorkspaceRoutingQueryFields, scope: Scope, attemptID: Schema.optional(Schema.String) },
          success: described(Schema.Boolean, "Whether a pending organization switch was cancelled"),
          error: [...OrganizationErrors],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.organization.cancel",
            summary: "Cancel a Kilo policy organization switch",
            description: "Cancel the pending policy organization switch, or only attemptID when given.",
          }),
        ),
        HttpApiEndpoint.get("cloudSessions", KiloGatewayPaths.cloudSessions, {
          query: {
            ...WorkspaceRoutingQueryFields,
            cursor: Schema.optional(Schema.String),
            limit: Schema.optional(Schema.String),
            gitUrl: Schema.optional(Schema.String),
          },
          success: described(CloudSessions, "Cloud sessions list"),
          error: [HttpApiError.BadRequest, ...CloudSessionReadErrors],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.cloudSessions",
            summary: "Get cloud sessions",
            description: "Fetch cloud CLI sessions from Kilo API",
          }),
        ),
        HttpApiEndpoint.get("cloudSession", KiloGatewayPaths.cloudSession, {
          params: { id: Schema.String },
          query: WorkspaceRoutingQuery,
          success: described(CloudSessionData, "Cloud session data"),
          error: [HttpApiError.BadRequest, ...CloudSessionReadErrors],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.cloud.session.get",
            summary: "Get cloud session",
            description: "Fetch full session data from the Kilo cloud for preview",
          }),
        ),
        HttpApiEndpoint.post("cloudSessionImport", KiloGatewayPaths.cloudSessionImport, {
          query: WorkspaceRoutingQuery,
          payload: CloudSessionImportBody,
          success: described(CloudSessionData.fields.info, "Imported session info"),
          error: [HttpApiError.BadRequest, CloudSessionImportError, ...CloudSessionReadErrors],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "kilo.cloud.session.import",
            summary: "Import session from cloud",
            description: "Download a cloud-synced session and write it to local storage with fresh IDs.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "kilo",
          description: "Kilo Gateway routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "kilo HttpApi",
      version: "0.0.1",
      description: "Kilo HttpApi surface.",
    }),
  )
