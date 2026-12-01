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

/** The challenge the CLI names for one enrollment attempt. */
export interface ReconnectChallenge {
  /** The managed attempt to complete, confirm, or cancel. Legacy enrollments have none. */
  attemptID?: string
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
  complete(attemptID: string | undefined): Promise<unknown>
  /** Approve the held grant for this exact attempt. */
  confirm(attemptID: string): Promise<void>
  cancel(attemptID: string | undefined): Promise<void>
}

/** What the flow reports to the view and how it publishes a committed account. */
export interface ReconnectHost {
  post(message: unknown): void
  /** Publish the freshly committed account to every surface; false when a newer commit or sign-out superseded it. */
  commit(): Promise<boolean>
}

export interface ReconnectFlow {
  /** Start one reconnect. A previous flow is superseded; only the latest may publish. */
  start(): Promise<void>
  /** Approve the account the CLI verified for the held attempt. */
  confirm(): Promise<void>
  /** End the exact attempt this flow named and silence every late answer. */
  cancel(): void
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

export function createReconnect(transport: ReconnectTransport, host: ReconnectHost): ReconnectFlow {
  let generation = 0
  /** The attempt still able to settle or cancel. */
  let attemptID: string | undefined
  let pending = false

  const settle = async (mine: number) => {
    const current = () => mine === generation
    try {
      await host.commit()
    } catch (error) {
      if (!current()) return
      attemptID = undefined
      host.post({ type: "deviceAuthFailed", error: getErrorMessage(error) || "Reconnect failed" })
      return
    }
    attemptID = undefined
    if (!current()) return
    // The enrollment is over either way: terminate the local card. A superseded publication leaves the
    // account to the surface that owns it now.
    host.post({ type: "deviceAuthComplete" })
  }

  async function run(): Promise<void> {
    const mine = ++generation
    const current = () => mine === generation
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
      host.post({
        type: "deviceAuthStarted",
        kind: "reconnect",
        code: challenge.code,
        verificationUrl: challenge.verificationUrl,
        expiresIn: challenge.expiresIn,
      })
      const read = readCompletion(await transport.complete(challenge.attemptID))
      if (!current()) return
      if (read.kind === "unreadable") {
        attemptID = undefined
        host.post({
          type: "deviceAuthFailed",
          error: "The Kilo CLI returned an incomplete reconnect confirmation. Update Kilo and try again.",
        })
        return
      }
      const completion = read.kind === "projection" ? read.completion : undefined
      if (completion?.confirmationRequired) {
        // The CLI verified no prior identity and holds the fresh grant. The user
        // must approve the account it shows before anything is published.
        host.post({
          type: "reconnectConfirmRequired",
          account: completion.account,
          displayName: completion.displayName,
        })
        return
      }
      await settle(mine)
    } catch (error) {
      if (!current()) return
      attemptID = undefined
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
      if (mine === generation) pending = false
    }
  }

  async function approve(): Promise<void> {
    const exact = attemptID
    if (exact === undefined) return
    const mine = generation
    const current = () => mine === generation
    pending = true
    try {
      await transport.confirm(exact)
      if (!current()) return
      await settle(mine)
    } catch (error) {
      if (!current()) return
      attemptID = undefined
      const reason = failureReason(error)
      if (reason === RECONNECT_ACCOUNT_MISMATCH) {
        host.post({ type: "deviceAuthFailed", reason, error: MISMATCH })
        return
      }
      host.post({
        type: "deviceAuthFailed",
        error: getErrorMessage(error) || "Reconnect failed",
        ...(reason ? { reason } : {}),
      })
    } finally {
      if (mine === generation) pending = false
    }
  }

  function cancel(): void {
    // Supersede first, so a resolving start, callback, or confirm writes nothing.
    generation++
    pending = false
    const exact = attemptID
    attemptID = undefined
    // Nothing to revoke before the CLI names an attempt; a resolving start cancels its own.
    if (exact !== undefined) void transport.cancel(exact).catch(() => undefined)
    host.post({ type: "deviceAuthCancelled" })
  }

  return {
    start: () => run(),
    confirm: () => approve(),
    cancel,
    get busy() {
      return pending
    },
  }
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
      if (!data) throw new Error("The Kilo CLI did not return a sign-in challenge")
      const match = data.instructions?.match(/code:\s*(\S+)/i)
      return {
        attemptID: "attemptID" in data && typeof data.attemptID === "string" ? data.attemptID : undefined,
        verificationUrl: data.url,
        code: match ? match[1] : undefined,
        expiresIn: 600,
      }
    },
    complete: async (attemptID) => {
      const { data } = await client.provider.oauth.callback(
        { providerID: "kilo", method: 0, directory: directory(), ...(attemptID === undefined ? {} : { attemptID }) },
        { throwOnError: true },
      )
      return data
    },
    confirm: async (attemptID) => {
      await client.provider.oauth.confirmKilo({ directory: directory(), attemptID }, { throwOnError: true })
    },
    cancel: async (attemptID) => {
      if (attemptID === undefined) return
      await client.provider.oauth
        .cancelKilo({ directory: directory(), attemptID }, { throwOnError: true })
        .catch((error: unknown) => console.warn("[Kilo New] managed reconnect cancel failed:", error))
    },
  }
}
