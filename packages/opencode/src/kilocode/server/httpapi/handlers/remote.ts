import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { HttpServerResponse } from "effect/unstable/http"
import { EffectBridge } from "@/effect/bridge"
import { KiloSessions } from "@/kilo-sessions/kilo-sessions"
import { remoteAccessError } from "@/kilo-sessions/remote-access"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"

export const remoteHandlers = HttpApiBuilder.group(InstanceHttpApi, "remote", (handlers) =>
  Effect.gen(function* () {
    const enable = Effect.fn("RemoteHttpApi.enable")(function* () {
      return yield* EffectBridge.fromPromise(async () => {
        try {
          await KiloSessions.enableRemote()
          return HttpServerResponse.jsonUnsafe(KiloSessions.remoteStatus())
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
