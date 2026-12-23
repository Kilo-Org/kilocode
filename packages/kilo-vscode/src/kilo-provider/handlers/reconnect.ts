/**
 * "Reconnect Kilo": move an existing account onto the CLI-managed (UTS) sign-in
 * without switching accounts.
 *
 * The CLI owns enrollment. This host layer owns only the terminal state machine:
 * one action, an exact attempt correlation for cancel, a post-profile
 * confirmation when the CLI could not verify a prior identity, and a failed
 * state for a mismatch. A cancel or a newer attempt supersedes every late
 * answer, so a callback that arrives after either can never publish an account.
 */

import type { KiloClient } from "@kilocode/sdk/v2/client"
import { getErrorMessage } from "../../kilo-provider-utils"
import type { AccountPhaseSnapshot } from "../account-generation"

/** The CLI's closed failure set for reconnect, plus the host's generic fallback. */
export type ReconnectReason =
  | "account_mismatch"
  | "already_signed_in"
  | "account_busy"
  | "cancelled"
  | "denied"
  | "expired"
  | "inactive"
  | "invalid_request"
  | "revocation_pending"
  | "store_unavailable"
  | "sign_in_in_progress"
  | "not_available_in_this_mode"
  | "organization_access_blocked"
  | "rate_limited"
  | "reconnect_required"
  | "unavailable"

const RECONNECT_ACCOUNT_MISMATCH = "account_mismatch" satisfies ReconnectReason

const REASONS: Record<ReconnectReason, true> = {
  account_mismatch: true,
  already_signed_in: true,
  account_busy: true,
  cancelled: true,
  denied: true,
  expired: true,
  inactive: true,
  invalid_request: true,
  revocation_pending: true,
  store_unavailable: true,
  sign_in_in_progress: true,
  not_available_in_this_mode: true,
  organization_access_blocked: true,
  rate_limited: true,
  reconnect_required: true,
  unavailable: true,
}

/** The issuer-verified account the CLI shows when no prior identity was known. Never credential material. */
export interface ReconnectAccount {
  email: string
  name?: string
}

/** The callback projection: the settled account, and whether it still needs explicit approval. */
export interface ReconnectCompletion {
  displayName?: string
  account?: ReconnectAccount
  confirmationRequired: boolean
}

/** The challenge the CLI names for one enrollment attempt. An explicit reconnect always has an attempt. */
export interface ReconnectChallenge {
  /** The managed attempt to complete, confirm, or cancel. */
  attemptID: string
  verificationUrl: string
  code?: string
  expiresAt: number
}

/**
 * The CLI enrollment surface this flow drives. The CLI holds the fresh grant
 * between `complete` and `confirm`; a cancel in that window revokes it.
 */
export interface ReconnectTransport {
  start(): Promise<ReconnectChallenge>
  /** Resolve the callback to its projection; a legacy CLI answers `true`. */
  complete(attemptID: string): Promise<unknown>
  /** Approve the held grant for this exact attempt. */
  confirm(attemptID: string): Promise<void>
  cancel(attemptID: string): Promise<void>
  /** The CLI's current account status; the managed `uts` block carries the active record version. */
  status(): Promise<unknown>
}

/** What the flow reports to the view and how it publishes a committed account. */
export interface ReconnectHost {
  post(message: unknown): void
  refreshAvailability?(): void
  /** Re-read CLI truth after a lost reply or a cancel that could have lost to a commit. */
  reconcile?(gate?: Promise<void>): void
  /**
   * Publish the freshly committed account through the shared account reconcile, tied to the exact CLI
   * account version proved for this attempt. Report whether it published, was superseded, or failed.
   */
  commit(
    attemptID: string,
    accountVersion: string,
    accountEmail: string | undefined,
    basis: AccountPhaseSnapshot | undefined,
    ownsFlow: () => boolean,
  ): Promise<"published" | "cancelled" | "failed">
}

/**
 * The account phase a reconnect flow runs inside: beginning a flow supersedes earlier publications, and
 * only answers still current under its token may publish. The host supplies the shared account phase;
 * tests may run on the local default with the same semantics.
 */
export interface ReconnectPhase {
  begin(): number
  current(token: number): boolean
  named(token: number, attemptID: string): void
  end(token: number): void
  /** The account phase as it stands, so a publication can claim only from the state its proof began on. */
  basis?(): AccountPhaseSnapshot
}

