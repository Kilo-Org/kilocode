import path from "node:path"
import { Cause, Effect, Exit, Schema } from "effect"
import { serveAccount } from "@/kilocode/account/serve"
import { AccountError, type SessionReadRequest } from "@/kilocode/account/uts"
import { writeIngestOwner } from "@/kilocode/session/ingest-owner"
import { Database } from "@opencode-ai/core/database/database"
import { Storage } from "@/storage/storage"
import { EventV2Bridge } from "@/event-v2-bridge"
import { WorkspaceRef } from "@/effect/instance-ref"
import { Session } from "@/session/session"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import type { DeepMutable } from "@opencode-ai/core/schema"
import { MessageTable, PartTable } from "@opencode-ai/core/session/sql"
import { Instance } from "@/kilocode/instance"
import { Identifier } from "@/id/id"
import {
  CloudSessionReadError,
  SessionImportValidationError,
  cutSessionExport,
  decodeCloudSessionDiff,
  decodeCloudSessionExport,
  decodeCloudSessionResult,
  prepareSessionImport,
  type CloudSessionExport,
  type CloudSessionDiff,
} from "@kilocode/kilo-gateway"
import { baseKey } from "@/kilocode/session-portability/cumulative-diff"
import { extractSessionDiffs, restoreSessionDiffs } from "@/kilocode/session-portability/session-diff-restore"
import * as Log from "@opencode-ai/core/util/log"
import * as Visibility from "@/kilocode/session/visibility"

const log = Log.create({ service: "import-cloud-session" })

/**
 * In-process cloud-session import. Shared by the HTTP `cloudSessionImport`
 * handler and the remote `create_session` clone path. Yields its own service
 * graph (never closing over kiloGatewayHandlers group variables) and fails
 * typed errors that the callers translate into their own wire shapes.
 */
export namespace CloudSessionImportInProcess {
  // Missing kilo credentials (auth absent or no token).
  export class Unauthorized extends Schema.TaggedErrorClass<Unauthorized>()("CloudSessionImportUnauthorized", {}) {}

  // The cloud fetch returned a non-ok status; carries the upstream status and
  // error string so callers can map 404/401/403 without logging tokens.
  export class Upstream extends Schema.TaggedErrorClass<Upstream>()("CloudSessionImportUpstream", {
    status: Schema.Number,
    error: Schema.String,
  }) {}

  // The export failed validation or decoding before any persistence.
  export class BadRequest extends Schema.TaggedErrorClass<BadRequest>()("CloudSessionImportBadRequest", {}) {}

  // Any other failure (fetch threw, prepare threw, or the write failed).
  export class Internal extends Schema.TaggedErrorClass<Internal>()("CloudSessionImportInternal", {}) {}

  // The account changed after the session committed; the import was removed so no caller continues it.
  export class AccountChanged extends Schema.TaggedErrorClass<AccountChanged>()("CloudSessionImportAccountChanged", {}) {}

  // A cut was requested but the cut message is not in the cloud session.
  export class CutNotFound extends Schema.TaggedErrorClass<CutNotFound>()("CloudSessionImportCutNotFound", {}) {}

  function name(error: unknown): string {
    if (error instanceof Error) return error.name
    if (typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string") {
      return error._tag
    }
    return "UnknownError"
  }

  // Persist the imported session (events, messages, parts) and decode the
  // diffs, but do NOT touch the workspace or session_diff storage keys. Those
  // side effects are deferred to `finalizeSessionImport` so the clone path can
  // run them only after a successful attach. An optional `upToMessageId` cut
  // keeps messages up to and including that message and drops sessionDiff, so
  // diffs come only from the kept messages' summaries.
  const importSessionCore = Effect.fn("CloudSessionImportInProcess.importSessionCore")(function* (
    data: unknown,
    organization: Effect.Effect<string | null | undefined>,
    checkCurrent: Effect.Effect<void, AccountChanged | Internal> = Effect.void,
  ) {
    const events = yield* EventV2Bridge.Service
    const database = yield* Database.Service
    const storage = yield* Storage.Service
    const workspaceID = yield* WorkspaceRef
    const diffs = extractSessionDiffs(data)
    const subdir = path.relative(path.resolve(Instance.worktree), Instance.directory).replaceAll("\\", "/")
    const prepared = yield* Effect.try({
      try: () => prepareSessionImport(data, { Instance, Identifier, workspaceID, path: subdir }),
      catch: (err) => {
        if (err instanceof SessionImportValidationError) return new BadRequest()
        log.error("cloud session import failed", {
          route: "cloud/session/import",
          stage: "prepare",
          error: name(err),
        })
        return new Internal()
      },
    })
    const session = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(Session.Info)(prepared.info),
      catch: () => new BadRequest(),
    })
    const messages = yield* Effect.try({
      try: () =>
        prepared.messages.map((row) => {
          const info = Schema.decodeUnknownSync(SessionV1.Info)(row.data)
          const { id, sessionID, ...data } = info
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- decoding validates the shape; the database type only removes readonly modifiers
          return { id, session_id: sessionID, time_created: row.time_created, data: data as DeepMutable<typeof data> }
        }),
      catch: () => new BadRequest(),
    })
    const parts = yield* Effect.try({
      try: () =>
        prepared.parts.map((row) => {
          const part = Schema.decodeUnknownSync(SessionV1.Part)(row.data)
          const { id, messageID, sessionID, ...data } = part
          return {
            id,
            message_id: messageID,
            session_id: sessionID,
            // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- decoding validates the shape; the database type only removes readonly modifiers
            data: data as DeepMutable<typeof data>,
          }
        }),
      catch: () => new BadRequest(),
    })

