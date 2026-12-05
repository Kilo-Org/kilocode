import {
  GatewayError,
  fetchCloudSession,
  fetchKiloImageModels,
  fetchKiloTranscriptionModels,
  getCloudSessions,
  getOrganizationId,
  getToken,
} from "@kilocode/kilo-gateway"
import {
  HEADER_FEATURE,
  KILO_API_BASE,
  resolveKiloGatewayUrl,
  clearModesCache,
  fetchBalance,
  fetchKilocodeNotifications,
  fetchKiloPassState,
  fetchOrganizationModes,
} from "@kilocode/kilo-gateway"
import { buildKiloHeaders } from "@kilocode/kilo-gateway"
import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import * as Log from "@opencode-ai/core/util/log"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Database } from "@opencode-ai/core/database/database"
import { KilocodeConfig } from "@/kilocode/config/config"
import { ClaudeMigration } from "@/kilocode/config/claude-migration"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { token as catalogToken } from "@/kilocode/provider/catalog"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import { context } from "@/kilocode/permission/managed-context"
import { AccountContextError } from "@/kilocode/permission/account-context-wire"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Storage } from "@/storage/storage"
import { Instance } from "@/kilocode/instance"
import { InstanceStore } from "@/project/instance-store"
import { ModelCache } from "@/provider/model-cache"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { AudioTranscriptionsBody, CloudSessionImportError } from "../groups/kilo-gateway"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { denyUnsupportedKiloOperation, managedAccountOperation } from "@/kilocode/account/http"
import { isLocalAccountPeer } from "@/kilocode/account/local-peer"
import { openAccountBrowser } from "@/kilocode/account/browser"
import { legacyKiloPresent } from "@/kilocode/account/legacy"
import { AccountUnavailable, ManagedAccountApiError } from "@/kilocode/account/wire"
import { disconnect } from "@/kilocode/server/sse"
import z from "zod"

const log = Log.create({ service: "kilo-gateway" })
const orgId = z.guid()

function jsonError(error: string, status: number) {
  return HttpServerResponse.jsonUnsafe({ error }, { status })
}

function logError(route: string, err: unknown) {
  log.error("unhandled error", { route, err })
}