export interface ReconnectFlow {
  /** Start one reconnect. A previous flow is superseded; only the latest may publish. */
  start(): Promise<void>
  /** Approve the account the CLI verified for exactly this attempt; a stale chooser confirms nothing. */
  confirm(attemptID: string): Promise<void>
  /**
   * End the exact attempt named, or the current flow when none is named, and silence every late answer.
   * A named attempt stale against the current flow cancels nothing.
   */
  cancel(attemptID?: string): boolean
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object"
}

function parsed(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      const result: unknown = JSON.parse(value)
      return record(result) ? result : undefined
    } catch {
      return undefined
    }
  }
  return record(value) ? value : undefined
}

/** What one callback body means: the legacy literal `true`, a projection, or something malformed. */
export type CompletionRead =
  | { kind: "legacy" }
  | { kind: "projection"; completion: ReconnectCompletion }
  | { kind: "unreadable" }

/**
 * Read a callback body without ever treating a non-literal value as the legacy
 * `true`: only the JSON literal `true` selects the legacy path. A projection
 * that claims `confirmationRequired` but omits the account it would show is
 * refused rather than guessed at.
 */
export function readCompletion(value: unknown): CompletionRead {
  if (value === true) return { kind: "legacy" }
  const body = parsed(value)
  if (!body) return { kind: "unreadable" }
  const displayName = typeof body.displayName === "string" ? body.displayName : undefined
  const account = parsed(body.account)
  const email = account && typeof account.email === "string" ? account.email : undefined
  const name = account && typeof account.name === "string" ? account.name : undefined
  const confirmationRequired = body.confirmationRequired === true
  // A held confirmation must carry the account it asks the user to approve.
  if (confirmationRequired && email === undefined) return { kind: "unreadable" }
  if (email === undefined && displayName === undefined) return { kind: "unreadable" }
  return {
    kind: "projection",
    completion: {
      ...(displayName === undefined ? {} : { displayName }),
      ...(email === undefined ? {} : { account: { email, ...(name === undefined ? {} : { name }) } }),
      confirmationRequired,
    },
  }
}

/** The CLI's reason code from whichever error shape the SDK wrapped, including a top-level `{ error }` envelope. */
export function failureReason(error: unknown): ReconnectReason | undefined {
  if (!record(error)) return undefined
  const direct = error.reason ?? error.error
  if (typeof direct === "string" && direct in REASONS) return direct as ReconnectReason
  const cause = parsed(error.cause)
  if (!cause) return undefined
  const body = parsed(cause.body)
  if (!body) return undefined
  for (const candidate of [body.reason, body.error, record(body.data) ? body.data.reason : undefined]) {
    if (typeof candidate === "string" && candidate in REASONS) return candidate as ReconnectReason
  }
  return undefined
}

/** A bounded retry hint, only for a rate-limited answer. */
function retryAfter(error: unknown): number | undefined {
  if (failureReason(error) !== "rate_limited" || !record(error)) return undefined
  const cause = parsed(error.cause)
  const body = cause ? parsed(cause.body) : undefined
  const data = body && record(body.data) ? body.data : undefined
  const seconds = data?.retryAfterSeconds ?? body?.retryAfterSeconds
  return typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= 600
    ? seconds
    : undefined
}

/** An authoritative status that proves enrollment and cancellation are no longer in flight. */
export function managedEnrollmentSettled(status: unknown): boolean {
  if (!record(status) || !record(status.uts)) return false
  const { state, reason, version } = status.uts
  if (state === "signed_in" || state === "signed_out") return true
  if (state !== "failed") return false
  // An unavailable read (including the CLI's fallback) or a concurrent operation proves nothing.
  return (
    reason === "cancelled" ||
    reason === "denied" ||
    reason === "expired" ||
    reason === "inactive" ||
    reason === "account_mismatch" ||
    reason === "invalid_request" ||
    reason === "organization_access_blocked" ||
    (reason === "unavailable" && version === null) ||
    reason === "rate_limited"
  )
}

/**
 * Why this CLI/account must not start a reconnect, or `undefined` when it may.
 * A CLI without the managed surface would fall back to an ordinary sign-in, and
 * an already-managed account is where it belongs.
 */
