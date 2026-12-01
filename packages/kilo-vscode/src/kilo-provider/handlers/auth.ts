/**
 * Authentication handlers — extracted from KiloProvider.
 *
 * Manages login (device auth flow), logout, organization switching,
 * and profile refresh. No vscode dependency.
 */

import type { KiloClient } from "@kilocode/sdk/v2/client"
import { getErrorMessage } from "../../kilo-provider-utils"
import type { DeviceAuthFailedMessage } from "../../../webview-ui/src/types/messages"
import type { ProfileData } from "../../../webview-ui/src/types/messages/profile"
import type { AccountPhase } from "../account-generation"

export interface AuthContext {
  readonly client: KiloClient | null
  postMessage(msg: unknown): void
  getWorkspaceDirectory(): string
  disposeGlobal(canPublishProfile?: () => boolean): Promise<void>
  invalidateProviderUsage(): void
  invalidateProviders(): void
  fetchAndSendProviders(): Promise<void>
  fetchAndSendAgents(): Promise<void>
  fetchAndSendSpeechToTextModels(): Promise<void>
  /**
   * The managed enrollment attempt the CLI returned for this sign-in, or `undefined`
   * for the legacy flow. The host needs it to name the exact attempt when cancelling.
   */
  setManagedAttempt?(attemptID: string | undefined): void
  /** End the exact managed attempt, even when it arrived after the user cancelled. */
  cancelManagedAttempt?(attemptID: string): Promise<void>
  /** Forget the stored attempt only when it is still the one this flow named. */
  clearManagedAttempt?(attemptID: string | undefined): void
  /**
   * The account generation that a sign-out or a newer commit supersedes. A publication is only owed while the
   * generation it claimed is still the newest one, so an answer for an earlier account cannot replace a newer one.
   */
  accountGeneration?(): number
  /** Claim the account for a commit; the returned generation owns its publications. */
  claimAccount?(): number
  /** True while `generation` still owns the account. */
  accountCurrent?(generation: number): boolean
  /** The shared account phase: signed in, signed out, or a sign-out still in flight. */
  accountPhase?(): AccountPhase
  /** The count of completed sign-outs: a change during the enrollment means a sign-out interrupted it. */
  signedOutCount?(): number
  /** Start recording a sign-out request; the serial orders its outcome against what follows. */
  beginSignOut?(): number
  /** Record a sign-out's account mutation where the CLI confirmed it, before the host cleanup that follows. */
  completeSignOut?(serial: number, gone: boolean): void
  /** Wait until no sign-out is in flight, so a decision keys on the confirmed account state. */
  awaitSignOuts?(): Promise<void>
  /** Publish a profile message to every surface, not only the panel that asked. */
  broadcastProfile?(msg: unknown): void
}

/**
 * Handle login via the provider OAuth device-auth flow.
 * Sends device auth messages so the webview can display QR code, code, and timer.
 *
 * @param attempt - The current login attempt counter value (pre-incremented by caller).
 * @param getAttempt - Returns the latest attempt counter (may have changed if user cancelled).
 */
