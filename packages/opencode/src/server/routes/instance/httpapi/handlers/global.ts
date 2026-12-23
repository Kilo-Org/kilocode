import { Config } from "@/config/config"
import { GlobalBus, type GlobalEvent as GlobalBusEvent } from "@/bus/global"
import { EffectBridge } from "@/effect/bridge"
import { EventV2 } from "@opencode-ai/core/event"
import { DeepHealth } from "@/kilocode/server/deep-health" // kilocode_change
import { Installation } from "@/installation"
import { disconnect } from "@/kilocode/server/sse" // kilocode_change
import { copied } from "@/kilocode/event-wire" // kilocode_change
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { publicAccountConfig } from "@/kilocode/account/public-config" // kilocode_change
import { Effect, Queue } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http" // kilocode_change - raw request needed for Kilo SSE
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { RootHttpApi } from "../api"
import { GlobalUpgradeInput } from "../groups/global"

function eventData(data: unknown): Sse.Event {
  return {
    _tag: "Event",
    event: "message",
    id: undefined,
    data: JSON.stringify(data),
  }
}

// kilocode_change start
function eventResponse(request: HttpServerRequest.HttpServerRequest) {
  return Effect.gen(function* () {
    // kilocode_change end
    yield* Effect.logInfo("global event connected")
    const events = Stream.callback<GlobalBusEvent>((queue) => {
      // kilocode_change start
      const handler = (event: GlobalBusEvent) => {
        if (request.headers["x-kilo-sse-skip-fork-sync"] === "1" && copied in event) return
        Queue.offerUnsafe(queue, event)
      }
      // kilocode_change end
      return Effect.acquireRelease(
        Effect.sync(() => GlobalBus.on("event", handler)),
        () => Effect.sync(() => GlobalBus.off("event", handler)),
      )
    })
    const heartbeat = Stream.tick("10 seconds").pipe(
      Stream.drop(1),
      Stream.map(() => ({ payload: { id: EventV2.ID.create(), type: "server.heartbeat", properties: {} } })),
    )

    return HttpServerResponse.stream(
      Stream.make({ payload: { id: EventV2.ID.create(), type: "server.connected", properties: {} } }).pipe(
        Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
        Stream.map(eventData),
        Stream.pipeThroughChannel(Sse.encode()),
        Stream.encodeText,
        // kilocode_change start - prevent disconnected SSE clients from retaining full diff payloads
        // Explicit interruption closes the stream scope, unregisters its GlobalBus listener, and
        // releases the unbounded callback queue even when transport cancellation is not propagated.
        Stream.interruptWhen(disconnect(request)),
        // kilocode_change end
        Stream.ensuring(Effect.logInfo("global event disconnected")),
      ),
      {
        contentType: "text/event-stream",
        headers: {
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          "X-Content-Type-Options": "nosniff",
        },
      },
    )
  })
}

export const globalHandlers = HttpApiBuilder.group(RootHttpApi, "global", (handlers) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const installation = yield* Installation.Service
    const bridge = yield* EffectBridge.make()

    const health = Effect.fn("GlobalHttpApi.health")(function* () {
      return { healthy: true as const, version: InstallationVersion }
    })

    // kilocode_change start - thin HTTP boundary over the Kilo deep-health probe (#16497).
    // The DB probe itself lives in the kilocode mirror module to keep this forked upstream file small.
    const deepHealth = Effect.fn("GlobalHttpApi.deepHealth")(function* () {
      const healthy = yield* DeepHealth.probe()
      if (healthy) return { healthy: true as const }
      yield* Effect.logWarning("deep health probe failed: database is not responding")
      return HttpServerResponse.jsonUnsafe({ healthy: false as const, error: "database unavailable" }, { status: 503 })
    })
    // kilocode_change end

    const event = Effect.fn("GlobalHttpApi.event")(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest // kilocode_change
      return yield* eventResponse(request) // kilocode_change
    })

    const configGet = Effect.fn("GlobalHttpApi.configGet")(function* () {
      return publicAccountConfig(yield* config.getGlobal()) // kilocode_change
    })

    const configUpdate = Effect.fn("GlobalHttpApi.configUpdate")(function* (ctx) {
      const result = yield* config.updateGlobal(ctx.payload)
      // kilocode_change start
      if (result.changed) {
        yield* bridge.run(
          disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true }).pipe(Effect.catchCause(() => Effect.void)),
        )
      }
      // kilocode_change end
      return publicAccountConfig(result.info) // kilocode_change
    })

    const dispose = Effect.fn("GlobalHttpApi.dispose")(function* () {
      yield* disposeAllInstancesAndEmitGlobalDisposed()
      return true
    })

    const upgrade = Effect.fn("GlobalHttpApi.upgrade")(function* (ctx: {
      // kilocode_change start - a bodyless request decodes to no payload
      payload?: void | typeof GlobalUpgradeInput.Type
      // kilocode_change end
    }) {
      const method = yield* installation.method()
      if (method === "unknown") {
        return HttpServerResponse.jsonUnsafe(
          { success: false as const, error: "Unknown installation method" },
          { status: 400 },
        )
      }
      const requested = ctx.payload ? ctx.payload.target : undefined // kilocode_change - a bodyless request has no payload
      const target = requested || (yield* installation.latest(method)) // kilocode_change - omitted target upgrades to the latest version
      const result = yield* installation.upgrade(method, target).pipe(
        Effect.as({ success: true as const, version: target }),
        Effect.catch((err) =>
          Effect.succeed({
            success: false as const,
            error: err instanceof Error ? err.message : String(err),
          }),
        ),
      )
      if (!result.success) return HttpServerResponse.jsonUnsafe(result, { status: 500 })
      GlobalBus.emit("event", {
        directory: "global",
        payload: {
          type: Installation.Event.Updated.type,
          properties: { version: target },
        },
      })
      return HttpServerResponse.jsonUnsafe(result)
    })

    return handlers
      .handle("health", health)
      .handle("deepHealth", deepHealth) // kilocode_change - DB-backed liveness probe (#16497)
      .handleRaw("event", event)
      .handle("configGet", configGet)
      .handle("configUpdate", configUpdate)
      .handle("dispose", dispose)
      .handle("upgrade", upgrade)
  }),
)
