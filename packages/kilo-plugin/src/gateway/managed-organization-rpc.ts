// The organization switch RPCs of the managed Gateway plugin (`organization.set`, `.start`, `.complete`, `.cancel`):
// one commit path that publishes a committed selection to peers and refreshes the catalog, and one error mapping
// that names the refusal so a client can act on it. Nothing here holds a credential.
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Integration } from "@opencode/schema/integration"
import type { ErrorFactory, HandlerError } from "@opencode/schema/rpc"
import { Effect, Option } from "effect"
import {
  failureCode,
  failureMessage,
  type ManagedAccountStatus,
  type ManagedSetOrganizationResult,
} from "./managed-helpers"

type Selection = (typeof KiloGatewayRpc.Definition)["methods"]["organization.set"]
/** `organization.set`, `.start` and `.complete` share one error map, so one factory type serves all three. */
type SelectionContext = { readonly error: ErrorFactory<Selection> }

const REASONS: Record<KiloGatewayRpc.OrganizationFailureReason, true> = {
  account_mismatch: true,
  browser_unavailable: true,
  denied: true,
  expired: true,
  rate_limited: true,
  account_busy: true,
  revocation_pending: true,
  unavailable: true,
}

const isReason = (code: string): code is KiloGatewayRpc.OrganizationFailureReason => Object.hasOwn(REASONS, code)

function reasonOf(error: unknown): KiloGatewayRpc.OrganizationFailureReason | undefined {
  const detail = typeof error === "object" && error !== null && "detail" in error ? error.detail : undefined
  if (detail === "browser_unavailable") return detail
  const code = failureCode(error)
  return isReason(code) ? code : undefined
}

/** One refusal of an organization switch: its fixed sentence, and the reason a client can act on when it has one. */
export function organizationError(context: SelectionContext, error: unknown): HandlerError<Selection> {
  const code = failureCode(error)
  const message = failureMessage(error)
  if (code === "not_available_in_this_mode") return context.error("not_available_in_this_mode", message)
  if (code === "inactive" || code === "reauthorize_required") return context.error("unauthorized", message)
  const reason = reasonOf(error)
  return reason === undefined ? context.error("failed", message) : context.error("failed", message, { reason })
}

type Live = { readonly status: ManagedAccountStatus; readonly organizationID: string | null }

export interface OrganizationCommitDeps<C, E, R> {
  /** The status and selected organization of one coherent account snapshot. */
  readonly live: Effect.Effect<Live, unknown>
  /** Publishes a committed selection to peers, other windows, and the account listeners. */
  readonly notify: (organizationID: string | null) => Effect.Effect<void>
  readonly refreshCatalog: () => Effect.Effect<C, E, R>
}

/**
 * Runs one driver call that may commit a selection, then publishes the commit and refreshes the catalog. `run`
 * returning `undefined` committed nothing yet (a pending challenge). `organizationID` is the requested target when
 * known; a call interrupted right after a durable commit still publishes it.
 */
export function commitOrganization<C, E, R>(
  deps: OrganizationCommitDeps<C, E, R>,
  input: { organizationID?: string | null; accountVersion?: string },
  context: SelectionContext,
  run: (signal: AbortSignal) => Promise<ManagedSetOrganizationResult | undefined>,
) {
  return Effect.gen(function* () {
    // The driver verifies the selection against the issuer context (locked organization, disabled personal
    // account, membership, managed policy) before publishing; a refusal leaves the current selection untouched.
    const baseline =
      input.accountVersion ??
      (yield* deps.live.pipe(
        Effect.option,
        Effect.map((before) =>
          Option.isSome(before) && before.value.status.state === "signed_in" ? before.value.status.version : undefined,
        ),
      ))
    const committedLate = Effect.gen(function* () {
      if (baseline === undefined) return
      const live = yield* deps.live.pipe(Effect.option)
      if (Option.isNone(live) || live.value.status.state !== "signed_in") return
      if (live.value.status.version === baseline) return
      if (input.organizationID !== undefined && live.value.organizationID !== input.organizationID) return
      yield* deps.notify(live.value.organizationID)
      yield* deps.refreshCatalog().pipe(Effect.timeoutOption("3 seconds"), Effect.ignore)
    })
    const outcome = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const done = yield* restore(Effect.tryPromise({ try: run, catch: (error) => error })).pipe(
          // If cancellation raced right after a durable commit, still publish the committed change.
          Effect.onInterrupt(() => committedLate),
          Effect.mapError((error) => organizationError(context, error)),
        )
        if (done === undefined) return undefined
        // The selection committed durably even when retiring the previous policy grant is still pending:
        // consumers move to the new organization first, and only then is the pending revocation surfaced.
        yield* deps.notify(done.organization)
        return { settled: done, current: yield* restore(deps.refreshCatalog()) }
      }),
    )
    if (outcome === undefined) return
    if (outcome.settled.revocationPending === true)
      return yield* Effect.fail(
        context.error("failed", Integration.ManagedFailureMessage.revocation_pending, {
          committed: true,
          accountVersion: outcome.settled.accountVersion,
        }),
      )
    const current: unknown = outcome.current
    if (typeof current === "object" && current !== null && "failure" in current)
      return yield* Effect.fail(
        context.error("failed", "Organization selected, but its model catalog is unavailable", {
          committed: true,
          accountVersion: outcome.settled.accountVersion,
        }),
      )
  })
}