export function reconnectRefusal(status: unknown): string | undefined {
  if (status === null || typeof status !== "object") {
    return "This Kilo version cannot move an account to the new sign-in. Update Kilo and try again."
  }
  const uts = "uts" in status ? status.uts : undefined
  if (uts === undefined) {
    return "This Kilo version cannot move an account to the new sign-in. Update Kilo and try again."
  }
  const state = typeof uts === "object" && uts !== null && "state" in uts ? uts.state : undefined
  if (state === "signed_in") return "This account is already on the new Kilo sign-in. Nothing to reconnect."
  // Reconnect re-enrolls the same account so a device can pick up newer scopes; any settled
  // signed-out or failed state may start it, and an in-flight operation may not.
  if (!managedEnrollmentSettled(status)) {
    return "A Kilo account operation is in progress. Try the reconnect again when it settles."
  }
  return undefined
}

const MISMATCH =
  "That Kilo account does not match the account saved on this device. Reconnect with the same account, or sign out first."

/** Bound short RPCs separately from the interactive device-code window. */
const BOUND_MS = 20_000
const MAX_CHALLENGE_MS = 600_000

/** A CLI call that did not answer in time: an unknown outcome, never a definitive refusal. */
class CliTimeout extends Error {
  constructor() {
    super("The Kilo CLI did not answer in time")
    this.name = "CliTimeout"
  }
}

async function bound<T>(work: Promise<T>, milliseconds = BOUND_MS): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>()
  const timer = setTimeout(() => reject(new CliTimeout()), milliseconds)
  try {
    return await Promise.race([work, promise])
  } finally {
    clearTimeout(timer)
  }
}

/** Typed outcomes after which the CLI no longer holds the attempt, so exact Retry cannot succeed. */
function definitive(reason: ReconnectReason | undefined) {
  return reason === "expired" || reason === "cancelled" || reason === "invalid_request"
}

/** The phase semantics of the shared account generation, for a flow with no host phase supplied. */
function localPhase(): ReconnectPhase {
  let generation = 0
  let attemptID: string | undefined
  return {
    begin: () => ++generation,
    current: (token) => token === generation,
    named: (token, named) => {
      if (token === generation) attemptID = named
    },
    end: (token) => {
      if (token !== generation) return
      attemptID = undefined
      generation++
    },
  }
}

type ReconnectHold = { token: number; attemptID: string; completion: ReconnectCompletion }
type ReconnectStep =
  | { kind: "idle" }
  | { kind: "authorizing"; token: number }
  | { kind: "polling" | "proving" | "publishing"; token: number; attemptID: string }
  | (ReconnectHold & { kind: "held" | "confirming" })

