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
  | "rate_limited"
  | "unavailable"

export const RECONNECT_ACCOUNT_MISMATCH = "account_mismatch" satisfies ReconnectReason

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
  rate_limited: true,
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
  expiresIn: number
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
}

/** What the flow reports to the view and how it publishes a committed account. */
export interface ReconnectHost {
  post(message: unknown): void
  /**
   * Publish the freshly committed account through the shared account reconcile; true when the account is
   * signed in when it settles (published here or already owned by a newer commit), false when a sign-out won.
   */
  commit(attemptID: string): Promise<boolean>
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
  cancel(attemptID?: string): void
  readonly busy: boolean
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

/** The CLI's reason code from whichever error shape the SDK wrapped. */
export function failureReason(error: unknown): ReconnectReason | undefined {
  if (!record(error)) return undefined
  const direct = error.reason
  if (typeof direct === "string" && direct in REASONS) return direct as ReconnectReason
  const cause = parsed(error.cause)
  if (!cause) return undefined
  const body = parsed(cause.body)
  if (!body) return undefined
  for (const candidate of [body.reason, record(body.data) ? body.data.reason : undefined]) {
    if (typeof candidate === "string" && candidate in REASONS) return candidate as ReconnectReason
  }
  return undefined
}

/** A bounded retry hint, only for a rate-limited answer. */
export function retryAfter(error: unknown): number | undefined {
  if (failureReason(error) !== "rate_limited" || !record(error)) return undefined
  const cause = parsed(error.cause)
  const body = cause ? parsed(cause.body) : undefined
  const data = body && record(body.data) ? body.data : undefined
  const seconds = data?.retryAfterSeconds ?? body?.retryAfterSeconds
  return typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= 600
    ? seconds
    : undefined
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
  // Only presence is read: never decode, inspect, or re-derive the legacy credential itself.
  const legacy = "legacyAccount" in status && status.legacyAccount === true
  const state = typeof uts === "object" && uts !== null && "state" in uts ? uts.state : undefined
  if (state === "signed_in") return "This account is already on the new Kilo sign-in. Nothing to reconnect."
  if (!legacy) return "This device has no legacy Kilo account to move to the new sign-in."
  if (state !== "signed_out" && state !== "failed") {
    return "A Kilo account operation is in progress. Try the reconnect again when it settles."
  }
  return undefined
}

const MISMATCH =
  "That Kilo account does not match the account saved on this device. Reconnect with the same account, or sign out first."

/** Confirm outcomes after which the CLI no longer holds the attempt, so exact Retry would only repeat them. */
const TERMINAL_CONFIRM: Partial<Record<ReconnectReason, true>> = {
  account_mismatch: true,
  cancelled: true,
  expired: true,
  invalid_request: true,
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

export function createReconnect(
  transport: ReconnectTransport,
  host: ReconnectHost,
  phase: ReconnectPhase = localPhase(),
): ReconnectFlow {
  /** The phase token of the flow that may still settle, confirm, or cancel. */
  let token = 0
  /** The attempt still able to settle or cancel. */
  let attemptID: string | undefined
  /** The held account awaiting approval, kept so an ambiguous confirm can show its exact chooser again. */
  let held: ReconnectCompletion | undefined
  let pending = false

  const settle = async (mine: number, exact: string) => {
    const current = () => phase.current(mine)
    let published: boolean
    try {
      published = await host.commit(exact)
    } catch (error) {
      if (!current()) return
      if (attemptID === exact) attemptID = undefined
      held = undefined
      phase.end(mine)
      host.post({ type: "deviceAuthFailed", error: getErrorMessage(error) || "Reconnect failed" })
      return
    }
    // A newer flow owns the card now: a settle that lands after it started must not wipe the attempt handle
    // (or held account) of the flow that replaced this one. The flow's own successful claim also ends its
    // phase token, so the phase alone cannot answer this; only a newer `token` can.
    if (mine !== token) return
    if (attemptID === exact) attemptID = undefined
    held = undefined
    // The enrollment is over either way: terminate the local card. A publication a sign-out superseded
    // settles as cancelled; one that settled signed in leaves the account to whichever surface owns it.
    host.post(published ? { type: "deviceAuthComplete" } : { type: "deviceAuthCancelled" })
  }

  async function run(): Promise<void> {
    const mine = phase.begin()
    token = mine
    attemptID = undefined
    held = undefined
    const current = () => phase.current(mine)
    pending = true
    try {
      const challenge = await transport.start()
      // A cancel (or a newer attempt) landed while start was on the wire. End the
      // exact attempt it named and publish nothing, so no card is left behind.
      if (!current()) {
        await transport.cancel(challenge.attemptID).catch(() => undefined)
        return
      }
      attemptID = challenge.attemptID
      phase.named(mine, challenge.attemptID)
      host.post({
        type: "deviceAuthStarted",
        kind: "reconnect",
        attemptID: challenge.attemptID,
        code: challenge.code,
        verificationUrl: challenge.verificationUrl,
        expiresIn: challenge.expiresIn,
      })
      const read = readCompletion(await transport.complete(challenge.attemptID))
      if (!current()) return
      if (read.kind !== "projection") {
        // An explicit reconnect never falls back to ordinary sign-in: a legacy `true` or a malformed
        // projection is a typed refusal, and the exact attempt is ended rather than published.
        attemptID = undefined
        phase.end(mine)
        await transport.cancel(challenge.attemptID).catch(() => undefined)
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
        held = read.completion
        host.post({
          type: "reconnectConfirmRequired",
          attemptID: challenge.attemptID,
          account: read.completion.account,
          displayName: read.completion.displayName,
        })
        return
      }
      await settle(mine, challenge.attemptID)
    } catch (error) {
      if (!current()) return
      attemptID = undefined
      phase.end(mine)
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
    } finally {
      if (phase.current(mine)) pending = false
    }
  }

  async function approve(exact: string): Promise<void> {
    // A stale chooser confirms nothing: only the exact attempt this flow still holds may be approved.
    if (exact !== attemptID) return
    const mine = token
    const current = () => phase.current(mine)
    pending = true
    try {
      await transport.confirm(exact)
      if (!current()) return
      await settle(mine, exact)
    } catch (error) {
      if (!current()) return
      const reason = failureReason(error)
      if (reason === RECONNECT_ACCOUNT_MISMATCH) {
        attemptID = undefined
        held = undefined
        phase.end(mine)
        host.post({ type: "deviceAuthFailed", reason, error: MISMATCH })
        return
      }
      if (reason !== undefined && TERMINAL_CONFIRM[reason]) {
        attemptID = undefined
        held = undefined
        phase.end(mine)
        host.post({
          type: "deviceAuthFailed",
          error: getErrorMessage(error) || "Reconnect failed",
          reason,
        })
        return
      }
      // Ambiguous: the confirm may not have reached the CLI, which still holds the grant for this exact
      // attempt. Keep the handle and show its chooser again so Retry confirms it and Cancel revokes it.
      host.post({
        type: "reconnectConfirmRequired",
        attemptID: exact,
        account: held?.account,
        displayName: held?.displayName,
        error: getErrorMessage(error) || "Reconnect failed",
      })
    } finally {
      if (phase.current(mine)) pending = false
    }
  }

  function cancel(named?: string): void {
    // A named attempt stale against this flow cancels nothing and posts nothing.
    if (named !== undefined && attemptID !== undefined && named !== attemptID) return
    // Supersede first, so a resolving start, callback, or confirm writes nothing.
    phase.end(token)
    pending = false
    const exact = attemptID
    attemptID = undefined
    held = undefined
    // Nothing to revoke before the CLI names an attempt; a resolving start cancels its own.
    if (exact !== undefined) void transport.cancel(exact).catch(() => undefined)
    host.post({ type: "deviceAuthCancelled" })
  }

  return {
    start: () => run(),
    confirm: (attemptID) => approve(attemptID),
    cancel,
    get busy() {
      return pending
    },
  }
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
      return {
        attemptID,
        verificationUrl: data.url,
        code: match ? match[1] : undefined,
        expiresIn: 600,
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
      await client.provider.oauth.confirmKilo({ directory: directory(), attemptID }, { throwOnError: true })
    },
    cancel: async (attemptID) => {
      await client.provider.oauth
        .cancelKilo({ directory: directory(), attemptID }, { throwOnError: true })
        .catch((error: unknown) => console.warn("[Kilo New] managed reconnect cancel failed:", error))
    },
  }
}