export const kiloGatewayHandlers = HttpApiBuilder.group(InstanceHttpApi, "kilo", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const config = yield* Config.Service
    const store = yield* InstanceStore.Service
    const cache = yield* ModelCache.Service
    const events = yield* EventV2Bridge.Service
    const database = yield* Database.Service
    const storage = yield* Storage.Service
    const checkInference = ManagedInference.check(auth, config)

    const profile = Effect.fn("KiloGatewayHttpApi.profile")(function* (ctx: { query: { refresh?: boolean; scope?: "policy" } }) {
      if (usesManagedKiloAccount()) {
        const result = yield* managedAccountOperation(async (account, signal) => {
          if (ctx.query.scope === "policy") return account.profile(ctx.query.refresh === true, signal)
          return { ...(await account.read(true)), context: undefined, organization: undefined }
        }).pipe(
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
        const data = {
          profile: {
            email: result.profile.email,
            ...(result.profile.name == null ? {} : { name: result.profile.name }),
          },
          balance: result.balance === undefined ? null : { balance: result.balance },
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
      }
      const result = yield* context(auth, config, { refresh: ctx.query.refresh })
      if (!result.profile && !result.denial) return yield* new HttpApiError.Unauthorized({})

      const bearer = result.bearer
      // The ancillary APIs still use the gateway's startup origin. Don't send
      // the effective credential there unless it matches the context origin.
      const [balance, kiloPass] =
        !result.denial && bearer && result.origin === KILO_API_BASE
          ? yield* Effect.promise(() =>
              Promise.all([
                fetchBalance(bearer, result.organization, log),
                result.organization ? null : fetchKiloPassState(bearer),
              ]),
            )
          : [null, null]
      return {
        profile: result.profile ?? { email: "" },
        balance,
        kiloPass,
        currentOrgId: result.organization ?? null,
        ...(result.state && { clientContext: result.state }),
        ...(result.denial && { workDenied: result.denial }),
      }
    })

    const authStatus = Effect.fn("KiloGatewayHttpApi.authStatus")(function* (ctx: { query: { refresh?: boolean } }) {
      if (usesManagedKiloAccount()) {
        const { state: uts } = yield* managedAccountOperation((account) => account.read()).pipe(
          Effect.orElseSucceed(() => ({ state: { state: "failed", reason: "unavailable" } as const })),
        )
        // Presence only: never decode or read the legacy entry; the host uses it to gate the reconnect CTA.
        const legacyAccount = legacyKiloPresent()
        if (uts.state === "signed_in") return { authenticated: true, type: "oauth" as const, uts, legacyAccount }
        const noActive = uts.state === "signed_out" || (uts.state === "failed" && uts.reason === "inactive")
        return { authenticated: false, uts: noActive ? { ...uts, version: null } : uts, legacyAccount }
      }
      const result = yield* context(auth, config, { refresh: ctx.query.refresh })
      const info = yield* auth.get("kilo").pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      const cfg = yield* config.get()
      const bearer: unknown = catalogToken(cfg.provider?.kilo?.options, info)
      const type =
        typeof bearer === "string" && bearer.trim() && bearer !== "anonymous"
          ? info?.type === "oauth" && info.access === bearer && !process.env.KILO_API_KEY
            ? ("oauth" as const)
            : ("api" as const)
          : undefined
      return {
        authenticated: !!type,
        ...(type && { type }),
        ...(result.organization && { organizationId: result.organization }),
        ...(result.state && { clientContext: result.state }),
        ...(result.denial && { workDenied: result.denial }),
      }
    })

    const proxyAuth = Effect.fn("KiloGatewayHttpApi.proxyAuth")(function* () {
      yield* denyUnsupportedKiloOperation
      const info = yield* auth.get("kilo").pipe(Effect.mapError(() => new HttpApiError.Unauthorized({})))
      return {
        auth: info,
        token: getToken(info),
        organizationId: getOrganizationId(info),
      }
    })

    const modes = Effect.fn("KiloGatewayHttpApi.modes")(function* () {
      yield* denyUnsupportedKiloOperation
      const info = yield* auth.get("kilo").pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!info || info.type !== "oauth" || !info.access || !info.accountId) return { modes: [] }

      const org = info.accountId
      return yield* Effect.promise(() => fetchOrganizationModes(info.access, org)).pipe(
        Effect.map((modes) => ({ modes })),
        Effect.catch(() => Effect.succeed({ modes: [] })),
      )
    })

    const inference = Effect.fn("KiloGatewayHttpApi.inference")(function* () {
      yield* denyUnsupportedKiloOperation
      const result = yield* context(auth, config)
      if (result.denial) return yield* new AccountContextError(result.denial)
      if (!result.bearer) return yield* new HttpApiError.Unauthorized({})
      return { token: result.bearer, organizationId: result.organization }
    })

    const audioTranscriptions = Effect.fn("KiloGatewayHttpApi.audioTranscriptions")(function* (ctx: {
      payload: typeof AudioTranscriptionsBody.Type
    }) {
      const info = yield* inference()

      const request = yield* HttpServerRequest.HttpServerRequest
      const url = resolveKiloGatewayUrl("audio/transcriptions")
      const grant = yield* checkInference({
        credential: ManagedInference.kilo(info.token, info.organizationId, URL.parse(url)),
      }).pipe(Effect.result)
      if (grant._tag === "Failure") {
        if (grant.failure.denial) return yield* new AccountContextError(grant.failure.denial)
        return jsonError(grant.failure.message, 403)
      }
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${info.token}`,
              ...buildKiloHeaders(undefined, { kilocodeOrganizationId: info.organizationId }),
              [HEADER_FEATURE]: "vscode-extension",
            },
            signal: request.source instanceof Request ? request.source.signal : undefined,
            body: JSON.stringify(ctx.payload),
          }),
        catch: () => new HttpApiError.BadRequest({}),
      })
      const text = yield* Effect.promise(() => response.text())
      return HttpServerResponse.raw(text, {
        status: response.status,
        contentType: response.headers.get("Content-Type") ?? "application/json",
      })
    })

    const notifications = Effect.fn("KiloGatewayHttpApi.notifications")(function* () {
      yield* denyUnsupportedKiloOperation
      // Locally-detected notice about leftover opencode config; appended so it reuses each client's dismissal path.
      const notice = KilocodeConfig.opencodeConfigNotification({
        directory: Instance.directory,
        worktree: Instance.worktree,
        scanProject: !Flag.KILO_DISABLE_PROJECT_CONFIG,
      })
      const claude = yield* Effect.promise(() => ClaudeMigration.notification())
      const append = <T>(list: T[]) => [...list, ...(notice ? [notice] : []), ...(claude ? [claude] : [])]

      const info = yield* auth.get("kilo").pipe(Effect.catch(() => Effect.succeed(undefined)))
      const token = getToken(info)
      if (!token) return append([])

      const cloud = yield* Effect.promise(() =>
        fetchKilocodeNotifications({
          kilocodeToken: token,
          kilocodeOrganizationId: getOrganizationId(info),
        }),
      )
      return append(cloud)
    })

    const organization = Effect.fn("KiloGatewayHttpApi.organization")(function* (ctx) {
      if (usesManagedKiloAccount()) {
        if (ctx.query.scope !== "policy") return yield* new AccountUnavailable({ error: "not_available_in_this_mode" })
        const req = yield* HttpServerRequest.HttpServerRequest
        if (!isLocalAccountPeer(req)) return yield* new HttpApiError.Forbidden({})
        const id = ctx.payload.organizationId
        const org = id === null ? null : orgId.safeParse(id).data?.toLowerCase()
        if (org === undefined) return yield* new HttpApiError.BadRequest({})
        const { serveAccount, accountFailure } = yield* Effect.promise(() => import("@/kilocode/account/serve"))
        return yield* Effect.tryPromise({
          try: (signal) => serveAccount.organization(org, openAccountBrowser, signal),
          catch: (error) => {
            if (error instanceof AccountContextError) return error
            const failure = accountFailure(error)
            if (failure.reason === "inactive") return new HttpApiError.Unauthorized({})
            return new ManagedAccountApiError({ error: failure.reason, retryAfterSeconds: failure.retryAfterSeconds })
          },
        }).pipe(
          Effect.raceFirst(disconnect(req).pipe(Effect.andThen(new ManagedAccountApiError({ error: "cancelled" })))),
        )
      }
      const info = yield* auth.get("kilo").pipe(Effect.mapError(() => new HttpApiError.Unauthorized({})))
      if (!info || info.type !== "oauth") return yield* Effect.fail(new HttpApiError.Unauthorized({}))

      const result = yield* context(auth, config, { refresh: true, organization: ctx.payload.organizationId })
      if (result.denial) return yield* new AccountContextError(result.denial)

      const current = yield* auth.get("kilo").pipe(Effect.mapError(() => new HttpApiError.Unauthorized({})))
      if (
        current?.type !== "oauth" ||
        current.access !== info.access ||
        current.refresh !== info.refresh ||
        current.expires !== info.expires ||
        current.accountId !== info.accountId ||
        result.bearer !== current.access
      ) {
        return yield* new AccountContextError({
          reason: "context_changed",
          message: "The Kilo account changed. Refresh your account and try again.",
        })
      }
      if (current.accountId === result.organization) return true
      if (process.env.KILO_AUTH_CONTENT) {
        return yield* new AccountContextError({
          reason: "credential_scope_mismatch",
          message: "This Kilo organization selection is supplied by the environment and cannot be changed here.",
        })
      }

      yield* auth
        .set("kilo", {
          ...current,
          accountId: result.organization,
        })
        .pipe(Effect.mapError(() => new HttpApiError.Unauthorized({})))

      yield* cache.clear("kilo")
      clearModesCache()
      yield* store.disposeAll().pipe(Effect.mapError(() => new HttpApiError.Unauthorized({})))
      return true
    })

    const cloudSessions = Effect.fn("KiloGatewayHttpApi.cloudSessions")(function* (ctx) {
      yield* denyUnsupportedKiloOperation
      const info = yield* auth.get("kilo").pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      const token = getToken(info)
      if (!token) return yield* Effect.fail(new HttpApiError.Unauthorized({}))

      const query = {
        ...ctx.query,
        limit: ctx.query.limit === undefined ? undefined : Number(ctx.query.limit),
      }

      return yield* Effect.tryPromise({
        try: () => getCloudSessions(token, query),
        catch: (err) => err,
      }).pipe(
        Effect.match({
          onFailure: (err) => {
            if (err instanceof GatewayError) return jsonError(err.message, err.status)
            logError("cloud-sessions", err)
            return jsonError("Internal error", 500)
          },
          onSuccess: (result) => result,
        }),
      )
    })

    const cloudSession = Effect.fn("KiloGatewayHttpApi.cloudSession")(function* (ctx) {
      yield* denyUnsupportedKiloOperation
      const info = yield* auth.get("kilo").pipe(Effect.mapError(() => new HttpApiError.Unauthorized({})))
      const token = getToken(info)
      if (!token) return yield* Effect.fail(new HttpApiError.Unauthorized({}))

      const result = yield* Effect.tryPromise({
        try: () => fetchCloudSession(token, ctx.params.id),
        catch: (err) => err,
      }).pipe(
        Effect.catch((err) =>
          Effect.sync(() => {
            logError("cloud/session/get", err)
            return undefined
          }),
        ),
      )
      if (!result) return jsonError("Internal error", 500)
      if (!result.ok) return jsonError(result.error, result.status)
      return result.data
    })

    const cloudSessionImport = Effect.fn("KiloGatewayHttpApi.cloudSessionImport")(function* (ctx) {
      yield* denyUnsupportedKiloOperation
      // Load the helper lazily: a static top-level import pulls the HTTP
      // handler graph into the remote-sender module graph and breaks the
      // create_session test's module init. Run the helper's Effect on the
      // request Effect (yield*) so the request-scoped InstanceRef/WorkspaceRef
      // reach the persistence path instead of the AppRuntime default context.
      const { CloudSessionImportInProcess } = yield* Effect.promise(
        () => import("@/kilocode/server/import-cloud-session-in-process"),
      )
      const outcome = yield* CloudSessionImportInProcess.importSession(ctx.payload.sessionId).pipe(
        Effect.provideService(Auth.Service, auth),
        Effect.provideService(EventV2Bridge.Service, events),
        Effect.provideService(Database.Service, database),
        Effect.provideService(Storage.Service, storage),
        Effect.match({
          onFailure: (err) => {
            if (err instanceof CloudSessionImportInProcess.Unauthorized) return { tag: "unauthorized" as const }
            if (err instanceof CloudSessionImportInProcess.Upstream) {
              return { tag: "upstream" as const, error: err.error, status: err.status }
            }
            if (err instanceof CloudSessionImportInProcess.BadRequest) return { tag: "badrequest" as const }
            return { tag: "internal" as const }
          },
          onSuccess: (session) => ({ tag: "ok" as const, session }),
        }),
      )
      switch (outcome.tag) {
        case "unauthorized":
          return yield* Effect.fail(new HttpApiError.Unauthorized({}))
        case "upstream":
          return jsonError(outcome.error, outcome.status)
        case "badrequest":
          return yield* Effect.fail(new HttpApiError.BadRequest({}))
        case "internal":
          return yield* Effect.fail(new CloudSessionImportError({ error: "Internal error" }))
        case "ok":
          return outcome.session
      }
    })

    const imageModels = Effect.fn("KiloGatewayHttpApi.imageModels")(function* () {
      const info = yield* proxyAuth()
      if (!info.auth) return yield* Effect.fail(new HttpApiError.Unauthorized({}))
      if (!info.token) return yield* Effect.fail(new HttpApiError.Unauthorized({}))

      const result = yield* Effect.tryPromise({
        try: () =>
          fetchKiloImageModels({
            kilocodeToken: info.token,
            kilocodeOrganizationId: info.organizationId,
          }),
        catch: () => new HttpApiError.BadRequest({}),
      })

      if (result.error) {
        const err =
          result.error.kind === "unauthorized" ? new HttpApiError.Unauthorized({}) : new HttpApiError.BadRequest({})
        return yield* Effect.fail(err)
      }

      return result.models
    })

    const transcriptionModels = Effect.fn("KiloGatewayHttpApi.transcriptionModels")(function* () {
      const info = yield* proxyAuth()
      if (!info.auth) return yield* Effect.fail(new HttpApiError.Unauthorized({}))
      if (!info.token) return yield* Effect.fail(new HttpApiError.Unauthorized({}))

      const result = yield* Effect.tryPromise({
        try: () =>
          fetchKiloTranscriptionModels({
            kilocodeToken: info.token,
            kilocodeOrganizationId: info.organizationId,
          }),
        catch: () => new HttpApiError.BadRequest({}),
      })

      if (result.error) {
        const err =
          result.error.kind === "unauthorized" ? new HttpApiError.Unauthorized({}) : new HttpApiError.BadRequest({})
        return yield* Effect.fail(err)
      }

      return result.models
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