export async function handleLogin(ctx: AuthContext, attempt: number, getAttempt: () => number): Promise<void> {
  const client = ctx.client
  if (!client) return

  console.log("[Kilo New] KiloProvider: 🔐 Starting login flow...")
  // The generation this sign-in starts from; a sign-out or a newer commit supersedes any publication it makes.
  const start = ctx.accountGeneration?.() ?? 0
  // A sign-out that completes while this enrollment is in flight owns the account; one before it does not.
  const signOuts = ctx.signedOutCount?.() ?? 0
  // Set once the callback commits: the failure path then belongs to this commit's generation, not the older one.
  let claimed: number | undefined

  try {
    const dir = ctx.getWorkspaceDirectory()

    // Step 1: Initiate OAuth authorization
    const { data: auth } = await client.provider.oauth.authorize(
      { providerID: "kilo", method: 0, directory: dir },
      { throwOnError: true },
    )
    console.log("[Kilo New] KiloProvider: 🔐 Got auth URL:", auth.url)

    // The managed CLI names its enrollment attempt; the legacy flow has no such field.
    const attemptID = "attemptID" in auth && typeof auth.attemptID === "string" ? auth.attemptID : undefined
    // A cancel that landed while authorize was in flight must not publish a challenge:
    // end the exact managed attempt it named and stop.
    if (attempt !== getAttempt()) {
      if (attemptID !== undefined) await ctx.cancelManagedAttempt?.(attemptID)
      return
    }
    ctx.setManagedAttempt?.(attemptID)

    // Parse code from instructions (format: "Open URL and enter code: ABCD-1234")
    const match = auth.instructions?.match(/code:\s*(\S+)/i)
    const code = match ? match[1] : undefined

    // Send device auth details to webview
    ctx.postMessage({
      type: "deviceAuthStarted",
      code,
      verificationUrl: auth.url,
      expiresIn: 600, // the Kilo backend expires device codes after 10 minutes
    })

    // Step 2: Wait for callback (blocks until polling completes)
    const settlement = { providerID: "kilo", method: 0, directory: dir }
    try {
      await client.provider.oauth.callback(attemptID === undefined ? settlement : { ...settlement, attemptID }, {
        throwOnError: true,
      })
    } finally {
      ctx.clearManagedAttempt?.(attemptID)
    }

    await commitLogin(ctx, client, attempt, getAttempt, start, signOuts, (generation) => {
      claimed = generation
    })
  } catch (error) {
    await failLogin(ctx, client, error, attempt, getAttempt, claimed ?? start, signOuts, claimed !== undefined)
  }
}

/**
 * Publish the account a resolved callback committed, or settle its card when a sign-out owns the account.
 * Returns after the terminal `deviceAuth*` message so the caller has nothing left to decide.
 */
async function commitLogin(
  ctx: AuthContext,
  client: KiloClient,
  attempt: number,
  getAttempt: () => number,
  start: number,
  signOuts: number,
  onClaim: (generation: number) => void,
): Promise<void> {
  // A sign-out still at the CLI decides whether the grant this callback committed survives: wait for its
  // confirmed outcome instead of claiming into a request that may already have removed the account.
  await ctx.awaitSignOuts?.()
  // A sign-out that completed while this enrollment was in flight owns the account: this answer must not
  // re-claim it or republish the account the person just signed out of. One that completed earlier does not
  // block a new enrollment — claiming clears its marker.
  if ((ctx.signedOutCount?.() ?? 0) !== signOuts) {
    if (attempt === getAttempt()) ctx.postMessage({ type: "deviceAuthCancelled" })
    return
  }

  // The callback resolved, so the grant is committed and a Cancel can no longer undo it: cancel ends an
  // enrollment still in progress, and after the commit it does not sign out. Publishing is owed from here,
  // otherwise the panel stays signed out while Sign In fails as `already_signed_in`. The commit claims the
  // account so a sign-out or a newer commit supersedes this publication instead of being overwritten by it.
  const generation = ctx.claimAccount?.() ?? start
  onClaim(generation)
  const current = () => ctx.accountCurrent?.(generation) !== false
  console.log("[Kilo New] KiloProvider: 🔐 Login successful")

  ctx.invalidateProviderUsage()
  ctx.invalidateProviders()
  await ctx.disposeGlobal(current)

  // Step 3: Fetch profile and push to webview
  const { data: profile } = await client.kilo.profile(undefined, { throwOnError: true })
  // A superseded generation must not publish its account, but the card belongs to this local attempt: leaving it
  // pending would hide the account another surface already committed. A sign-out that is completed or still in
  // flight settles it without success; a newer signed-in account settles it as the success it also shows.
  const phase = ctx.accountPhase?.()
  if (current() && phase?.kind !== "signed-out" && phase?.kind !== "signing-out")
    ctx.postMessage({ type: "profileData", data: profile })
  if (attempt === getAttempt()) {
    ctx.postMessage(
      phase !== undefined && phase.kind !== "signed-in"
        ? { type: "deviceAuthCancelled" }
        : { type: "deviceAuthComplete" },
    )
  }
}

