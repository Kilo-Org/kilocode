import { fetchKiloImageModels, fetchKiloTranscriptionModels } from "@kilocode/kilo-gateway"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { AudioTranscriptionsBody } from "../groups/kilo-gateway"
import { denyUnsupportedKiloOperation, managedAccountOperation } from "@/kilocode/account/http"
import { serveAccount } from "@/kilocode/account/serve"
import { AccountUnavailable, ManagedAccountApiError } from "@/kilocode/account/wire"
import { gatewayBase } from "@/kilocode/provider/uts-gateway"

export const kiloGatewayHandlers = HttpApiBuilder.group(InstanceHttpApi, "kilo", (handlers) =>
  Effect.gen(function* () {
    const profile = Effect.fn("KiloGatewayHttpApi.profile")(function* () {
      const result = yield* managedAccountOperation((account) => account.read(true)).pipe(
        Effect.mapError((error) =>
          error.error === "not_available_in_this_mode" ? new AccountUnavailable({ error: error.error }) : error,
        ),
      )
      if (!("profile" in result)) {
        if (
          result.state.state === "signed_out" ||
          (result.state.state === "failed" && result.state.reason === "inactive")
        )
          return yield* new HttpApiError.Unauthorized({})
        if (result.state.state === "failed" && result.state.reason === "not_available_in_this_mode")
          return yield* new AccountUnavailable({ error: result.state.reason })
        const state = result.state
        return yield* new ManagedAccountApiError(
          state.state === "pending"
            ? { error: "pending" }
            : { error: state.reason, retryAfterSeconds: state.retryAfterSeconds },
        )
      }
      return {
        profile: {
          email: result.profile.email,
          ...(result.profile.name == null ? {} : { name: result.profile.name }),
        },
        balance: result.balance === undefined ? null : { balance: result.balance },
        kiloPass: null,
        currentOrgId: null,
        accountVersion: result.state.version,
      }
    })

    const authStatus = Effect.fn("KiloGatewayHttpApi.authStatus")(function* () {
      const { state: uts } = yield* managedAccountOperation((account) => account.read()).pipe(
        Effect.orElseSucceed(() => ({ state: { state: "failed", reason: "unavailable" } as const })),
      )
      if (uts.state === "signed_in") return { authenticated: true, type: "oauth" as const, uts }
      const noActive = uts.state === "signed_out" || (uts.state === "failed" && uts.reason === "inactive")
      return { authenticated: false, uts: noActive ? { ...uts, version: null } : uts }
    })

    const managedCatalog = Effect.fn("KiloGatewayHttpApi.managedCatalog")(function* (
      kind: "image" | "transcription",
    ) {
      const { state } = yield* Effect.promise(() => serveAccount.read())
      if (state.state !== "signed_in" || state.version === undefined)
        return yield* Effect.fail(new HttpApiError.Unauthorized({}))
      const version = state.version
      const result = yield* Effect.promise(() => {
        const managed = {
          baseURL: gatewayBase(),
          fetch: (url: string, init: RequestInit) => serveAccount.gateway(version, String(url), init ?? {}),
        }
        return kind === "image" ? fetchKiloImageModels({ managed }) : fetchKiloTranscriptionModels({ managed })
      })
      if (result.error)
        return yield* Effect.fail(
          result.error.kind === "unauthorized" ? new HttpApiError.Unauthorized({}) : new HttpApiError.BadRequest({}),
        )
      return result.models
    })

    const imageModels = Effect.fn("KiloGatewayHttpApi.imageModels")(function* () {
      return yield* managedCatalog("image")
    })

    const transcriptionModels = Effect.fn("KiloGatewayHttpApi.transcriptionModels")(function* () {
      return yield* managedCatalog("transcription")
    })

    // UTS has no receiver for these legacy Gateway surfaces, so they keep the typed refusal instead of legacy data.
    const modes = Effect.fn("KiloGatewayHttpApi.modes")(function* () {
      return yield* denyUnsupportedKiloOperation
    })

    const audioTranscriptions = Effect.fn("KiloGatewayHttpApi.audioTranscriptions")(function* (_ctx: {
      payload: typeof AudioTranscriptionsBody.Type
    }) {
      return yield* denyUnsupportedKiloOperation
    })

    const notifications = Effect.fn("KiloGatewayHttpApi.notifications")(function* () {
      return yield* denyUnsupportedKiloOperation
    })

    const organization = Effect.fn("KiloGatewayHttpApi.organization")(function* (_ctx: {
      payload: { organizationId: string | null }
    }) {
      return yield* denyUnsupportedKiloOperation
    })

    const cloudSessions = Effect.fn("KiloGatewayHttpApi.cloudSessions")(function* (_ctx: {
      query: { cursor?: string; limit?: string; gitUrl?: string }
    }) {
      return yield* denyUnsupportedKiloOperation
    })

    const cloudSession = Effect.fn("KiloGatewayHttpApi.cloudSession")(function* (_ctx: {
      params: { id: string }
    }) {
      return yield* denyUnsupportedKiloOperation
    })

    const cloudSessionImport = Effect.fn("KiloGatewayHttpApi.cloudSessionImport")(function* (_ctx: {
      payload: { sessionId: string }
    }) {
      return yield* denyUnsupportedKiloOperation
    })

    return handlers
      .handle("profile", profile)
      .handle("authStatus", authStatus)
      .handle("modes", modes)
      .handle("audioTranscriptions", audioTranscriptions)
      .handle("imageModels", imageModels)
      .handle("transcriptionModels", transcriptionModels)
      .handle("notifications", notifications)
      .handle("organization", organization)
      .handle("cloudSessions", cloudSessions)
      .handle("cloudSession", cloudSession)
      .handle("cloudSessionImport", cloudSessionImport)
  }),
)
