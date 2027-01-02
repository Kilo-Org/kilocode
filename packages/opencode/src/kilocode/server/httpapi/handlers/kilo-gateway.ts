import {
  CloudSessionReadError,
  buildKiloHeaders,
  decodeCloudSessionDiff,
  decodeCloudSessionExport,
  decodeCloudSessionResult,
  fetchKiloImageModels,
  fetchKiloTranscriptionModels,
  normalizeCloudSessions,
} from "@kilocode/kilo-gateway"
import { Effect, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import {
  AudioTranscriptionsBody,
  CloudSessionData,
  CloudSessionImportError,
  CloudSessionInvalidResponse,
} from "../groups/kilo-gateway"
import { CloudSessionImportInProcess } from "../../import-cloud-session-in-process"
import { AccountError, GatewayReauthorizationRequired, type SessionReadRequest } from "@/kilocode/account/uts"
import { denyUnsupportedKiloOperation, managedAccountOperation } from "@/kilocode/account/http"
import { serveAccount, accountFailure } from "@/kilocode/account/serve"
import { isLocalAccountPeer } from "@/kilocode/account/local-peer"
import { openAccountBrowser } from "@/kilocode/account/browser"
import { legacyKiloPresent } from "@/kilocode/account/legacy-presence"
import { AccountUnavailable, ManagedAccountApiError } from "@/kilocode/account/wire"
import { AccountContextError } from "@/kilocode/permission/account-context-wire"
import { gatewayBase, KeyRejected, keyGateway } from "@/kilocode/provider/uts-gateway"
import {
  accountContextFailureReason,
  catalogFailureReason,
  failureReasonForError,
  trackClientFlowFailure,
} from "@/kilocode/client-flow-telemetry"
import { disconnect } from "@/kilocode/server/sse"
import z from "zod"

const orgId = z.guid()
const listQuery = z.object({
  cursor: z.string().min(1).max(256).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).optional(),
  // Remotes may be URLs, scp-style addresses or local paths; the receiver matches them as opaque text.
  gitUrl: z.string().min(1).max(2048).optional(),
})
const sessionID = z.string().min(1)

function readSessions(queries: readonly SessionReadRequest[]) {
  return managedAccountOperation((account, signal) => account.readSessions(queries, signal)).pipe(
    Effect.mapError((error) => (error.error === "inactive" ? new HttpApiError.Unauthorized({}) : error)),
  )
}

function transcriptionFailure(error: unknown) {
  if (error instanceof GatewayReauthorizationRequired) return new HttpApiError.Unauthorized({})
  if (!(error instanceof AccountError)) return new HttpApiError.BadRequest({})
  if (error.reason === "inactive" || error.reason === "reconnect_required" || error.reason === "revocation_pending")
    return new HttpApiError.Unauthorized({})
  if (error.reason === "not_available_in_this_mode")
    return new AccountUnavailable({ error: "not_available_in_this_mode" })
  if (error.reason === "organization_access_blocked")
    return new AccountContextError({ reason: "organization_access_blocked", message: error.message })
  return new HttpApiError.BadRequest({})
}

function organizationFailure(error: unknown) {
  if (error instanceof AccountContextError) {
    trackClientFlowFailure("org_switch", accountContextFailureReason(error.reason), 409)
    return error
  }
  const failure = accountFailure(error)
  trackClientFlowFailure("org_switch", failure.reason, failure.reason === "inactive" ? 401 : 409)
  if (failure.reason === "inactive") return new HttpApiError.Unauthorized({})
  return new ManagedAccountApiError({ error: failure.reason, retryAfterSeconds: failure.retryAfterSeconds })
}

/** Organization selection governs the local credential store: only a policy-scoped call from a local peer may run it. */
const localPolicyPeer = Effect.fn("KiloGatewayHttpApi.localPolicyPeer")(function* (scope: "policy" | undefined) {
  if (scope !== "policy") return yield* new AccountUnavailable({ error: "not_available_in_this_mode" })
  const req = yield* HttpServerRequest.HttpServerRequest
  if (!isLocalAccountPeer(req)) return yield* new HttpApiError.Forbidden({})
  return req
})