export function createReconnect(
  transport: ReconnectTransport,
  host: ReconnectHost,
  phase: ReconnectPhase = localPhase(),
): ReconnectFlow {
  let step: ReconnectStep = { kind: "idle" }
  const owns = (token: number) => step.kind !== "idle" && step.token === token

  /**
   * The CLI's current account version while a managed grant is active, or undefined when unknown. The v1
   * status carries it explicitly; it is the one stable token the publish gate can compare against.
   */
  const statusVersion = async () => {
    const status = await transport.status().catch(() => undefined)
    const record = status !== null && typeof status === "object" ? status : undefined
    const uts =
      record && "uts" in record && typeof record.uts === "object" && record.uts !== null ? record.uts : undefined
    const version = uts && "version" in uts ? uts.version : undefined
    return uts && "state" in uts && uts.state === "signed_in" && typeof version === "string" ? version : undefined
  }

  /**
   * Prove this exact attempt owns what the CLI would publish now: read the active account version ONCE, replay
   * the exact callback, and hand that same token to the publish gate, which requires the profile it reads to
   * carry it (and the approved identity to match). The token is never refreshed between proof and publish, so
   * a replacement after the read fails the gate instead of publishing the wrong account.
   */
  const owned = async (exact: string, current: () => boolean): Promise<string | undefined> => {
    const version = await bound(statusVersion())
    if (!current() || version === undefined) return undefined
    const read = readCompletion(await bound(transport.complete(exact).catch(() => undefined)))
    if (read.kind !== "projection" || read.completion.confirmationRequired) return undefined
    return version
  }

  const retire = (mine: number) => {
    step = { kind: "idle" }
    phase.end(mine)
  }

  const revoke = (exact: string) => transport.cancel(exact).catch(() => undefined)

  const refreshAfterRevoke = async (settled: Promise<void>) => {
    await settled
    if (step.kind === "idle") host.refreshAvailability?.()
  }

  const settleCancelled = (mine: number, exact: string | undefined, reconcile = false) => {
    retire(mine)
    if (exact !== undefined) {
      const settled = revoke(exact)
      if (reconcile) host.reconcile?.(settled)
      void refreshAfterRevoke(settled)
    }
    host.post({ type: "deviceAuthCancelled" })
  }

  // Shared account ownership and local card ownership are distinct. A superseded
  // phase cannot act on its grant, but the card it still owns must leave the spinner.
  const ownsPhase = (mine: number) => {
    if (!owns(mine)) return false
    if (phase.current(mine)) return true
    settleCancelled(mine, "attemptID" in step ? step.attemptID : undefined)
    return false
  }

  const initialCallback = async (challenge: ReconnectChallenge, current: () => boolean) => {
    const complete = async () => {
      const remaining = challenge.expiresAt - Date.now()
      if (remaining <= 0) throw new CliTimeout()
      const value = await bound(transport.complete(challenge.attemptID), remaining)
      if (challenge.expiresAt <= Date.now()) throw new CliTimeout()
      return value
    }
    try {
      return await complete()
    } catch (error) {
      // A lost answer can leave a verified account held for this ID. Recover the
      // exact answer (including a chooser), never start another enrollment here.
      const reason = failureReason(error)
      if (error instanceof CliTimeout || (reason !== undefined && reason !== "unavailable") || !current()) throw error
      return complete()
    }
  }

  async function authorize() {
    const request = transport.start()
    try {
      return await bound(request)
    } catch (error) {
      if (error instanceof CliTimeout) {
        // A late authorize response can still name an attempt the CLI started before the timeout.
        void request.then(
          (challenge) => refreshAfterRevoke(revoke(challenge.attemptID)),
          () => undefined,
        )
      }
      throw error
    }
  }

  const settle = async (mine: number, exact: string, basis: AccountPhaseSnapshot | undefined, email?: string) => {
    const ownsFlow = () => owns(mine)
    let outcome: "published" | "cancelled" | "failed"
    try {
      const current = () => ownsPhase(mine)
      if (!current()) return
      step = { kind: "proving", token: mine, attemptID: exact }
      const version = await owned(exact, current)
      if (!current()) return
      if (version === undefined) {
        // A failed status read, a lost replay, or an unreadable reply is an unknown outcome, not proof of a
        // different account. Reconcile CLI truth and let the user retry without switching accounts.
        retire(mine)
        host.post({
          type: "deviceAuthFailed",
          reason: "unavailable",
          error: "The Kilo CLI could not confirm the account yet. Try the reconnect again.",
        })
        host.reconcile?.()
        return
      }
      step = { kind: "publishing", token: mine, attemptID: exact }
      outcome = await host.commit(exact, version, email, basis, ownsFlow)
    } catch (error) {
      if (!ownsFlow() || (step.kind !== "publishing" && !ownsPhase(mine))) return
      retire(mine)
      host.post({ type: "deviceAuthFailed", error: getErrorMessage(error) || "Reconnect failed" })
      host.reconcile?.()
      return
    }
    if (!ownsFlow()) return
    retire(mine)
    host.post(
      outcome === "published"
        ? { type: "deviceAuthComplete" }
        : outcome === "cancelled"
          ? { type: "deviceAuthCancelled" }
          : { type: "deviceAuthFailed", error: "The Kilo account changed while it was being published. Try again." },
    )
    if (outcome === "cancelled") host.refreshAvailability?.()
  }

  async function run(): Promise<void> {
    const previous = step
    const mine = phase.begin()
    step = { kind: "authorizing", token: mine }
    if ("attemptID" in previous) void revoke(previous.attemptID)
    const current = () => ownsPhase(mine)
    try {
      const challenge = await authorize()
      if (!owns(mine)) {
        await refreshAfterRevoke(revoke(challenge.attemptID))
        return
      }
      step = { kind: "polling", token: mine, attemptID: challenge.attemptID }
      if (!current()) return
      const remaining = challenge.expiresAt - Date.now()
      if (remaining <= 0) throw new CliTimeout()
      phase.named(mine, challenge.attemptID)
      host.post({
        type: "deviceAuthStarted",
        kind: "reconnect",
        attemptID: challenge.attemptID,
        code: challenge.code,
        verificationUrl: challenge.verificationUrl,
        expiresIn: Math.ceil(remaining / 1_000),
      })
      const basis = phase.basis?.()
      const read = readCompletion(await initialCallback(challenge, current))
      if (!current()) return
      if (read.kind !== "projection") {
        // An explicit reconnect never falls back to ordinary sign-in: a legacy `true` or a malformed
        // projection is a typed refusal, and the exact attempt is ended rather than published.
        await revoke(challenge.attemptID)
        if (!current()) return
        retire(mine)
        host.post({
          type: "deviceAuthFailed",
          reason: "not_available_in_this_mode",
          error:
            read.kind === "legacy"
              ? "This Kilo version cannot move an account to the new sign-in. Update Kilo and try again."
              : "The Kilo CLI returned an incomplete reconnect confirmation. Update Kilo and try again.",
        })
        return
      }
      if (read.completion.confirmationRequired) {
        // The CLI verified no prior identity and holds the fresh grant. The user
        // must approve the account it shows before anything is published.
        step = { kind: "held", token: mine, attemptID: challenge.attemptID, completion: read.completion }
        host.post({
          type: "reconnectConfirmRequired",
          attemptID: challenge.attemptID,
          account: read.completion.account,
          displayName: read.completion.displayName,
        })
        return
      }
      await settle(mine, challenge.attemptID, basis)
    } catch (error) {
      if (!current()) return
      const reason = failureReason(error)
      const cleanup =
        "attemptID" in step && (reason === undefined || reason === "unavailable") ? revoke(step.attemptID) : undefined
      retire(mine)
      postStartFailure(error)
      if (cleanup !== undefined) {
        host.reconcile?.(cleanup)
        void refreshAfterRevoke(cleanup)
      }
    }
  }

  function postStartFailure(error: unknown) {
    const reason = failureReason(error)
    if (reason === RECONNECT_ACCOUNT_MISMATCH) {
      host.post({ type: "deviceAuthFailed", reason, error: MISMATCH })
      return
    }
    const seconds = retryAfter(error)
    if (seconds !== undefined) {
      host.post({ type: "deviceAuthFailed", retryAfterSeconds: seconds, ...(reason ? { reason } : {}) })
      return
    }
    host.post({
      type: "deviceAuthFailed",
      error: getErrorMessage(error) || "Reconnect failed",
      ...(reason ? { reason } : {}),
    })
  }

  /** Resolve a failed confirm: definitive answers end the flow, ambiguous ones replay the exact callback. */
  async function reconcileConfirm(hold: ReconnectHold, basis: AccountPhaseSnapshot | undefined, error: unknown) {
    const { token: mine, attemptID: exact, completion } = hold
    const current = () => ownsPhase(mine)
    const end = (reason?: ReconnectReason) => {
      retire(mine)
      host.post(
        reason === RECONNECT_ACCOUNT_MISMATCH
          ? { type: "deviceAuthFailed", reason, error: MISMATCH }
          : {
              type: "deviceAuthFailed",
              error: getErrorMessage(error) || "Reconnect failed",
              ...(reason ? { reason } : {}),
            },
      )
    }
    const keepChooser = (message: string) => {
      step = { ...hold, kind: "held" }
      host.post({
        type: "reconnectConfirmRequired",
        attemptID: exact,
        account: completion.account,
        displayName: completion.displayName,
        error: message,
      })
    }
    const reason = failureReason(error)
    // Typed refusals are definitive: the CLI no longer holds the attempt.
    if (reason === RECONNECT_ACCOUNT_MISMATCH || definitive(reason)) {
      end(reason)
      return
    }
    // A timeout is an unknown outcome, not a refusal: keep the exact attempt confirmable and cancellable.
    if (error instanceof CliTimeout) {
      keepChooser(getErrorMessage(error))
      return
    }
    // The replay's own answer decides: a typed terminal refusal ends the flow, a timeout or transport
    // failure stays ambiguous, and only a produced body is read as a projection.
    const replayed = await bound(transport.complete(exact)).then(
      (value) => ({ ok: true as const, value }),
      (failure: unknown) => ({ ok: false as const, failure }),
    )
    if (!current()) return
    if (!replayed.ok) {
      const terminal = failureReason(replayed.failure)
      if (definitive(terminal)) return end(terminal)
      keepChooser(getErrorMessage(replayed.failure) || getErrorMessage(error) || "Reconnect failed")
      return
    }
    const replay = readCompletion(replayed.value)
    if (replay.kind === "projection" && !replay.completion.confirmationRequired) {
      await settle(mine, exact, basis, completion.account?.email)
      return
    }
    if (replay.kind === "projection" || replay.kind === "unreadable") {
      // The attempt is still held (or its state is unknown): keep it exact so Retry confirms it and
      // Cancel revokes it, re-offering the same chooser with the failure.
      keepChooser(getErrorMessage(error) || "Reconnect failed")
      return
    }
    end(reason === undefined ? "not_available_in_this_mode" : reason)
  }

  async function approve(exact: string): Promise<void> {
    const hold = step
    if (hold.kind !== "held" || hold.attemptID !== exact || !ownsPhase(hold.token)) return
    const { token: mine, completion } = hold
    const basis = phase.basis?.()
    step = { ...hold, kind: "confirming" }
    try {
      await bound(transport.confirm(exact))
      if (!ownsPhase(mine)) return
      await settle(mine, exact, basis, completion.account?.email)
    } catch (error) {
      if (!ownsPhase(mine)) return
      await reconcileConfirm(hold, basis, error)
    }
  }

  function cancel(named?: string): boolean {
    if (step.kind === "idle") return false
    const exact = "attemptID" in step ? step.attemptID : undefined
    if (named !== undefined && named !== exact) return false
    settleCancelled(step.token, exact, true)
    return true
  }

  return { start: run, confirm: approve, cancel }
}

