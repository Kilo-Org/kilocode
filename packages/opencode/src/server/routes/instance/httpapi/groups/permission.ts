import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { PermissionNotFoundError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"

const root = "/permission"
const ReplyPayload = Schema.Struct({
  reply: PermissionV1.Reply,
  message: Schema.optional(Schema.String),
  interactive: Schema.optional(Schema.Boolean), // kilocode_change - human-answered flag for protected approvals
})

// kilocode_change start
export const SaveAlwaysRulesBody = Schema.Struct({
  approvedAlways: Schema.Array(Schema.String).pipe(Schema.optional),
  deniedAlways: Schema.Array(Schema.String).pipe(Schema.optional),
  removedAlways: Schema.Array(Schema.String).pipe(Schema.optional),
})

export const AllowEverythingBody = Schema.Struct({
  enable: Schema.Boolean,
  requestID: Schema.optional(Schema.String),
  sessionID: Schema.optional(Schema.String),
})
// kilocode_change end

export const PermissionApi = HttpApi.make("permission")
  .add(
    HttpApiGroup.make("permission")
      .add(
        HttpApiEndpoint.get("list", root, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(PermissionV1.Request), "List of pending permissions"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "permission.list",
            summary: "List pending permissions",
            description: "Get all pending permission requests across all sessions.",
          }),
        ),
        HttpApiEndpoint.post("reply", `${root}/:requestID/reply`, {
          params: { requestID: PermissionV1.ID },
          query: WorkspaceRoutingQuery,
          payload: ReplyPayload,
          // kilocode_change start
          success: described(
            Schema.Boolean,
            "True if the request is settled; false if the reply was refused and it remains pending",
          ),
          // kilocode_change end
          error: [HttpApiError.BadRequest, PermissionNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "permission.reply",
            summary: "Respond to permission request",
            description: "Approve or deny a permission request from the AI assistant.",
          }),
        ),
        // kilocode_change start
        HttpApiEndpoint.get("policy", `${root}/policy`, {
          query: WorkspaceRoutingQuery,
          success: described(PermissionV1.ManagedState, "Managed permission policy state"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "permission.policy",
            summary: "Get managed permission policy state",
            description: "Get the effective organization permission policy status without rules or credentials.",
          }),
        ),
        HttpApiEndpoint.post("saveAlwaysRules", `${root}/:requestID/always-rules`, {
          params: { requestID: PermissionV1.ID },
          query: WorkspaceRoutingQuery,
          payload: SaveAlwaysRulesBody,
          success: described(Schema.Boolean, "True if processed; false if permanent approval is not permitted"),
          error: [PermissionNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "permission.saveAlwaysRules",
            summary: "Save always-allow/deny permission rules",
            description:
              "Save approved/denied always-rules for a pending permission request, and delete the rules named in removedAlways.",
          }),
        ),
        HttpApiEndpoint.post("allowEverything", `${root}/allow-everything`, {
          query: WorkspaceRoutingQuery,
          payload: AllowEverythingBody,
          success: described(Schema.Boolean, "Success"),
          error: [HttpApiError.BadRequest, PermissionNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "permission.allowEverything",
            summary: "Allow everything",
            description: "Enable or disable allowing all permissions without prompts.",
          }),
        ),
        // kilocode_change end
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "permission",
          description: "Experimental HttpApi permission routes.",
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