/**
 * Publish the account a failed flow proved already exists, and settle its card. Whether a recovery read is owed
 * at all is the caller's decision; this owns only the read and its generation guard.
 */
async function publishCommitted(
  ctx: AuthContext,
  client: KiloClient,
  attempt: number,
  getAttempt: () => number,
  generation: number,
): Promise<boolean> {
  // Read under the generation that is current now that any sign-out settled, so a failed sign-out's
  // bookkeeping cannot drop the account it failed to remove, and a newer transition still supersedes it.
  const captured = ctx.accountGeneration?.() ?? generation
  const committed = await client.kilo.profile(undefined).catch(() => undefined)
  if (!committed?.data) return false
  // A sign-out or a newer commit owns the account now, so this flow publishes no account into it. The card is
  // still this attempt's: it must leave the device code, or the committed account stays hidden behind it, and
  // a sign-out settles it without reporting success for the account it dropped.
  const phase = ctx.accountPhase?.()
  if (ctx.accountCurrent?.(captured) !== false && (phase === undefined || phase.kind === "signed-in"))
    ctx.postMessage({ type: "profileData", data: committed.data })
  if (attempt === getAttempt()) {
    ctx.postMessage(
      phase !== undefined && phase.kind !== "signed-in"
        ? { type: "deviceAuthCancelled" }
        : { type: "deviceAuthComplete" },
    )
  }
  return true
}

/**
 * Report a failed sign-in, unless the failure itself proves the account already exists: a retry after a committed
 * grant fails as `already_signed_in`, and showing that account beats an error the person can only repeat. The
 * recovery read is bounded to that case (and to failures after this flow's own commit); an ordinary refusal —
 * rate limited, denied, a rejected callback — never reads the profile it did not create.
 */
async function failLogin(
  ctx: AuthContext,
  client: KiloClient,
  error: unknown,
  attempt: number,
  getAttempt: () => number,
  generation: number,
  signOuts: number,
  committedHere: boolean,
): Promise<void> {
  // A sign-out in flight may be why the CLI aborted this enrollment, and its outcome decides what the failure
  // means: wait for the confirmed state before reading or reporting anything.
  await ctx.awaitSignOuts?.()
  if (
    (committedHere || alreadySignedIn(error)) &&
    (await publishCommitted(ctx, client, attempt, getAttempt, generation))
  )
    return
  if (attempt !== getAttempt()) return
  // A sign-out that interrupted this enrollment is a cancellation, not a failed sign-in.
  if ((ctx.signedOutCount?.() ?? 0) !== signOuts || ctx.accountPhase?.().kind === "signing-out") {
    ctx.postMessage({ type: "deviceAuthCancelled" })
    return
  }
  const seconds = retryDelay(error)
  const failure: DeviceAuthFailedMessage =
    seconds === undefined
      ? { type: "deviceAuthFailed", error: getErrorMessage(error) || "Login failed" }
      : { type: "deviceAuthFailed", retryAfterSeconds: seconds }
  ctx.postMessage(failure)
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object"
}

/** The parsed response body the SDK error interceptor attached to a thrown error, if it carried one. */
function errorBody(error: unknown): Record<string, unknown> | undefined {
  if (!(error instanceof Error)) return undefined
  const cause = error.cause
  if (!record(cause) || !record(cause.body)) return undefined
  return cause.body
}

function retryDelay(error: unknown) {
  if (!(error instanceof Error)) return undefined
  const cause = error.cause
  if (!record(cause) || cause.status !== 429) return undefined
  const body = errorBody(error)
  if (body?.name !== "BadRequest" || !record(body.data)) return undefined
  const data = body.data
  if (data.reason !== "rate_limited") return undefined
  const seconds = data.retryAfterSeconds
  return typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= 600
    ? seconds
    : undefined
}

