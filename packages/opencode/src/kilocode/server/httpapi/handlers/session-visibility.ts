import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { ModelUsage } from "@/kilocode/session/model-usage"
import * as Visibility from "@/kilocode/session/visibility"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { notFound } from "@/server/routes/instance/httpapi/errors"
import { Storage } from "@/storage/storage"
import { Database } from "@opencode-ai/core/database/database"
import type { SessionVisibility } from "@opencode-ai/schema/kilocode/session-visibility"
import { Effect } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"

const response = (value: SessionVisibility) =>
  HttpServerResponse.jsonUnsafe(value, { headers: { "cache-control": "no-store" } })

export const sessionVisibilityHandlers = HttpApiBuilder.group(InstanceHttpApi, "session-visibility", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const cfg = yield* Config.Service
    const storage = yield* Storage.Service
    const { db } = yield* Database.Service

    return handlers
      .handle("visibility", ({ params }) =>
        Effect.gen(function* () {
          const family = yield* ModelUsage.family(params.sessionID, db)
          if (!family) return yield* Effect.fail(notFound(`Session not found: ${params.sessionID}`))
          return response(
            yield* Visibility.forSessions(
              family.map((item) => item.id),
              storage,
              auth,
              cfg,
            ),
          )
        }),
      )
      .handle("cloudVisibility", ({ params }) =>
        Visibility.forCloud(params.sessionID, auth, cfg).pipe(Effect.map(response)),
      )
  }),
)
