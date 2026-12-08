import { Authorization } from "@/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "@/server/routes/instance/httpapi/middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
} from "@/server/routes/instance/httpapi/middleware/workspace-routing"
import { described } from "@/server/routes/instance/httpapi/groups/metadata"
import { ConflictError, ServiceUnavailableError } from "@/server/routes/instance/httpapi/errors"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"

export const ReloadPaths = {
  reload: "/instance/reload",
} as const

export const InstanceReloadApi = HttpApi.make("instance-reload")
  .add(
    HttpApiGroup.make("instance-reload")
      .add(
        HttpApiEndpoint.post("reload", ReloadPaths.reload, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Instance reloaded"),
          error: [ConflictError, ServiceUnavailableError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "instance.reload",
            summary: "Reload project",
            description:
              "Dispose and reboot the project's loaded instances, reload configuration from disk, and revalidate the current organization policy. Returns 409 while a session is running and 503 if the policy could not be refreshed.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "instance-reload",
          description: "Kilo instance reload route.",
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
