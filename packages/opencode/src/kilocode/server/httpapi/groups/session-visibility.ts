import { SessionID } from "@/session/schema"
import { ApiNotFoundError } from "@/server/routes/instance/httpapi/errors"
import { described } from "@/server/routes/instance/httpapi/groups/metadata"
import { Authorization } from "@/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "@/server/routes/instance/httpapi/middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
} from "@/server/routes/instance/httpapi/middleware/workspace-routing"
import { SessionVisibility } from "@opencode-ai/schema/kilocode/session-visibility"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"

export const SessionVisibilityApi = HttpApi.make("session-visibility").add(
  HttpApiGroup.make("session-visibility")
    .add(
      HttpApiEndpoint.get("visibility", "/session/:sessionID/visibility", {
        params: { sessionID: SessionID },
        query: WorkspaceRoutingQuery,
        success: described(SessionVisibility, "Presentation-only dollar visibility for the local session tree"),
        error: ApiNotFoundError,
      }).annotateMerge(
        OpenApi.annotations({ identifier: "session.visibility", summary: "Get session dollar visibility" }),
      ),
      HttpApiEndpoint.get("cloudVisibility", "/kilocode/session-visibility/cloud/:sessionID", {
        params: { sessionID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)) },
        query: WorkspaceRoutingQuery,
        success: described(SessionVisibility, "Presentation-only dollar visibility for authenticated Cloud history"),
      }).annotateMerge(
        OpenApi.annotations({ identifier: "session.cloudVisibility", summary: "Get Cloud session dollar visibility" }),
      ),
    )
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization),
)
