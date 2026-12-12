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
}

interface Interface {
  /** What v1 data the machine has; read-only. With `since`, also the sessions of that window. */
  readonly inspect: (input: { readonly since?: string }) => Effect.Effect<KiloMigrationRpc.Inventory, Failure>
  readonly status: () => Effect.Effect<KiloMigrationRpc.Status, Failure>
  /** Every status change this server makes, such as backup progress; the plugin forwards them as `status` events. */
  readonly changes: Stream.Stream<KiloMigrationRpc.Status>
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
        // Nothing can confirm a move in this build yet, so there is never a move to resume or a report to read. On a
        // machine without v1 data `start` answers `not_needed`, as it always will there.
        start: (_, context) =>
          migration.status().pipe(
            Effect.mapError((error) => context.error("failed", error.message, error)),
            Effect.flatMap((status) =>
              Effect.fail(
                status.state === "not_needed"
                  ? context.error("not_needed", "This machine has no Kilo v1 data to move.")
                  : context.error("failed", unavailable.message, unavailable),
              ),
            ),
          ),
        resume: (_, context) =>
          Effect.fail(context.error("not_resumable", "No move to Kilo v2 has started on this machine.")),
        report: (_, context) =>
          Effect.fail(context.error("not_ready", "No move to Kilo v2 has finished on this machine.")),
      })
      .pipe(Effect.orDie)
    yield* migration.changes.pipe(
      Stream.runForEach((status) => registration.events.emit("status", status).pipe(Effect.ignore)),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
})

const unavailable: Failure = {
  code: "unavailable",
  message: "This Kilo build cannot move Kilo v1 data to v2 yet.",
}
