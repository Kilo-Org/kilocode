// Reads who the managed Gateway runs as right now: status, organization and billing identity of one account generation.
import type { Entry } from "@opencode/schema/config"
import { Effect } from "effect"
import { organizationRequired, type Live } from "./anonymous"
import {
  failedStatus,
  failureCode,
  failureRetryAfter,
  snapshotStatus,
  type ManagedAccountController,
} from "./managed-helpers"

export function liveAccount(account: ManagedAccountController, entries: Effect.Effect<readonly Entry[]>) {
  const readStatus = Effect.tryPromise({
    try: (signal) => account.status(signal),
    catch: (error) => error,
  }).pipe(
    // A store or keyring failure must not hide the account mode: report its closed failure code in `uts` instead of
    // failing `authStatus`, and never echo the underlying message.
    Effect.catch((error) => Effect.succeed(failedStatus(failureCode(error), failureRetryAfter(error)))),
  )

  // The selected organization from the driver's store read; mints nothing and never fails a status read.
  const readOrganization: Effect.Effect<string | null> = account.organization
    ? Effect.tryPromise({ try: () => account.organization!(), catch: (error) => error }).pipe(
        Effect.orElseSucceed(() => null),
      )
    : Effect.succeed(null)
  // Status and organization from one account generation. The CLI driver answers both from a single atomic
  // snapshot; a driver without one (a test fake) is read with a version fence instead: a switch bumps the
  // account version, so when the version moved between the two reads the organization is read again rather
  // than pairing a stale selection with the new version (no TOCTOU snapshot).
  const readSnapshot = account.statusSnapshot
    ? Effect.tryPromise({ try: (signal) => account.statusSnapshot!(signal), catch: (error) => error }).pipe(
        Effect.catch((error) =>
          Effect.succeed({
            state: "failed" as const,
            reason: failureCode(error),
            organizationID: null,
            ...(failureRetryAfter(error) === undefined ? {} : { retryAfterSeconds: failureRetryAfter(error) }),
          }),
        ),
      )
    : undefined
  // `identity` is who inference bills. A driver without a snapshot identity (a test fake) falls back to the
  // version, which fences on every store write as before.
  const readAccount: Effect.Effect<Live> = Effect.gen(function* () {
    if (readSnapshot) {
      const snap = yield* readSnapshot
      return {
        status: snapshotStatus(snap),
        organizationID: snap.organizationID,
        identity: snap.state === "signed_in" ? (snap.identity ?? snap.version) : undefined,
        signedOut: snap.state === "signed_out" && snap.version === null,
      }
    }
    const unselected = (status: Live["status"]): Live => ({
      status,
      organizationID: null,
      identity: undefined,
      signedOut: status.state === "signed_out" && status.version === null,
    })
    const status = yield* readStatus
    if (status.state !== "signed_in" || status.version === undefined) return unselected(status)
    const organizationID = yield* readOrganization
    const again = yield* readStatus
    if (again.state !== "signed_in") return unselected(again)
    return {
      status: again,
      organizationID: again.version === status.version ? organizationID : yield* readOrganization,
      identity: again.version,
      signedOut: false,
    }
  })
  const readStatusWithOrg: Effect.Effect<Live> = Effect.gen(function* () {
    const live = yield* readAccount
    if (!live.signedOut) return live
    return { ...live, organizationRequired: organizationRequired(account, yield* entries) }
  })

  // The stored selection. Unlike the status it needs no profile, so it neither waits for one nor depends on it.
  const selectedOrganization: Effect.Effect<string | null, unknown> = account.verifiedOrganization
    ? Effect.tryPromise({ try: () => account.verifiedOrganization!(), catch: (error) => error })
    : readAccount.pipe(Effect.map((live) => live.organizationID))

  return { readStatus, readStatusWithOrg, selectedOrganization }
}
