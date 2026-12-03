import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { HttpServerResponse } from "effect/unstable/http"
import { EffectBridge } from "@/effect/bridge"
import { KiloSessions } from "@/kilo-sessions/kilo-sessions"
import { RemoteAccessError, remoteAccessError } from "@/kilo-sessions/remote-access"
import { RemoteEnableQuery } from "@/kilocode/server/httpapi/groups/remote"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "remote" })

export const remoteHandlers = HttpApiBuilder.group(InstanceHttpApi, "remote", (handlers) =>
  Effect.gen(function* () {
    const enable = Effect.fn("RemoteHttpApi.enable")(function* (ctx: { query: typeof RemoteEnableQuery.Type }) {
      return yield* EffectBridge.fromPromise(async () => {
        try {
          if (ctx.query.tenant === undefined) await KiloSessions.enableRemote()
          else {
            const [{ openTenantRoster }, { openUrl }] = await Promise.all([
              import("@/kilocode/account/tenant-roster"),
              import("@opencode-ai/core/open"),
            ])
            const roster = await openTenantRoster(
              ctx.query.tenant,
              ({ url }) => log.info("authorize the Kilo roster in your browser", { url }),
              openUrl,
            )
            await KiloSessions.enableRemote(roster)
          }
          const status = KiloSessions.remoteStatus()
          if (ctx.query.tenant !== undefined && !status.connected) {
            throw new RemoteAccessError("unavailable", "Could not connect to the personal roster. Try again.")
          }
          return HttpServerResponse.jsonUnsafe(status)
        } catch (error) {
          const { outcome, message, retryAfterSeconds } = remoteAccessError(error)
          const status = { signed_out: 401, reconnect_required: 403, rate_limited: 429, unavailable: 503 }[outcome]
          return HttpServerResponse.jsonUnsafe(
            { error: outcome, message, retryAfterSeconds },
            {
              status,
              ...(retryAfterSeconds === undefined ? {} : { headers: { "Retry-After": String(retryAfterSeconds) } }),
            },
          )
        }
      })
    })

    const disable = Effect.fn("RemoteHttpApi.disable")(function* () {
      yield* Effect.sync(() => KiloSessions.disableRemote())
      return KiloSessions.remoteStatus()
    })

    const status = Effect.fn("RemoteHttpApi.status")(function* () {
      return yield* Effect.sync(() => KiloSessions.remoteStatus())
    })

    return handlers.handleRaw("enable", enable).handle("disable", disable).handle("status", status)
  }),
)
