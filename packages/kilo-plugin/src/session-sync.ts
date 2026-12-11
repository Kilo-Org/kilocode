export * as KiloSessionSync from "./session-sync"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloSessionSyncRpc } from "@opencode/schema/kilocode/session-sync"
import { KiloSessionHistoryRpc } from "@opencode/schema/kilocode/session-history"
import { Context, Effect, type Scope } from "effect"
import { ManagedAccount, type ManagedAccountController } from "./gateway/managed"
import { failureCode, failureMessage } from "./gateway/managed-helpers"

export type HistoryAccess = Effect.Effect<
  Awaited<ReturnType<NonNullable<ManagedAccountController["sessionSyncAccess"]>>>,
  KiloSessionSyncRpc.Failure
>
export type Selection = typeof KiloSessionHistoryRpc.Selection.Type
type Models = readonly { providerID: string; id: string }[]
export interface History {
  list(
    input: typeof KiloSessionHistoryRpc.List.Type,
    access: HistoryAccess,
  ): Effect.Effect<typeof KiloSessionHistoryRpc.Page.Type, KiloSessionSyncRpc.Failure>
  preview(
    input: Selection,
    access: HistoryAccess,
  ): Effect.Effect<typeof KiloSessionHistoryRpc.Preview.Type, KiloSessionSyncRpc.Failure>
  continueLocal(
    input: Selection & { project?: { id: string; directory: string } },
    access: HistoryAccess,
    models?: Models,
  ): Effect.Effect<{ sessionID: string }, KiloSessionSyncRpc.Failure>
}

interface EnableInput {
  directory: string
  organizationID: string | null
  assets?: readonly string[]
}

export interface LiveContext {
  destination: string
  identity: string
  organizationID: string | null
  tenant: { type: "user" | "organization"; id: string }
  userID: string
  sessions: readonly { sessionID: string; directory: string; sourceID: string; position: number }[]
}

interface Interface {
  readonly history: History
  readonly live: (
    directory?: string,
    sessionIDs?: readonly string[],
  ) => Effect.Effect<LiveContext | undefined, KiloSessionSyncRpc.Failure>
  readonly liveTicket: (sessionID?: string) => Effect.Effect<
    {
      ticket: string
      expiresAt: string
    },
    KiloSessionSyncRpc.Failure
  >
  readonly livePosition: (sessionID: string) => Effect.Effect<{ sourceID: string; position: number } | undefined>
  /** Undefined suspends enrollment/transport until the Gateway has resolved its effective tenant. */
  readonly organization: (input: {
    directory: string
    organizationID: string | null | undefined
  }) => Effect.Effect<void>
  readonly enable: (input: EnableInput) => Effect.Effect<KiloSessionSyncRpc.Status, KiloSessionSyncRpc.Failure>
  readonly disable: (input: {
    directory: string
  }) => Effect.Effect<KiloSessionSyncRpc.Status, KiloSessionSyncRpc.Failure>
  readonly status: (input: {
    directory: string
  }) => Effect.Effect<KiloSessionSyncRpc.Status, KiloSessionSyncRpc.Failure>
  readonly flush: (input: { directory: string }) => Effect.Effect<KiloSessionSyncRpc.Status, KiloSessionSyncRpc.Failure>
  readonly pull: (input: {
    directory: string
    sessionID: string
    replaceLocal?: boolean
    asNew?: boolean
    models?: readonly { providerID: string; id: string }[]
  }) => Effect.Effect<KiloSessionSyncRpc.PullResult, KiloSessionSyncRpc.Failure>
  readonly deleteSession: (input: {
    directory: string
    sessionID: string
  }) => Effect.Effect<KiloSessionSyncRpc.DeleteResult, KiloSessionSyncRpc.Failure>
  readonly synced: (input: {
    directory: string
    sessionID: string
  }) => Effect.Effect<{ sessionID: string; synced: boolean }, KiloSessionSyncRpc.Failure>
}

export class Service extends Context.Service<Service, Interface>()("@kilocode/SessionSync") {}

export const plugin = define<Service | ManagedAccount | Scope.Scope>({
  id: "kilocode.session-sync",
  effect: Effect.fn(function* (ctx) {
    const sync = yield* Service
    const account = yield* ManagedAccount
    const access: HistoryAccess = account.sessionSyncAccess
      ? Effect.tryPromise({
          try: account.sessionSyncAccess,
          // The host's Session Sync refusal names its own remedy (sign in again, then select the organization).
          catch: (e) => ({
            code: failureCode(e),
            message: failureCode(e) === "reauthorize_required" && e instanceof Error ? e.message : failureMessage(e),
          }),
        })
      : Effect.fail({ code: "unavailable", message: "Cloud history is unavailable for this account." })
    const models = ctx.model.list().pipe(
      Effect.map((result) => result.data.map((model) => ({ providerID: model.providerID, id: model.id }))),
      Effect.orElseSucceed(() => undefined),
    )
    yield* ctx.rpc
      .register(KiloSessionHistoryRpc.Definition, {
        list: (input, context) =>
          sync.history
            .list({ ...input, directory: ctx.location.directory }, access)
            .pipe(Effect.mapError((error) => context.error("failed", error.message, error))),
        preview: (input, context) =>
          sync.history
            .preview({ ...input, directory: ctx.location.directory }, access)
            .pipe(Effect.mapError((error) => context.error("failed", error.message, error))),
        continueLocal: (input, context) =>
          models.pipe(
            Effect.flatMap((catalog) =>
              sync.history.continueLocal(
                { ...input, directory: ctx.location.directory, project: ctx.location.project },
                access,
                catalog,
              ),
            ),
            Effect.mapError((error) => context.error("failed", error.message, error)),
          ),
      })
      .pipe(Effect.orDie)
    yield* ctx.rpc
      .register(KiloSessionSyncRpc.Definition, {
        enable: (input, context) =>
          sync
            .enable(input)
            .pipe(
              Effect.mapError((error) =>
                context.error("failed", error.message, { code: error.code, message: error.message }),
              ),
            ),
        disable: (input, context) =>
          sync
            .disable(input)
            .pipe(
              Effect.mapError((error) =>
                context.error("failed", error.message, { code: error.code, message: error.message }),
              ),
            ),
        status: (input, context) =>
          sync
            .status(input)
            .pipe(
              Effect.mapError((error) =>
                context.error("failed", error.message, { code: error.code, message: error.message }),
              ),
            ),
        flush: (input, context) =>
          sync
            .flush(input)
            .pipe(
              Effect.mapError((error) =>
                context.error("failed", error.message, { code: error.code, message: error.message }),
              ),
            ),
        pull: (input, context) =>
          models.pipe(
            Effect.flatMap((catalog) => sync.pull({ ...input, models: catalog })),
            Effect.mapError((error) =>
              context.error("failed", error.message, { code: error.code, message: error.message }),
            ),
          ),
        deleteSession: (input, context) =>
          sync
            .deleteSession(input)
            .pipe(
              Effect.mapError((error) =>
                context.error("failed", error.message, { code: error.code, message: error.message }),
              ),
            ),
        synced: (input, context) =>
          sync
            .synced(input)
            .pipe(
              Effect.mapError((error) =>
                context.error("failed", error.message, { code: error.code, message: error.message }),
              ),
            ),
      })
      .pipe(Effect.orDie)
  }),
})