/** A typed refusal for a CLI that answered an explicit reconnect without naming a managed attempt. */
function noAttempt() {
  return new Error("This Kilo version cannot move an account to the new sign-in. Update Kilo and try again.", {
    cause: { status: 409, body: { name: "BadRequest", data: { reason: "not_available_in_this_mode" } } },
  })
}

/**
 * The managed CLI enrollment routes. The callback's projection is read from the
 * response body; `confirm` is the CLI's explicit approval step for a held grant.
 */
export function cliReconnect(client: KiloClient, directory: () => string): ReconnectTransport {
  return {
    start: async () => {
      const { data } = await client.provider.oauth.authorize(
        { providerID: "kilo", method: 0, directory: directory(), flow: "device", reconnect: true },
        { throwOnError: true },
      )
      const attemptID = data && "attemptID" in data && typeof data.attemptID === "string" ? data.attemptID : undefined
      // An explicit reconnect with no managed attempt is an ordinary enrollment in disguise: refuse it
      // before any callback can select the legacy path.
      if (!data || attemptID === undefined) throw noAttempt()
      const match = data.instructions?.match(/code:\s*(\S+)/i)
      const now = Date.now()
      const deadline = data.expiresAt
      return {
        attemptID,
        verificationUrl: data.url,
        code: match ? match[1] : undefined,
        expiresAt:
          deadline === undefined
            ? now + MAX_CHALLENGE_MS
            : typeof deadline === "number" && Number.isFinite(deadline)
              ? Math.min(deadline, now + MAX_CHALLENGE_MS)
              : now,
      }
    },
    complete: async (attemptID) => {
      const { data } = await client.provider.oauth.callback(
        { providerID: "kilo", method: 0, directory: directory(), attemptID },
        { throwOnError: true },
      )
      return data
    },
    confirm: async (attemptID) => {
      await client.provider.oauth.confirmKilo({ attemptID }, { throwOnError: true })
    },
    cancel: async (attemptID) => {
      await client.provider.oauth.cancelKilo({ directory: directory(), attemptID }, { throwOnError: true })
    },
    status: async () => {
      const { data } = await client.kilo.authStatus(undefined, { throwOnError: true })
      return data
    },
  }
}
