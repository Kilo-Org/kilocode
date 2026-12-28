import { EventV2Bridge } from "@/event-v2-bridge"
import { AppRuntime } from "@/effect/app-runtime"
import * as Attachments from "@/kilocode/server/hosted-attachments"
import { SessionHost } from "@/kilocode/session-hosting"
import { Continuation } from "@/kilocode/session-hosting/continuation"
import { markPersonal } from "@/kilocode/session-hosting/tenant-binding"
import {
  HostedFailure,
  StartInput,
  WorkspaceEnvironmentFailures,
  WorkspacePullRequestResult,
  WorkspaceRepositoryFailures,
  deletionDispatched,
  pullRequestFailure,
  workspaceEnvironmentFailure,
  workspaceEnvironmentSelection,
  workspaceRepositoryFailure,
  workspaceRepositorySelection,
  type ContinueWorkspaceInput,
  type CreateWorkspaceInput,
  type HostedWorkspaceID,
  type OrganizationID,
  type Provider,
  type ProviderID,
  type RemoteSessionID,
  type WorkspaceID,
  type WorkspaceChangeScope,
  type WorkspaceEnvironmentListInput,
  type WorkspaceListInput,
  type WorkspaceProfileDefaultInput,
  type WorkspaceRepositoryCatalogInput,
  type WorkspaceRepositoryListInput,
  WorkspaceChangeFileResult,
  WorkspaceChanges,
  WorkspaceChangesRefresh,
  WorkspacePullRequestDiff,
  WorkspacePullRequestDiffFileResult,
  type WorkspaceSessionStartBody,
} from "@/kilocode/session-hosting/types"
import { SessionHostEvent } from "@opencode-ai/schema/kilocode/session-host-event"
import {
  ConflictError,
  ForbiddenError,
  InvalidRequestError,
  ServiceUnavailableError,
  UnauthorizedError,
  UpstreamError,
  notFound,
} from "@/server/routes/instance/httpapi/errors"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { Effect, Schema } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import {
  SessionHostContinuationError,
  SessionHostCreateConflictError,
  SessionHostGoneError,
  SessionHostInsufficientBalanceError,
  SessionHostPaymentRequiredError,
} from "../groups/session-host"

const SERVICE = "kilo-cloud"
const log = Log.create({ service: "session-host" })
const hostedDown = {
  state: "unavailable",
  reason: "unreachable",
  message: "Hosted session availability could not be read",
} as const

function mapFailure(error: HostedFailure) {
  switch (error.code) {
    case "signed_out":
      return new UnauthorizedError({ message: error.message })
    case "unauthorized":
      return error.status === 403
        ? new ForbiddenError({ message: error.message })
        : new UnauthorizedError({ message: error.message })
    case "payment_required":
      return new SessionHostPaymentRequiredError({ code: error.code, message: error.message })
    case "not_found":
      return notFound(error.message)
    case "invalid_request":
      return new InvalidRequestError({ message: error.message })
    case "organization_sign_in_required":
      return new InvalidRequestError({ message: error.message, kind: error.code })
    case "organization_mismatch":
      return new InvalidRequestError({ message: error.message, kind: error.code })
    case "rejected":
      return new ConflictError({ message: error.message })
    case "invalid_response":
      return new UpstreamError({ message: error.message, service: SERVICE })
    case "auth_unavailable":
      return new ServiceUnavailableError({ message: error.message, service: SERVICE })
    default:
      return new ServiceUnavailableError({ message: error.message, service: SERVICE })
  }
}

function selectionFailure(error: HostedFailure) {
  const reason = error.reason
  if (reason) {
    const status =
      error.status ??
      (reason in WorkspaceRepositoryFailures
        ? WorkspaceRepositoryFailures[reason as keyof typeof WorkspaceRepositoryFailures]
        : WorkspaceEnvironmentFailures[reason as keyof typeof WorkspaceEnvironmentFailures])
    switch (status) {
      case 400:
        return new InvalidRequestError({ message: reason, kind: reason })
      case 403:
        return new ForbiddenError({ message: reason })
      case 404:
        return notFound(reason)
      case 409:
        return new ConflictError({ message: reason })
      case 503:
        return new ServiceUnavailableError({ message: reason, service: SERVICE })
    }
  }
  return mapFailure(error)
}