    const org = yield* organization
    yield* checkCurrent
    const imported = yield* Effect.gen(function* () {
      yield* Visibility.remember(storage, session.id, org)
      yield* events.publish(
        Session.Event.Created,
        { sessionID: session.id, info: session },
        {
          commit: () =>
            Effect.gen(function* () {
              for (const row of messages) {
                yield* database.db.insert(MessageTable).values([row]).run().pipe(Effect.orDie)
              }
              for (const row of parts) {
                yield* database.db.insert(PartTable).values([row]).run().pipe(Effect.orDie)
              }
              yield* checkCurrent.pipe(Effect.orDie)
            }),
        },
      )
      return session
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          // The rolled-back session must not keep the scope remembered before its transaction.
          yield* Visibility.forget(storage, session.id)
          const error = Cause.squash(cause)
          if (error instanceof AccountChanged || error instanceof Internal) return yield* error
          log.error("cloud session import failed", {
            route: "cloud/session/import",
            stage: "write",
            error: name(error),
            sessionID: session.id,
            messages: messages.length,
            parts: parts.length,
          })
          return yield* new Internal()
        }),
      ),
    )

    // The canonical Session.Info contract is the mutable DeepMutable type, not
    // the readonly Schema.decodeUnknownSync output. Cast so the remote
    // create_session clone seam (Promise<Session.Info>) and the HTTP handler
    // both receive the same shape.
    return { session: imported as DeepMutable<typeof imported>, diffs, directory: Instance.directory }
  })

  // Workspace restore + session_diff storage writes, deferred to run after a
  // successful attach. Uses `Effect.catch` (Fail-only) so defects and fiber
  // interrupts propagate instead of being swallowed by `catchCause`.
  export const finalizeSessionImport = Effect.fn("CloudSessionImportInProcess.finalizeSessionImport")(
    function* (input: { sessionId: string; diffs: ReturnType<typeof extractSessionDiffs>; directory: string }) {
      if (input.diffs.length > 0) {
        yield* Effect.try({
          try: () => restoreSessionDiffs({ directory: input.directory, diffs: input.diffs }),
          catch: (err) => {
            log.error("cloud session import restore failed", {
              route: "cloud/session/import/restore",
              error: name(err),
            })
            return err
          },
        }).pipe(Effect.catch(() => Effect.succeed(undefined)))
        const storage = yield* Storage.Service
        yield* Effect.all([
          storage.write(baseKey(input.sessionId), input.diffs),
          storage.write(["session_diff", input.sessionId], input.diffs),
        ]).pipe(
          Effect.catch((err) => {
            log.error("cloud session import diff failed", {
              route: "cloud/session/import/diff",
              error: name(err),
            })
            return Effect.succeed(undefined)
          }),
        )
      }
    },
  )

  function toAccountCheck(check: () => void) {
    return Effect.try({
      try: check,
      // The managed account read reports a changed account, sign-out, or organization switch as `inactive`.
      catch: (error) =>
        typeof error === "object" && error !== null && "reason" in error && error.reason === "inactive"
          ? new AccountChanged()
          : new Internal(),
    })
  }

  export const importSession = Effect.fn("CloudSessionImportInProcess.importSession")(function* (
    data: CloudSessionExport & { sessionDiff: CloudSessionDiff },
    organization: string | null,
    check: () => void,
    owner?: string,
  ) {
    const checkCurrent = toAccountCheck(check)
    const { session, diffs, directory } = yield* importSessionCore(data, Effect.succeed(organization), checkCurrent)
    const current = yield* Effect.exit(checkCurrent)
    if (Exit.isFailure(current)) {
      const sessions = yield* Session.Service
      yield* sessions.remove(session.id).pipe(Effect.ignore)
      return yield* Effect.failCause(current.cause)
    }
    // Bind personal ingest owner only after commit and post-commit account verification succeed
    // so Session.Event.Created cannot start auto-sync for a rolled-back import.
    if (owner && organization === null) {
      const storage = yield* Storage.Service
      yield* writeIngestOwner(storage, session.id, owner)
    }
    yield* finalizeSessionImport({ sessionId: session.id, diffs, directory })
    if (owner && organization === null) {
      const storage = yield* Storage.Service
      const shared = yield* storage
        .read<{ ingestPath?: string }>(["session_share", session.id])
        .pipe(Effect.orElseSucceed(() => undefined))
      if (!shared?.ingestPath) {
        // Capture Instance context synchronously inside the fiber so fullSync -> models() retains it
        // across the async dynamic import (which breaks the cycle with kilo-sessions).
        const start = Instance.bind((id: string) =>
          import("@/kilo-sessions/kilo-sessions").then(({ KiloSessions }) => KiloSessions.create(id)),
        )
        void start(session.id).catch((err) => {
          log.warn("imported session bootstrap failed", {
            sessionID: session.id,
            error: name(err),
          })
        })
      }
    }
    return session
  })

  function readFailure(err: unknown) {
    if (err instanceof AccountError) {
      if (
        err.reason === "inactive" ||
        err.reason === "denied" ||
        err.reason === "not_available_in_this_mode" ||
        err.reason === "reconnect_required" ||
        err.reason === "organization_access_blocked" ||
        err.reason === "account_mismatch"
      )
        return new Unauthorized()
    }
    log.error("cloud session import failed", { route: "cloud/session/import", stage: "fetch", error: name(err) })
    return new Internal()
  }

  // Persist only: no workspace restore and no session_diff storage writes.
  export const importSessionWithoutRestore = Effect.fn("CloudSessionImportInProcess.importSessionWithoutRestore")(
    function* (sessionId: string, opts?: { upToMessageId?: string }) {
      const cut = opts?.upToMessageId
      const input = { session_id: sessionId }
      const queries: readonly SessionReadRequest[] =
        cut === undefined
          ? [
              { procedure: "cliSessionsV2.getSessionMessages", input },
              { procedure: "cliSessionsV2.getSessionDiff", input },
            ]
          : [{ procedure: "cliSessionsV2.getSessionMessages", input }]

      const read = yield* Effect.tryPromise({
        try: (signal) => serveAccount.readSessions(queries, signal),
        catch: readFailure,
      })

      if (read.organization !== null) {
        return yield* Effect.fail(
          new Upstream({ status: 403, error: "Organization sessions cannot be cloned to the personal relay" }),
        )
      }

      const messages = read.results.at(0)
      const diff = read.results.at(1)
      // Apply any upToMessageId cut before full export schema validation so a malformed
      // post-cut message does not fail a valid cut clone.
      const payload = yield* Effect.try({
        try: () => {
          const raw = decodeCloudSessionResult(messages)
          const sliced = cut === undefined ? raw : cutSessionExport(raw, cut)
          if (cut !== undefined && !sliced) {
            // Surface 404 (empty snapshot) or 422 (malformed export) before reporting missing cut.
            decodeCloudSessionExport(raw, sessionId)
            throw new CutNotFound()
          }
          const base = decodeCloudSessionExport(sliced, sessionId)
          if (cut !== undefined) return base
          return { ...base, sessionDiff: decodeCloudSessionDiff(decodeCloudSessionResult(diff)) }
        },
        catch: (err) => {
          if (err instanceof CutNotFound) return err
          if (err instanceof CloudSessionReadError) {
            if (err.status === 401) return new Unauthorized()
            return new Upstream({ status: err.status, error: err.message })
          }
          return new BadRequest()
        },
      })

      const checkCurrent = toAccountCheck(read.check)
      const result = yield* importSessionCore(payload, Effect.succeed(read.organization), checkCurrent)
      const current = yield* Effect.exit(checkCurrent)
      if (Exit.isFailure(current)) {
        const sessions = yield* Session.Service
        yield* sessions.remove(result.session.id).pipe(Effect.ignore)
        return yield* Effect.failCause(current.cause)
      }
      const storage = yield* Storage.Service
      yield* writeIngestOwner(storage, result.session.id, read.owner)
      return result
    },
  )
}
