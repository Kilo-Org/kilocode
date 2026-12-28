import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "@/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "@/server/routes/instance/httpapi/middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRoutingQueryFields,
} from "@/server/routes/instance/httpapi/middleware/workspace-routing"
import { described } from "@/server/routes/instance/httpapi/groups/metadata"
import { RetryAfterSeconds } from "@/kilocode/account/wire"

const root = "/remote"

export const RemoteStatus = Schema.Struct({
  enabled: Schema.Boolean,
  connected: Schema.Boolean,
})

/**
 * `tenant=personal` hosts this process's live personal sessions on the selected-tenant roster
 * instead of the account-wide relay. No organization can be selected.
 */
export const RemoteEnableQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  tenant: Schema.optional(Schema.Literal("personal")),
})

const remoteEnableError = (
  [
    ["signed_out", 401],
    ["reconnect_required", 403],
    ["rate_limited", 429],
    ["unavailable", 503],
  ] as const
).map(([error, httpApiStatus]) =>
  Schema.Struct({
    error: Schema.Literal(error),
    message: Schema.String,
    retryAfterSeconds: Schema.optionalKey(RetryAfterSeconds),
  }).annotate({ httpApiStatus }),
)

export const RemotePaths = {
  enable: `${root}/enable`,
  disable: `${root}/disable`,
  status: `${root}/status`,
} as const

export const RemoteApi = HttpApi.make("remote")
  .add(
    HttpApiGroup.make("remote")
      .add(
        HttpApiEndpoint.post("enable", RemotePaths.enable, {
          query: RemoteEnableQuery,
          success: described(RemoteStatus, "Remote connection enabled"),
          error: remoteEnableError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "remote.enable",
            summary: "Enable remote connection",
            description: "Enable WebSocket connection to UserConnectionDO for real-time session relay and commands.",
          }),
        ),
        HttpApiEndpoint.post("disable", RemotePaths.disable, {
          query: WorkspaceRoutingQuery,
          success: described(RemoteStatus, "Remote connection disabled"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "remote.disable",
            summary: "Disable remote connection",
            description: "Close the remote WebSocket connection to UserConnectionDO.",
          }),
        ),
        HttpApiEndpoint.get("status", RemotePaths.status, {
          query: WorkspaceRoutingQuery,
          success: described(RemoteStatus, "Remote connection status"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "remote.status",
            summary: "Get remote connection status",
            description: "Get the current state of the remote WebSocket connection.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "remote",
          description: "Kilo remote connection routes.",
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