function decode<T>(run: () => T) {
  return Effect.try({
    try: run,
    catch: (error) => {
      const status = error instanceof CloudSessionReadError ? error.status : 422
      if (status === 401) return new HttpApiError.Unauthorized({})
      if (status === 403) return new HttpApiError.Forbidden({})
      if (status === 404) return new HttpApiError.NotFound({})
      if (status === 429) return new ManagedAccountApiError({ error: "rate_limited" })
      if (status >= 500) return new ManagedAccountApiError({ error: "unavailable" })
      return new CloudSessionInvalidResponse({ error: "invalid_cloud_session_response" })
    },
  })
}

export const kiloGatewayHandlers = HttpApiBuilder.group(InstanceHttpApi, "kilo", (handlers) =>
  Effect.gen(function* () {
    const profile = Effect.fn("KiloGatewayHttpApi.profile")(function* (ctx: {
      query: { refresh?: boolean; scope?: "policy" }
    }) {
      const result = yield* managedAccountOperation(async (account, signal) => {
        if (ctx.query.scope === "policy") return account.profile(ctx.query.refresh === true, signal)
        return {
          ...(await account.read(true, ctx.query.refresh === true)),
          context: undefined,
          organization: undefined,
        }
      }).pipe(
        Effect.mapError((error) => {
          trackClientFlowFailure(
            "profile_load",
            failureReasonForError(error.error),
            error.error === "not_available_in_this_mode" ? 403 : 409,
          )
          return error.error === "not_available_in_this_mode" ? new AccountUnavailable({ error: error.error }) : error
        }),
      )
      if (!("profile" in result)) {
        if (
          result.state.state === "signed_out" ||
          (result.state.state === "failed" && result.state.reason === "inactive")
        ) {
          trackClientFlowFailure("profile_load", result.state.state === "signed_out" ? "signed_out" : "inactive", 401)
          return yield* new HttpApiError.Unauthorized({})
        }
        if (result.state.state === "failed" && result.state.reason === "not_available_in_this_mode") {
          trackClientFlowFailure("profile_load", result.state.reason, 403)
          return yield* new AccountUnavailable({ error: result.state.reason })
        }
        const state = result.state
        if (state.state === "failed") trackClientFlowFailure("profile_load", state.reason, 409)
        if (state.state === "pending") trackClientFlowFailure("profile_load", "sign_in_in_progress", 409)
        return yield* new ManagedAccountApiError(
          state.state === "pending"
            ? { error: "pending" }
            : { error: state.reason, retryAfterSeconds: state.retryAfterSeconds },
        )
      }
      const data = {
        profile: {
          email: result.profile.email,
          ...(result.profile.name == null ? {} : { name: result.profile.name }),
        },
        balance: result.balance === undefined ? null : { balance: result.balance },
        ...(result.balanceScope === undefined ? {} : { balanceScope: result.balanceScope }),
        kiloPass: null,
        currentOrgId: null,
        accountVersion: result.state.version,
      }
      if (!result.context) return data
      const scope = result.context.state
      const options =
        scope.status !== "available"
          ? []
          : scope.lockedOrganizationId !== null
            ? scope.lockedOrganization.status === "available"
              ? [
                  {
                    id: scope.lockedOrganizationId,
                    name: scope.lockedOrganization.name,
                    role:
                      result.context.profile?.organizations?.find((org) => org.id === scope.lockedOrganizationId)
                        ?.role ?? "member",
                  },
                ]
              : []
            : (result.context.profile?.organizations?.filter((org) =>
                scope.organizations.some((item) => item.id === org.id),
              ) ?? [])
      return {
        ...data,
        profile: {
          ...data.profile,
          organizations: options,
          hasPersonalAccount:
            scope.status === "available" && scope.lockedOrganizationId === null && scope.hasPersonalAccount,
        },
        currentOrgId: result.organization ?? null,
        policyOrganization: true as const,
        clientContext: scope,
      }
    })

    const authStatus = Effect.fn("KiloGatewayHttpApi.authStatus")(function* (ctx: { query: { refresh?: boolean } }) {
      const result = yield* managedAccountOperation(async (account) => {
        const read = await account.read(false, ctx.query.refresh === true)
        return { state: read.state, organization: "profile" in read ? read.organization : undefined }
      }).pipe(
        Effect.orElseSucceed(() => ({
          state: { state: "failed", reason: "unavailable" } as const,
          organization: undefined,
        })),
      )
      const uts = result.state
      // Presence only: the host can prompt the user to sign in without using the legacy credential.
      const legacyAccount = legacyKiloPresent()
      if (uts.state === "signed_in")
        return {
          authenticated: true,
          type: "oauth" as const,
          ...(result.organization ? { organizationId: result.organization } : {}),
          uts,
          legacyAccount,
        }
      const noActive = uts.state === "signed_out" || (uts.state === "failed" && uts.reason === "inactive")
      return { authenticated: false, uts: noActive ? { ...uts, version: null } : uts, legacyAccount }
    })

    const managedCatalog = Effect.fn("KiloGatewayHttpApi.managedCatalog")(function* (kind: "image" | "transcription") {
      // KILO_API_KEY, when set, is the only credential for these gateway reads (D14).
      const key = keyGateway()
      if (key?.kind === "refused") return yield* Effect.fail(new HttpApiError.Unauthorized({}))
      if (key) {
        // The list helpers classify a 401/403 response themselves; hand them the response, not a thrown rejection.
        const managed = {
          baseURL: key.base,
          fetch: (url: string, init: RequestInit) =>
            key
              .fetch(String(url), init)
              .catch((error: unknown) =>
                error instanceof KeyRejected ? new Response(null, { status: 401 }) : Promise.reject(error),
              ),
        }
        const result = yield* Effect.promise(() =>
          kind === "image" ? fetchKiloImageModels({ managed }) : fetchKiloTranscriptionModels({ managed }),
        )
        if (!result.error) return result.models
        return yield* Effect.fail(
          result.error.kind === "unauthorized" ? new HttpApiError.Unauthorized({}) : new HttpApiError.BadRequest({}),
        )
      }
      const { state } = yield* Effect.promise(() => serveAccount.read())
      if (state.state !== "signed_in" || state.version === undefined) {
        trackClientFlowFailure("model_catalog", catalogFailureReason(state), 401)
        return yield* Effect.fail(new HttpApiError.Unauthorized({}))
      }
      const version = state.version
      const result = yield* Effect.promise(() => {
        const managed = {
          baseURL: gatewayBase(),
          fetch: (url: string, init: RequestInit) => serveAccount.gateway(version, String(url), init ?? {}),
        }
        return kind === "image" ? fetchKiloImageModels({ managed }) : fetchKiloTranscriptionModels({ managed })
      })
      if (result.error) {
        trackClientFlowFailure(
          "model_catalog",
          result.error.kind === "unauthorized" ? "unauthorized" : "catalog_unavailable",
          result.error.kind === "unauthorized" ? 401 : 400,
        )
        return yield* Effect.fail(
          result.error.kind === "unauthorized" ? new HttpApiError.Unauthorized({}) : new HttpApiError.BadRequest({}),
        )
      }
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

    const notifications = Effect.fn("KiloGatewayHttpApi.notifications")(function* () {
      return yield* denyUnsupportedKiloOperation
    })

    const audioTranscriptions = Effect.fn("KiloGatewayHttpApi.audioTranscriptions")(function* (ctx: {
      payload: typeof AudioTranscriptionsBody.Type
    }) {
      const key = keyGateway()
      if (key?.kind === "refused") return yield* new HttpApiError.Unauthorized({})
      if (key) {
        const request = yield* HttpServerRequest.HttpServerRequest
        const timeout = AbortSignal.timeout(300_000)
        const signal = request.source instanceof Request ? AbortSignal.any([request.source.signal, timeout]) : timeout
        const response = yield* Effect.tryPromise({
          try: () =>
            key.fetch(`${key.base}/audio/transcriptions`, {
              method: "POST",
              headers: { "Content-Type": "application/json", ...buildKiloHeaders() },
              signal,
              body: JSON.stringify(ctx.payload),
            }),
          catch: (error) =>
            error instanceof KeyRejected ? new HttpApiError.Unauthorized({}) : transcriptionFailure(error),
        })
        const text = yield* Effect.promise(() => response.text())
        return HttpServerResponse.raw(text, {
          status: response.status,
          contentType: response.headers.get("Content-Type") ?? "application/json",
        })
      }
      const { state } = yield* Effect.promise(() => serveAccount.read())
      if (state.state !== "signed_in" || state.version === undefined) {
        if (state.state === "failed" && state.reason === "not_available_in_this_mode")
          return yield* new AccountUnavailable({ error: "not_available_in_this_mode" })
        return yield* new HttpApiError.Unauthorized({})
      }
      const version = state.version
      const request = yield* HttpServerRequest.HttpServerRequest
      const timeout = AbortSignal.timeout(300_000)
      const signal = request.source instanceof Request ? AbortSignal.any([request.source.signal, timeout]) : timeout
      const response = yield* Effect.tryPromise({
        try: () =>
          serveAccount.gateway(version, `${gatewayBase()}/audio/transcriptions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...buildKiloHeaders(),
            },
            signal,
            body: JSON.stringify(ctx.payload),
          }),
        catch: transcriptionFailure,
      })
      const text = yield* Effect.promise(() => response.text())
      return HttpServerResponse.raw(text, {
        status: response.status,
        contentType: response.headers.get("Content-Type") ?? "application/json",
      })
    })

    const organization = Effect.fn("KiloGatewayHttpApi.organization")(function* (ctx: {
      query: { scope?: "policy" }
      payload: { organizationId: string | null }
    }) {
      const req = yield* localPolicyPeer(ctx.query.scope)
      const id = ctx.payload.organizationId
      const org = id === null ? null : orgId.safeParse(id).data?.toLowerCase()
      if (org === undefined) return yield* new HttpApiError.BadRequest({})
      return yield* Effect.tryPromise({
        try: (signal) => serveAccount.organization(org, openAccountBrowser, signal),
        catch: organizationFailure,
      }).pipe(
        Effect.raceFirst(disconnect(req).pipe(Effect.andThen(new ManagedAccountApiError({ error: "cancelled" })))),
      )
    })

    const organizationStart = Effect.fn("KiloGatewayHttpApi.organizationStart")(function* (ctx: {
      query: { scope?: "policy" }
      payload: { organizationId: string | null; flow?: "auto" | "browser" | "device" }
    }) {
      const req = yield* localPolicyPeer(ctx.query.scope)
      const id = ctx.payload.organizationId
      const org = id === null ? null : orgId.safeParse(id).data?.toLowerCase()
      if (org === undefined) return yield* new HttpApiError.BadRequest({})
      const flow = ctx.payload.flow ?? "auto"
      return yield* Effect.tryPromise({
        try: (signal) => serveAccount.startOrganization(org, flow, openAccountBrowser, signal),
        catch: organizationFailure,
      }).pipe(
        Effect.raceFirst(disconnect(req).pipe(Effect.andThen(new ManagedAccountApiError({ error: "cancelled" })))),
      )
    })

    const organizationComplete = Effect.fn("KiloGatewayHttpApi.organizationComplete")(function* (ctx: {
      query: { scope?: "policy" }
      payload: { attemptID: string }
    }) {
      const req = yield* localPolicyPeer(ctx.query.scope)
      const attemptID = ctx.payload.attemptID
      return yield* Effect.tryPromise({
        try: (signal) => serveAccount.completeOrganization(attemptID, signal),
        catch: organizationFailure,
      }).pipe(
        Effect.raceFirst(disconnect(req).pipe(Effect.andThen(new ManagedAccountApiError({ error: "cancelled" })))),
      )
    })

    const organizationCancel = Effect.fn("KiloGatewayHttpApi.organizationCancel")(function* (ctx: {
      query: { scope?: "policy"; attemptID?: string }
    }) {
      yield* localPolicyPeer(ctx.query.scope)
      return serveAccount.cancelOrganization(ctx.query.attemptID)
    })

    const cloudSessions = Effect.fn("KiloGatewayHttpApi.cloudSessions")(function* (ctx: {
      query: { cursor?: string; limit?: string; gitUrl?: string }
    }) {
      const input = listQuery.safeParse(ctx.query)
      if (!input.success) return yield* new HttpApiError.BadRequest({})
      const {
        results: [page],
      } = yield* readSessions([{ procedure: "cliSessionsV2.list", input: input.data }])
      return yield* decode(() => normalizeCloudSessions(decodeCloudSessionResult(page)))
    })

    const cloudSession = Effect.fn("KiloGatewayHttpApi.cloudSession")(function* (ctx: { params: { id: string } }) {
      const id = sessionID.safeParse(ctx.params.id)
      if (!id.success) return yield* new HttpApiError.BadRequest({})
      const {
        results: [messages],
      } = yield* readSessions([{ procedure: "cliSessionsV2.getSessionMessages", input: { session_id: id.data } }])
      return yield* decode(() => {
        const data = decodeCloudSessionExport(decodeCloudSessionResult(messages), id.data)
        const created = data.info.time?.created ?? 0
        // A snapshot may omit the title and timestamps the local session schema requires.
        return Schema.decodeUnknownSync(CloudSessionData)({
          ...data,
          info: {
            ...data.info,
            title: typeof data.info.title === "string" ? data.info.title : "",
            time: { ...data.info.time, created, updated: data.info.time?.updated ?? created },
          },
        })
      })
    })

    const cloudSessionImport = Effect.fn("KiloGatewayHttpApi.cloudSessionImport")(function* (ctx: {
      payload: { sessionId: string }
    }) {
      const id = sessionID.safeParse(ctx.payload.sessionId)
      if (!id.success) return yield* new HttpApiError.BadRequest({})
      const input = { session_id: id.data }
      const {
        results: [messages, diff],
        organization,
        owner,
        check,
      } = yield* readSessions([
        { procedure: "cliSessionsV2.getSessionMessages", input },
        { procedure: "cliSessionsV2.getSessionDiff", input },
      ])
      const data = yield* decode(() => ({
        ...decodeCloudSessionExport(decodeCloudSessionResult(messages), id.data),
        sessionDiff: decodeCloudSessionDiff(decodeCloudSessionResult(diff)),
      }))
      return yield* CloudSessionImportInProcess.importSession(data, organization, check, owner).pipe(
        Effect.mapError((error) => {
          if (error instanceof CloudSessionImportInProcess.Unauthorized) return new HttpApiError.Unauthorized({})
          if (error instanceof CloudSessionImportInProcess.AccountChanged)
            return new ManagedAccountApiError({ error: "account_mismatch" })
          if (error instanceof CloudSessionImportInProcess.BadRequest)
            return new CloudSessionInvalidResponse({ error: "invalid_cloud_session_response" })
          return new CloudSessionImportError({ error: "cloud_session_import_failed" })
        }),
      )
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
      .handle("organizationStart", organizationStart)
      .handle("organizationComplete", organizationComplete)
      .handle("organizationCancel", organizationCancel)
      .handle("cloudSessions", cloudSessions)
      .handle("cloudSession", cloudSession)
      .handle("cloudSessionImport", cloudSessionImport)
  }),
)