function selectedCreateFailure(error: HostedFailure) {
  const code = error.reason ?? error.code
  switch (code) {
    case "creation_in_progress":
    case "operation_key_reuse_mismatch":
    case "session_create_intent_conflict":
      return new SessionHostCreateConflictError({ code, message: code, retryable: error.retryable })
    default:
      return selectionFailure(error)
  }
}

export const sessionHostHandlers = HttpApiBuilder.group(InstanceHttpApi, "session-host", (handlers) =>
  Effect.gen(function* () {
    const host = yield* SessionHost.Service
    const events = yield* EventV2Bridge.Service

    const announce = (entry: Attachments.Entry, state: "available" | "unavailable", reason?: string) =>
      events
        .publish(SessionHostEvent.Availability, {
          providerID: entry.session.providerID,
          sessionID: entry.session.sessionID,
          state,
          ...(reason ? { reason } : {}),
        })
        .pipe(
          Effect.catchCause((cause) => Effect.sync(() => log.error("availability event publish failed", { cause }))),
        )

    const require = (id: ProviderID) => host.registry.require(id).pipe(Effect.mapError(mapFailure))

    const defaultProvider: Effect.Effect<Provider, HostedFailure> = Effect.gen(function* () {
      const provider = host.registry.providers.find((item) => item.default === true)
      if (!provider) {
        return yield* Effect.fail(
          new HostedFailure({
            code: "unknown_provider",
            message: "No default session host provider is registered",
            retryable: false,
          }),
        )
      }
      return provider
    })


    const identity = (params: { providerID: ProviderID; sessionID: RemoteSessionID }) => ({
      providerID: params.providerID,
      sessionID: params.sessionID,
    })

    const workspaceID = (params: { providerID: ProviderID; workspaceID: WorkspaceID }): HostedWorkspaceID => ({
      providerID: params.providerID,
      workspaceID: params.workspaceID,
    })

    const invalidate = <A>(id: HostedWorkspaceID, effect: Effect.Effect<A, HostedFailure>) =>
      effect.pipe(
        Effect.catch((error) => {
          if (error.code === "not_found") Attachments.store.disposeWorkspace(id)
          return Effect.fail(error)
        }),
      )

    const providers = Effect.fn("SessionHostHttpApi.providers")(function* () {
      const items = yield* Effect.forEach(host.registry.providers, (provider) =>
        Effect.gen(function* () {
          return {
            id: provider.id,
            default: provider.default === true,
            // Availability probes credentials and remote state. It must never turn
            // discovery into a server error, so an unexpected effect failure is a
            // reported unavailable state instead.
            availability: yield* provider.availability.pipe(
              Effect.catchCause((cause) =>
                Effect.sync(() => {
                  log.error("provider availability failed", { providerID: provider.id, cause })
                  return hostedDown
                }),
              ),
            ),
            transport: yield* provider.transport,
          }
        }),
      )
      return { providers: items }
    })

    const list = Effect.fn("SessionHostHttpApi.list")(function* (ctx: { query: { limit?: number } }) {
      // A signed-out host lists nothing rather than failing: this route stays a local discovery surface. The
      // list request itself decides the auth outcome, so a list mints one credential.
      const provider = host.registry.providers.find((item) => item.default === true)
      if (!provider) return { items: [] }
      return yield* provider
        .list(ctx.query.limit === undefined ? {} : { limit: ctx.query.limit })
        .pipe(
          Effect.catch((error) =>
            error.code === "signed_out" ? Effect.succeed({ items: [] }) : Effect.fail(mapFailure(error)),
          ),
        )
    })

    const start = Effect.fn("SessionHostHttpApi.start")(function* (ctx: { payload: typeof StartInput.Type }) {
      const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
      return yield* provider.start(ctx.payload).pipe(Effect.mapError(mapFailure))
    })

    const get = Effect.fn("SessionHostHttpApi.get")(function* (ctx: {
      params: { providerID: ProviderID; sessionID: RemoteSessionID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      return yield* provider.get({ id: identity(ctx.params) }).pipe(Effect.mapError(mapFailure))
    })

    const transcript = Effect.fn("SessionHostHttpApi.transcript")(function* (ctx: {
      params: { providerID: ProviderID; sessionID: RemoteSessionID }
      query: { limit?: number; before?: string }
    }) {
      const provider = yield* require(ctx.params.providerID)
      return yield* provider
        .transcript({
          id: identity(ctx.params),
          ...(ctx.query.limit === undefined ? {} : { limit: ctx.query.limit }),
          ...(ctx.query.before === undefined ? {} : { before: ctx.query.before }),
        })
        .pipe(Effect.mapError(mapFailure))
    })

    const attach = Effect.fn("SessionHostHttpApi.attach")(function* (ctx: {
      params: { providerID: ProviderID; sessionID: RemoteSessionID }
      query: { organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      const organizationID = ctx.query.organizationID
      const input = {
        id: identity(ctx.params),
        ...(organizationID ? { organizationID } : {}),
      }
      const descriptor = yield* provider.attach(input).pipe(Effect.mapError(mapFailure))
      const scoped = descriptor.organizationID ?? organizationID ?? null
      const membership = scoped === null ? markPersonal({ ...input }) : { ...input, organizationID: scoped }
      const workspace = provider.membership
        ? yield* provider.membership(membership).pipe(Effect.mapError(mapFailure))
        : undefined
      const entry = Attachments.store.mint({
        provider,
        session: descriptor.session,
        ...(workspace ? { workspace } : {}),
        organizationID: scoped,
        expiresAt: descriptor.expiresAt,
      })
      yield* announce(entry, "available")
      return { attachmentID: entry.id, session: entry.session, expiresAt: entry.expiresAt }
    })

    const detach = Effect.fn("SessionHostHttpApi.detach")(function* (ctx: { params: { attachmentID: string } }) {
      const found = Attachments.store.lookup(ctx.params.attachmentID)
      if (found.kind === "unknown") return yield* Effect.fail(notFound("Session attachment was not found"))
      if (found.kind === "expired") {
        return yield* Effect.fail(
          new SessionHostGoneError({ code: "expired", message: "Session attachment has expired" }),
        )
      }
      if (found.kind === "disposed") {
        return yield* Effect.fail(
          new SessionHostGoneError({ code: "disposed", message: "Session attachment was disposed" }),
        )
      }
      Attachments.store.dispose(ctx.params.attachmentID)
      if (Attachments.store.count(found.entry.session) === 0) {
        yield* announce(found.entry, "unavailable", "detached")
      }
      return { detached: true }
    })

    const listWorkspaces = Effect.fn("SessionHostHttpApi.listWorkspaces")(function* (ctx: {
      query: WorkspaceListInput
    }) {
      const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
      return yield* provider.listWorkspaces(ctx.query).pipe(Effect.mapError(mapFailure))
    })

    const listWorkspaceProfiles = Effect.fn("SessionHostHttpApi.listWorkspaceProfiles")(function* (ctx: {
      query: { organizationID?: OrganizationID }
    }) {
      const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
      return yield* provider
        .listWorkspaceProfiles(
          ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID },
        )
        .pipe(Effect.mapError(mapFailure))
    })

    const listWorkspaceRepositories = Effect.fn("SessionHostHttpApi.listWorkspaceRepositories")(function* (ctx: {
      query: WorkspaceRepositoryListInput
    }) {
      const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
      if (!provider.listWorkspaceRepositories) {
        return yield* Effect.fail(
          selectionFailure(workspaceRepositoryFailure("hosted_workspace_repository_unsupported")),
        )
      }
      return yield* provider.listWorkspaceRepositories(ctx.query).pipe(Effect.mapError(selectionFailure))
    })

    const listWorkspaceEnvironments = Effect.fn("SessionHostHttpApi.listWorkspaceEnvironments")(function* (ctx: {
      query: WorkspaceEnvironmentListInput
    }) {
      const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
      if (!provider.listWorkspaceEnvironments) {
        return yield* Effect.fail(
          selectionFailure(workspaceEnvironmentFailure("hosted_workspace_environment_unsupported", 503)),
        )
      }
      return yield* provider.listWorkspaceEnvironments(ctx.query).pipe(Effect.mapError(selectionFailure))
    })

    const listWorkspaceRepositoryCatalog = Effect.fn("SessionHostHttpApi.listWorkspaceRepositoryCatalog")(
      function* (ctx: { query: WorkspaceRepositoryCatalogInput }) {
        // The catalog resolves credentials for the requested scope, not the default organization.
        const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
        if (!provider.listWorkspaceRepositoryCatalog) {
          return yield* Effect.fail(
            selectionFailure(workspaceRepositoryFailure("hosted_workspace_repository_unsupported")),
          )
        }
        return yield* provider.listWorkspaceRepositoryCatalog(ctx.query).pipe(Effect.mapError(selectionFailure))
      },
    )

    const setWorkspacePersonalDefaultProfile = Effect.fn("SessionHostHttpApi.setWorkspacePersonalDefaultProfile")(
      function* (ctx: { payload: WorkspaceProfileDefaultInput }) {
        const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
        return yield* provider.setWorkspacePersonalDefaultProfile(ctx.payload).pipe(Effect.mapError(mapFailure))
      },
    )

    const clearWorkspacePersonalDefaultProfile = Effect.fn("SessionHostHttpApi.clearWorkspacePersonalDefaultProfile")(
      function* (ctx: { params: { profileID: string }; query: { organizationID?: OrganizationID } }) {
        const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
        return yield* provider
          .clearWorkspacePersonalDefaultProfile({
            id: ctx.params.profileID,
            ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
          })
          .pipe(Effect.mapError(mapFailure))
      },
    )

    const createWorkspace = Effect.fn("SessionHostHttpApi.createWorkspace")(function* (ctx: {
      payload: CreateWorkspaceInput
    }) {
      const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
      const environment = yield* workspaceEnvironmentSelection(ctx.payload).pipe(Effect.mapError(selectionFailure))
      const selection = yield* workspaceRepositorySelection(ctx.payload).pipe(Effect.mapError(selectionFailure))
      if (environment && !provider.listWorkspaceEnvironments) {
        return yield* Effect.fail(
          selectionFailure(workspaceEnvironmentFailure("hosted_workspace_environment_unsupported", 503)),
        )
      }
      if (selection && !provider.listWorkspaceRepositories) {
        return yield* Effect.fail(
          selectionFailure(workspaceRepositoryFailure("hosted_workspace_repository_unsupported")),
        )
      }
      return yield* provider
        .createWorkspace(ctx.payload)
        .pipe(Effect.mapError(selection || environment ? selectedCreateFailure : mapFailure))
    })

    /**
     * Continuation failures keep their `code`/`message`/`retryable` shape so the
     * client can decide whether to retry the same operation key. Only the
     * signed-out and unavailable classes reuse the existing HTTP meanings.
     */
    const continuationFailure = (error: HostedFailure) => {
      if (error.code === "insufficient_balance") {
        return new SessionHostInsufficientBalanceError({
          code: error.code,
          message: error.message,
          retryable: error.retryable,
        })
      }
      if (error.code === "signed_out" || error.code === "unauthorized") {
        return error.status === 403
          ? new ForbiddenError({ message: error.message })
          : new UnauthorizedError({ message: error.message })
      }
      if (error.code === "auth_unavailable" || error.code === "unavailable") {
        return new ServiceUnavailableError({ message: error.message, service: SERVICE })
      }
      if (error.code === "invalid_response") {
        return new UpstreamError({ message: error.message, service: SERVICE })
      }
      return new SessionHostContinuationError({
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      })
    }

    const continueWorkspace = Effect.fn("SessionHostHttpApi.continueWorkspace")(function* (ctx: {
      payload: ContinueWorkspaceInput
    }) {
      const provider = yield* defaultProvider.pipe(Effect.mapError(mapFailure))
      // Continuation reads and writes Session, Database, Git, Question, and
      // Permission. Run it on AppRuntime (which re-provides the request's
      // InstanceRef) so this route does not widen the group's own requirements.
      return yield* Effect.tryPromise({
        try: () =>
          AppRuntime.runPromise(
            Continuation.run({
              provider,
              operationKey: ctx.payload.operationKey,
              directory: ctx.payload.directory,
              sessionIDs: ctx.payload.sessionIDs,
              activeSessionID: ctx.payload.activeSessionID,
            }),
          ),
        catch: (error) =>
          error instanceof HostedFailure
            ? continuationFailure(error)
            : new ServiceUnavailableError({ message: "Continue in Cloud failed", service: SERVICE }),
      })
    })

    const getWorkspace = Effect.fn("SessionHostHttpApi.getWorkspace")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: { sessionLimit?: number; sessionCursor?: string; organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      return yield* invalidate(
        workspaceID(ctx.params),
        provider.getWorkspace({
          id: { providerID: ctx.params.providerID, workspaceID: ctx.params.workspaceID },
          ...(ctx.query.sessionLimit === undefined ? {} : { sessionLimit: ctx.query.sessionLimit }),
          ...(ctx.query.sessionCursor === undefined ? {} : { sessionCursor: ctx.query.sessionCursor }),
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        }),
      ).pipe(Effect.mapError(mapFailure))
    })

    const getWorkspaceStatus = Effect.fn("SessionHostHttpApi.getWorkspaceStatus")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: { organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      return yield* invalidate(
        workspaceID(ctx.params),
        provider.getWorkspaceStatus({
          id: { providerID: ctx.params.providerID, workspaceID: ctx.params.workspaceID },
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        }),
      ).pipe(Effect.mapError(mapFailure))
    })

    const pullRequest = Effect.fn("SessionHostHttpApi.pullRequest")(function* (
      ctx: {
        params: { providerID: ProviderID; workspaceID: WorkspaceID }
        query: { organizationID?: OrganizationID }
      },
      refresh: boolean,
    ) {
      const provider = yield* require(ctx.params.providerID)
      const id = workspaceID(ctx.params)
      const action = refresh ? provider.refreshWorkspacePullRequest : provider.getWorkspacePullRequest
      if (!action) return { id, state: "unsupported", pullRequest: null } as const
      return yield* action({
        id,
        ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
      }).pipe(
        Effect.flatMap((result) =>
          Effect.try({
            try: () => {
              const parsed = Schema.decodeUnknownSync(WorkspacePullRequestResult)(result)
              if (parsed.id.providerID !== id.providerID || parsed.id.workspaceID !== id.workspaceID) {
                throw new Error("Workspace PR identity does not match")
              }
              return parsed
            },
            catch: () =>
              new HostedFailure({
                code: "invalid_response",
                message: "Session host returned an unsupported workspace PR observation",
                retryable: false,
              }),
          }),
        ),
        Effect.catch((err) => pullRequestFailure(id, err)),
        Effect.mapError(mapFailure),
      )
    })

    const listWorkspaceSessions = Effect.fn("SessionHostHttpApi.listWorkspaceSessions")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: { limit?: number; cursor?: string; organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      const workspace = yield* invalidate(
        workspaceID(ctx.params),
        provider.getWorkspace({
          id: { providerID: ctx.params.providerID, workspaceID: ctx.params.workspaceID },
          ...(ctx.query.limit === undefined ? {} : { sessionLimit: ctx.query.limit }),
          ...(ctx.query.cursor === undefined ? {} : { sessionCursor: ctx.query.cursor }),
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        }),
      ).pipe(Effect.mapError(mapFailure))
      return {
        items: workspace.sessions,
        ...(workspace.cursor === undefined ? {} : { cursor: workspace.cursor }),
      }
    })

    const unsupportedWorkspaceDiff = () =>
      new HostedFailure({
        code: "invalid_response",
        message: "Session host returned an unsupported workspace diff",
        retryable: false,
      })

    const sameWorkspace = (actual: { id: HostedWorkspaceID }, expected: HostedWorkspaceID) =>
      actual.id.providerID === expected.providerID && actual.id.workspaceID === expected.workspaceID

    const getWorkspaceChanges = Effect.fn("SessionHostHttpApi.getWorkspaceChanges")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: { organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      const id = workspaceID(ctx.params)
      return yield* invalidate(
        id,
        provider.getWorkspaceChanges({
          id,
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        }),
      ).pipe(
        Effect.flatMap((result) =>
          Effect.try({
            try: () => {
              const parsed = Schema.decodeUnknownSync(WorkspaceChanges)(result)
              if (!sameWorkspace(parsed, id)) throw new Error("Workspace identity does not match")
              return parsed
            },
            catch: unsupportedWorkspaceDiff,
          }),
        ),
        Effect.mapError(mapFailure),
      )
    })

    const refreshWorkspaceChanges = Effect.fn("SessionHostHttpApi.refreshWorkspaceChanges")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: { organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      const id = workspaceID(ctx.params)
      return yield* invalidate(
        id,
        provider.refreshWorkspaceChanges({
          id,
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        }),
      ).pipe(
        Effect.flatMap((result) =>
          Effect.try({
            try: () => {
              const parsed = Schema.decodeUnknownSync(WorkspaceChangesRefresh)(result)
              if (!sameWorkspace(parsed.changes, id)) throw new Error("Workspace identity does not match")
              return parsed
            },
            catch: unsupportedWorkspaceDiff,
          }),
        ),
        Effect.mapError(mapFailure),
      )
    })

    const getWorkspaceChangeFile = Effect.fn("SessionHostHttpApi.getWorkspaceChangeFile")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: {
        path: string
        scope?: WorkspaceChangeScope
        expectedRevision: number
        organizationID?: OrganizationID
      }
    }) {
      const provider = yield* require(ctx.params.providerID)
      const id = workspaceID(ctx.params)
      return yield* invalidate(
        id,
        provider.getWorkspaceChangeFile({
          id,
          path: ctx.query.path,
          ...(ctx.query.scope === undefined ? {} : { scope: ctx.query.scope }),
          expectedRevision: ctx.query.expectedRevision,
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        }),
      ).pipe(
        Effect.flatMap((result) =>
          Effect.try({
            try: () => Schema.decodeUnknownSync(WorkspaceChangeFileResult)(result),
            catch: unsupportedWorkspaceDiff,
          }),
        ),
        Effect.mapError(mapFailure),
      )
    })

    const getWorkspacePullRequestDiff = Effect.fn("SessionHostHttpApi.getWorkspacePullRequestDiff")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: { organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      const id = workspaceID(ctx.params)
      return yield* invalidate(
        id,
        provider.getWorkspacePullRequestDiff({
          id,
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        }),
      ).pipe(
        Effect.flatMap((result) =>
          Effect.try({
            try: () => {
              const parsed = Schema.decodeUnknownSync(WorkspacePullRequestDiff)(result)
              if (!sameWorkspace(parsed, id)) throw new Error("Workspace identity does not match")
              return parsed
            },
            catch: unsupportedWorkspaceDiff,
          }),
        ),
        Effect.mapError(mapFailure),
      )
    })

    const getWorkspacePullRequestDiffFile = Effect.fn("SessionHostHttpApi.getWorkspacePullRequestDiffFile")(
      function* (ctx: {
        params: { providerID: ProviderID; workspaceID: WorkspaceID }
        query: { path: string; expectedHeadSha: string; organizationID?: OrganizationID }
      }) {
        const provider = yield* require(ctx.params.providerID)
        const id = workspaceID(ctx.params)
        return yield* invalidate(
          id,
          provider.getWorkspacePullRequestDiffFile({
            id,
            path: ctx.query.path,
            expectedHeadSha: ctx.query.expectedHeadSha,
            ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
          }),
        ).pipe(
          Effect.flatMap((result) =>
            Effect.try({
              try: () => Schema.decodeUnknownSync(WorkspacePullRequestDiffFileResult)(result),
              catch: unsupportedWorkspaceDiff,
            }),
          ),
          Effect.mapError(mapFailure),
        )
      },
    )

    const deleteWorkspace = Effect.fn("SessionHostHttpApi.deleteWorkspace")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      query: { organizationID?: OrganizationID }
    }) {
      const provider = yield* require(ctx.params.providerID)
      const id = workspaceID(ctx.params)
      const result = yield* provider
        .deleteWorkspace({
          id,
          ...(ctx.query.organizationID === undefined ? {} : { organizationID: ctx.query.organizationID }),
        })
        .pipe(
          Effect.catch((error) => {
            if (error.code === "not_found" || deletionDispatched(error)) {
              Attachments.store.disposeWorkspace(id)
            }
            return Effect.fail(error)
          }),
          Effect.mapError(mapFailure),
        )
      Attachments.store.disposeWorkspace(id)
      return result
    })

    const startWorkspaceSession = Effect.fn("SessionHostHttpApi.startWorkspaceSession")(function* (ctx: {
      params: { providerID: ProviderID; workspaceID: WorkspaceID }
      payload: WorkspaceSessionStartBody
    }) {
      const provider = yield* require(ctx.params.providerID)
      return yield* provider
        .startWorkspaceSession({
          id: { providerID: ctx.params.providerID, workspaceID: ctx.params.workspaceID },
          ...ctx.payload,
        })
        .pipe(Effect.mapError(mapFailure))
    })

    return handlers
      .handle("providers", providers)
      .handle("list", list)
      .handle("start", start)
      .handle("get", get)
      .handle("transcript", transcript)
      .handle("attach", attach)
      .handle("detach", detach)
      .handle("listWorkspaces", listWorkspaces)
      .handle("listWorkspaceProfiles", listWorkspaceProfiles)
      .handle("listWorkspaceRepositories", listWorkspaceRepositories)
      .handle("listWorkspaceEnvironments", listWorkspaceEnvironments)
      .handle("listWorkspaceRepositoryCatalog", listWorkspaceRepositoryCatalog)
      .handle("setWorkspacePersonalDefaultProfile", setWorkspacePersonalDefaultProfile)
      .handle("clearWorkspacePersonalDefaultProfile", clearWorkspacePersonalDefaultProfile)
      .handle("createWorkspace", createWorkspace)
      .handle("continueWorkspace", continueWorkspace)
      .handle("getWorkspace", getWorkspace)
      .handle("getWorkspaceStatus", getWorkspaceStatus)
      .handle("getWorkspacePullRequest", (ctx) => pullRequest(ctx, false))
      .handle("refreshWorkspacePullRequest", (ctx) => pullRequest(ctx, true))
      .handle("getWorkspaceChanges", getWorkspaceChanges)
      .handle("refreshWorkspaceChanges", refreshWorkspaceChanges)
      .handle("getWorkspaceChangeFile", getWorkspaceChangeFile)
      .handle("getWorkspacePullRequestDiff", getWorkspacePullRequestDiff)
      .handle("getWorkspacePullRequestDiffFile", getWorkspacePullRequestDiffFile)
      .handle("listWorkspaceSessions", listWorkspaceSessions)
      .handle("deleteWorkspace", deleteWorkspace)
      .handle("startWorkspaceSession", startWorkspaceSession)
  }),
)