/**
 * Whether the refusal is the account store's own proof that a grant already exists. The managed CLI reports it
 * as the structured `already_signed_in` reason; the legacy flow surfaces the store's message instead.
 */
function alreadySignedIn(error: unknown) {
  const body = errorBody(error)
  if (body !== undefined) {
    if (record(body.data)) {
      if (body.data.reason === "already_signed_in") return true
      if (typeof body.data.message === "string" && body.data.message.includes("Kilo grant already exists")) return true
    }
    if (body.error === "already_signed_in") return true
  }
  return error instanceof Error && error.message.includes("Kilo grant already exists")
}

/** Handle logout: remove auth credentials and clear profile. */
export async function handleLogout(ctx: AuthContext): Promise<boolean> {
  if (!ctx.client) return false

  const serial = ctx.beginSignOut?.()
  try {
    console.log("[Kilo New] KiloProvider: 🚪 Logging out...")
    await ctx.client.auth.remove({ providerID: "kilo" }, { throwOnError: true })
    // The account mutation is confirmed here, before the cleanup below: record it now, or a sign-in the CLI
    // accepts during that cleanup is cancelled by this stale request.
    if (serial !== undefined) ctx.completeSignOut?.(serial, true)
    console.log("[Kilo New] KiloProvider: 🚪 Logged out successfully")
    // Every surface drops the account on the confirmed mutation itself, so no panel keeps showing it when the
    // reconciliation read inside the cleanup that follows cannot complete.
    const cleared = { type: "profileData", data: null }
    if (ctx.broadcastProfile) ctx.broadcastProfile(cleared)
    else ctx.postMessage(cleared)

    ctx.invalidateProviderUsage()
    ctx.invalidateProviders()
    await ctx.disposeGlobal()

    await ctx.fetchAndSendProviders()
    return true
  } catch (error) {
    if (serial !== undefined) ctx.completeSignOut?.(serial, false)
    console.error("[Kilo New] KiloProvider: ❌ Logout failed:", error)
    ctx.postMessage({
      type: "error",
      message: getErrorMessage(error) || "Failed to logout",
    })
    return false
  }
}

/** The non-empty `message` a nested object carries, or nothing. */
function nestedMessage(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || !("message" in value)) return undefined
  const message = value.message
  return typeof message === "string" && message.length > 0 ? message : undefined
}

/** Read a message out of one parsed response body, whatever shape the backend used. */
function bodyText(body: unknown): string | undefined {
  if (typeof body === "string") return body.length > 0 ? body : undefined
  if (!body || typeof body !== "object") return undefined

  if ("data" in body) {
    const data = nestedMessage(body.data)
    if (data) return data
  }
  if ("message" in body) {
    const message = nestedMessage(body)
    if (message) return message
  }
  if ("error" in body) {
    const nested = body.error
    if (typeof nested === "string") return nested.length > 0 ? nested : undefined
    return nestedMessage(nested)
  }
  return undefined
}

/**
 * Read the backend's own message out of the response body the SDK error
 * interceptor attached to a thrown error. Anything else — no body, an empty
 * body, or a shape that names no message — yields `undefined`, so the webview
 * falls back to its localized copy instead of showing transport prose.
 */
function backendText(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  const cause = error.cause
  if (!cause || typeof cause !== "object" || !("body" in cause)) return undefined
  return bodyText(cause.body)
}

/**
 * Handle organization switch.
 * Persists the selection, refreshes profile + providers since both change with
 * org context, and reports one correlated outcome for the request.
 */
