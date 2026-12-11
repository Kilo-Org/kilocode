import type { NotFoundError as StorageNotFoundError } from "@/storage/storage"
import type { Session } from "@/session/session"
import type { AccountContextError } from "@/kilocode/permission/account-context-wire" // kilocode_change
import { Effect } from "effect"
import * as ApiError from "../errors"

export function mapStorageNotFound<A, R>(self: Effect.Effect<A, StorageNotFoundError, R>) {
  return self.pipe(Effect.mapError((error) => ApiError.notFound(error.message)))
}

// kilocode_change start - keep the typed account context error intact
export function mapBusy<A, R>(
  self: Effect.Effect<A, Session.BusyError, R>,
): Effect.Effect<A, ApiError.SessionBusyError, R>
export function mapBusy<A, R>(
  self: Effect.Effect<A, Session.BusyError | AccountContextError, R>,
): Effect.Effect<A, ApiError.SessionBusyError | AccountContextError, R>
export function mapBusy<A, R>(self: Effect.Effect<A, Session.BusyError | AccountContextError, R>) {
  // kilocode_change end
  return self.pipe(
    Effect.catchTag("SessionBusyError", (error) =>
      Effect.fail(
        new ApiError.SessionBusyError({
          sessionID: error.sessionID,
          message: `Session is busy: ${error.sessionID}`,
        }),
      ),
    ),
  )
}
