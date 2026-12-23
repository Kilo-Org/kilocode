import { Auth } from "@/auth"
import { Config } from "@/config/config"
import * as InstanceState from "@/effect/instance-state"
import * as Managed from "@/kilocode/permission/managed-context"
import { invalidateCatalog } from "@/kilocode/provider/uts-gateway"
import { reloadProject } from "@/kilocode/project/reload"
import { InstanceStore } from "@/project/instance-store"
import { SessionStatus } from "@/session/status"
import { ConflictError, ServiceUnavailableError } from "@/server/routes/instance/httpapi/errors"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import type { SessionID } from "@/session/schema"

export function hasActiveSession(statuses: Map<SessionID, SessionStatus.Info>): boolean {
  for (const info of statuses.values()) {
    if (info.type !== "idle") return true
  }
  return false
}

export const instanceReloadHandlers = HttpApiBuilder.group(InstanceHttpApi, "instance-reload", (handlers) =>
  Effect.gen(function* () {
    const store = yield* InstanceStore.Service
    const auth = yield* Auth.Service
    const cfg = yield* Config.Service

    const reload = Effect.fn("InstanceReloadHttpApi.reload")(function* () {
      const ctx = yield* InstanceState.context
      if (hasActiveSession(yield* SessionStatus.listAll())) {
        return yield* Effect.fail(
          new ConflictError({
            message:
              "Cannot reload while a session is running in this project. Wait for it to finish or abort it first.",
          }),
        )
      }
      yield* reloadProject(store, String(ctx.project.id), ctx.directory)
      invalidateCatalog()
      const policy = yield* Managed.resolve(auth, cfg, undefined, "reload")
      if (policy.status === "unavailable") {
        return yield* new ServiceUnavailableError({
          message: "Project reloaded, but the organization policy could not be refreshed. Retry reload.",
          service: "organization-policy",
        })
      }
      return true
    })

    return handlers.handle("reload", reload)
  }),
)