export async function handleSetOrganization(
  ctx: AuthContext,
  organizationId: string | null,
  requestID: string,
): Promise<void> {
  if (!ctx.client) {
    // The client is gone, so there is no backend text to report. Leaving `error`
    // out lets the webview show its own localized failure copy.
    ctx.postMessage({
      type: "organizationSwitchResult",
      requestID,
      organizationId,
      ok: false,
      data: null,
    })
    return
  }

  console.log("[Kilo New] KiloProvider: Switching organization:", organizationId ?? "personal")

  let failed = false
  let failure: string | undefined
  try {
    await ctx.client.kilo.organization.set({ organizationId }, { throwOnError: true })
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to switch organization:", error)
    failed = true
    failure = backendText(error)
  }

  if (!failed) {
    ctx.invalidateProviderUsage()
    ctx.invalidateProviders()
    await ctx.disposeGlobal().catch((error) => {
      console.error("[Kilo New] KiloProvider: Failed to dispose global state after org switch:", error)
    })
  }

  // The profile read is the client's confirmation of the applied context, so a
  // failed read leaves the switch unconfirmed even when the write succeeded.
  let profile: ProfileData | null = null
  let readFailed = false
  let profileError: string | undefined
  try {
    const generation = ctx.accountGeneration?.()
    const result = await ctx.client.kilo.profile(undefined, { throwOnError: true })
    profile = result.data ?? null
    // A sign-out or a new commit during the read owns the account now: its own publication stands.
    if (generation === undefined || ctx.accountCurrent?.(generation) !== false)
      ctx.postMessage({ type: "profileData", data: profile })
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to refresh profile after org switch:", error)
    readFailed = true
    profileError = backendText(error)
  }

  // Text travels in `error` only when the backend put it in the response body.
  // A transport description is not backend text, so a failure without one stays
  // message-free and the webview shows its localized copy.
  const message = failure ?? profileError
  ctx.postMessage({
    type: "organizationSwitchResult",
    requestID,
    organizationId,
    ok: !failed && !readFailed,
    data: profile,
    ...(message === undefined || message === "" ? {} : { error: message }),
  })

  if (failed) return

  try {
    await ctx.fetchAndSendProviders()
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to refresh providers after org switch:", error)
  }
  try {
    await ctx.fetchAndSendAgents()
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to refresh agents after org switch:", error)
  }
  try {
    await ctx.fetchAndSendSpeechToTextModels()
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to refresh speech-to-text models after org switch:", error)
  }
}

/** Handle profile refresh request. */
export async function handleRefreshProfile(ctx: AuthContext): Promise<void> {
  if (!ctx.client) return

  console.log("[Kilo New] KiloProvider: 🔄 Refreshing profile...")
  const generation = ctx.accountGeneration?.()
  await sendProfile(
    ctx.client,
    (msg) => ctx.postMessage(msg),
    undefined,
    generation === undefined ? undefined : () => ctx.accountCurrent?.(generation) !== false,
  )
}

/**
 * Read the profile and post what the read means. The backend answers 401 when
 * nobody is signed in or Kilo rejected the stored login, and 400 when the read
 * could not complete. A stored OAuth login turns a 401 into "expired"; a read
 * that could not complete posts "unavailable" and leaves the shown account alone.
 *
 * `canPublish` is the caller's generation guard, checked again at every post: once it fails, a newer account
 * transition owns the profile and this read — however fresh its request was — publishes nothing.
 */
export async function sendProfile(
  client: KiloClient,
  post: (msg: unknown) => void,
  read = () => client.kilo.profile(),
  canPublish?: () => boolean,
): Promise<void> {
  const result = await read().catch((error: unknown) => {
    console.error("[Kilo New] KiloProvider: Profile read failed:", error)
    return undefined
  })
  if (canPublish?.() === false) return
  if (result?.data) {
    post({ type: "profileData", data: result.data })
    return
  }
  if (result?.response?.status !== 401) {
    post({ type: "profileStatus", status: "unavailable" })
    return
  }
  post({ type: "profileData", data: null })
  const auth = await client.kilo.authStatus().catch(() => undefined)
  if (canPublish?.() === false) return
  if (auth?.data?.type === "oauth") post({ type: "profileStatus", status: "expired" })
}
