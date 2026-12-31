export * as KiloMigration from "./migration"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Context, Effect, type Scope, Stream } from "effect"

// The `kilocode.migration` RPC: the machine-wide move of a Kilo v1 install into Kilo v2. The host gives every server
// one process-global service (packages/kilo-cli/src/migration); any Location reaches it and gets the same answer.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md.

export interface Failure {
  readonly code: string
  readonly message: string
  /** The contract's error data for `code`, when it has some. */
  readonly data?: unknown
}

interface Interface {
  /** What v1 data the machine has; read-only. With `since`, also the sessions of that window. */
  readonly inspect: (input: { readonly since?: string }) => Effect.Effect<KiloMigrationRpc.Inventory, Failure>
  readonly status: () => Effect.Effect<KiloMigrationRpc.Status, Failure>
  /** Confirms the move with the user's choices and runs it in the background. */
  readonly start: (input: {
    readonly choices: KiloMigrationRpc.Choices
    readonly client?: string
  }) => Effect.Effect<KiloMigrationRpc.Status, Failure>
  /** Carries on after a resumable failure; `backup` is the user's choice after a failed backup check. */
  readonly resume: (input: {
    readonly backup?: KiloMigrationRpc.BackupChoice
  }) => Effect.Effect<KiloMigrationRpc.Status, Failure>
  readonly report: () => Effect.Effect<KiloMigrationRpc.Report, Failure>
  /** Every status change this server makes or sees; the plugin forwards them as `status` events. */
  readonly changes: Stream.Stream<KiloMigrationRpc.Status>
  /** The ids of each batch of converted sessions; the plugin forwards them as `sessions` events. */
  readonly sessions: Stream.Stream<readonly string[]>
}

export class Service extends Context.Service<Service, Interface>()("@kilocode/Migration") {}

export const plugin = define<Service | Scope.Scope>({
  id: "kilocode.migration",
  effect: Effect.fn(function* (ctx) {
    const migration = yield* Service
    const registration = yield* ctx.rpc
      .register(KiloMigrationRpc.Definition, {
        inspect: (input, context) =>
          migration.inspect(input).pipe(Effect.mapError((error) => context.error("failed", error.message, error))),
        status: (_, context) =>
          migration.status().pipe(Effect.mapError((error) => context.error("failed", error.message, error))),
        start: (input, context) =>
          migration.start(input).pipe(
            Effect.mapError((error) => {
              if (error.code === "no_v1_data") return context.error("no_v1_data", error.message, undefined)
              if (error.code === "already_started") return context.error("already_started", error.message, undefined)
              if (error.code === "invalid_choice")
                return context.error("invalid_choice", error.message, String(error.data ?? error.message))
              if (error.code === "insufficient_space")
                return context.error(
                  "insufficient_space",
                  error.message,
                  error.data as { required: number; available: number },
                )
              if (error.code === "v1_running")
                return context.error("v1_running", error.message, (error.data ?? []) as readonly string[])
              return context.error("failed", error.message, { code: error.code, message: error.message })
            }),
          ),
        resume: (input, context) =>
          migration.resume(input).pipe(
            Effect.mapError((error) => {
              if (error.code === "not_resumable") return context.error("not_resumable", error.message, undefined)
              if (error.code === "invalid_choice")
                return context.error("invalid_choice", error.message, String(error.data ?? error.message))
              return context.error("failed", error.message, { code: error.code, message: error.message })
            }),
          ),
        report: (_, context) =>
          migration
            .report()
            .pipe(
              Effect.mapError((error) =>
                error.code === "not_ready"
                  ? context.error("not_ready", error.message, undefined)
                  : context.error("failed", error.message, { code: error.code, message: error.message }),
              ),
            ),
      })
      .pipe(Effect.orDie)
    yield* migration.changes.pipe(
      Stream.runForEach((status) => registration.events.emit("status", status).pipe(Effect.ignore)),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* migration.sessions.pipe(
      Stream.runForEach((sessionIDs) => registration.events.emit("sessions", { sessionIDs }).pipe(Effect.ignore)),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
})
