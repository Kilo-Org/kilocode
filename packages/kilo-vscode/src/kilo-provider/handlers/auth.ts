/**
 * Authentication handlers — extracted from KiloProvider.
 *
 * Manages login (device auth flow), logout, organization switching,
 * and profile refresh. No vscode dependency.
 */

import type { KiloClient } from "@kilocode/sdk/v2/client"
import { getErrorMessage } from "../../kilo-provider-utils"
import type {
  DeviceAuthFailedMessage,
  OrganizationSwitchChallengeMessage,
  OrganizationSwitchResultMessage,
  ProfileData,
} from "../../../webview-ui/src/types/messages"
import {
  accountScope,
  withAccountTransition,
  type AccountPhase,
  type AccountPhaseSnapshot,
} from "../account-generation"

export interface AuthContext {
  readonly client: KiloClient | null
  /** False when this flow's CLI backend was replaced; a retired client may not claim or invalidate the account. */
  ownsBackend?(): boolean
  postMessage(msg: unknown): void
  notifyLegacyLogin?(): void
  getWorkspaceDirectory(): string
  /** Open a consent URL in the user's own browser; VS Code forwards it from a remote host to the local desktop. */
  openExternal?(url: string): void | PromiseLike<unknown>
  /** True when the CLI runs on a remote host (SSH, container, Codespaces), so its loopback browser flow cannot work. */
  isRemote?(): boolean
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
  /** The newest sign-out request serial, whether or not its response has arrived. */
  signOutSerial?(): number
  /** The newest sign-out request serial confirmed gone. */
  completedSignOutSerial?(): number
  /** Bumped when a sign-out begins or settles, but not when a sign-in claims the account. */
  signOutEpoch?(): number
  /** Last CLI account version actually observed; undefined is unknown and never matches a snapshot. */
  cliAccountVersion?(): string | null | undefined
  /** Record an explicitly supplied CLI account version or signed-out sentinel. */
  recordCliAccountVersion?(version: string | null | undefined): boolean
  /** True only when an explicitly supplied version matches the last CLI snapshot actually observed. */
  cliAccountVersionIs?(version: string | null | undefined): boolean
  /** Start recording a sign-out request; the serial orders its outcome against what follows. */
  beginSignOut?(): number
  /** Record a sign-out's account mutation where the CLI confirmed it, before the host cleanup that follows. */
  completeSignOut?(serial: number, gone: boolean): void
  /** Wait until no sign-out is in flight, so a decision keys on the confirmed account state. */
  awaitSignOuts?(): Promise<void>
  /** The account phase a flow acted on, so its claim can prove nothing moved in between. */
  accountPhaseSnapshot?(): AccountPhaseSnapshot
  /** Claim the account only if no sign-out or newer commit landed since the snapshot. */
  claimFrom?(basis: AccountPhaseSnapshot): number | undefined
  /** Publish a profile message to every surface, not only the panel that asked. */
  broadcastProfile?(msg: unknown): void
  /** Remember this workspace's organization, so its window's CLI restores it on the next start. */
  rememberWorkspaceOrganization?(id: string | null): PromiseLike<void> | undefined
  /** Forget this workspace's organization, so the next sign-in starts without a stale selection. */
  forgetWorkspaceOrganization?(): PromiseLike<void> | undefined
}

/** The account state an enrollment starts from, captured before authorize can race another surface. */
function loginStart(ctx: AuthContext) {
  return {
    generation: ctx.accountGeneration?.() ?? 0,
    signOuts: ctx.signedOutCount?.() ?? 0,
    signOutRequest: ctx.signOutSerial?.() ?? 0,
    signOutEpoch: ctx.signOutEpoch?.() ?? 0,
    cliVersion: ctx.cliAccountVersion?.(),
  }
}

export const BACKEND_STARTING_ERROR = "The Kilo backend is still starting. Retry in a moment."

/**
 * Handle login via the provider OAuth device-auth flow.
 * Sends device auth messages so the webview can display QR code, code, and timer.
 *
 * @param attempt - The current login attempt counter value (pre-incremented by caller).
 * @param getAttempt - Returns the latest attempt counter (may have changed if user cancelled).
 */
export async function handleLogin(
  ctx: AuthContext,
  attempt: number,
  getAttempt: () => number,
  retriedInactive = false,
): Promise<void> {
  const client = ctx.client
  if (!client) {
    // A cold-launch click can land before the backend connects. Answer it so
    // the button leaves the initiating state and can be retried.
    ctx.postMessage({
      type: "deviceAuthFailed",
      error: BACKEND_STARTING_ERROR,
    })
    return
  }

  console.log("[Kilo New] KiloProvider: 🔐 Starting login flow...")
  const start = loginStart(ctx)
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

    // The managed CLI names its enrollment attempt. A challenge without one is an ordinary enrollment in
    // disguise: there is no attempt to cancel or settle, so it must never reach the legacy callback.
    const attemptID = "attemptID" in auth && typeof auth.attemptID === "string" ? auth.attemptID : undefined
    // A cancel that landed while authorize was in flight must not publish a challenge:
    // end the exact managed attempt it named and stop.
    if (attempt !== getAttempt()) {
      if (attemptID !== undefined) await ctx.cancelManagedAttempt?.(attemptID)
      return
    }
    if (attemptID === undefined) {
      ctx.postMessage({
        type: "deviceAuthFailed",
        reason: "not_available_in_this_mode",
        error: "This Kilo version cannot complete the managed sign-in. Update Kilo and try again.",
      })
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
    const committed = await withAccountTransition(async () => {
      const settlement = { providerID: "kilo", method: 0, directory: dir }
      try {
        await client.provider.oauth.callback({ ...settlement, attemptID }, { throwOnError: true })
      } finally {
        ctx.clearManagedAttempt?.(attemptID)
      }
      return commitLogin(
        ctx,
        client,
        attempt,
        getAttempt,
        start.generation,
        start.signOuts,
        start.signOutRequest,
        start.cliVersion,
        (generation) => {
          claimed = generation
        },
      )
    })
    // Release the account transition before publishing the signed-in profile so an immediate
    // organization switch from the newly painted UI is never rejected as an in-flight transition.
    if (committed) await committed()
  } catch (error) {
    await failLogin(
      ctx,
      client,
      error,
      attempt,
      getAttempt,
      claimed ?? start.generation,
      start.signOuts,
      start.signOutRequest,
      start.signOutEpoch,
      claimed !== undefined,
      retriedInactive,
    )
  }
}

/** The active record version a successful profile response explicitly carries, or undefined when unsupported. */
function profileAccountVersion(data: unknown) {
  const profile = record(data) ? data : undefined
  return typeof profile?.accountVersion === "string" ? profile.accountVersion : undefined
}

/** Whether a stable profile snapshot is a grant this enrollment may claim after an overlapping sign-out. */
function canClaimVerifiedProfile(
  ctx: AuthContext,
  captured: number,
  version: string | undefined,
  cliVersionAtStart: string | null | undefined,
  signOutRequest: number,
) {
  if (ctx.accountCurrent?.(captured) === false) return false
  if (version !== undefined) return cliVersionAtStart === undefined || version !== cliVersionAtStart
  return (ctx.completedSignOutSerial?.() ?? 0) <= signOutRequest
}

/**
 * Decide a commit that overlapped a completed sign-out. The CLI snapshot is the authority: a profile read after
 * settlement claims only the active grant it still finds. An explicit account version distinguishes that grant
 * from the one observed when enrollment began; missing versions are unknown (never a match), so older CLIs use
 * the request-order fallback below. A request that began after this enrollment owns the account and cancels it.
 * A request already in flight when this enrollment began is different: the CLI may have removed the old account
 * and accepted this grant before the removal response reached the host, so response order cannot decide.
 */
async function claimAfterCompletedSignOut(
  ctx: AuthContext,
  client: KiloClient,
  attempt: number,
  getAttempt: () => number,
  start: number,
  signOutRequest: number,
  cliVersionAtStart: string | null | undefined,
): Promise<number | (() => Promise<boolean>) | undefined> {
  const captured = ctx.accountGeneration?.() ?? start
  const committed = await client.kilo.profile({ scope: "policy" }).catch(() => undefined)
  const version = committed?.data ? profileAccountVersion(committed.data) : undefined
  if (committed?.data && canClaimVerifiedProfile(ctx, captured, version, cliVersionAtStart, signOutRequest)) {
    if (ctx.ownsBackend?.() === false) return undefined
    if (version !== undefined) ctx.recordCliAccountVersion?.(version)
    return ctx.claimAccount?.() ?? captured
  }
  await ctx.awaitSignOuts?.()
  if (ctx.accountPhase?.().kind !== "signed-in") return undefined
  const snapshot = await readCommitted(ctx, client, start, signOutRequest)
  if (typeof snapshot === "string") return undefined
  return async () => {
    postCommittedProfile(ctx, attempt, getAttempt, snapshot.captured, snapshot.data)
    return true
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
  signOutRequest: number,
  cliVersionAtStart: string | null | undefined,
  onClaim: (generation: number) => void,
): Promise<(() => Promise<boolean>) | undefined> {
  // A replaced backend owns neither the account generation nor the disposal that follows; only CLI truth
  // (the reconcile path) may publish for it, never a late callback here.
  if (ctx.ownsBackend?.() === false) {
    if (attempt === getAttempt()) ctx.postMessage({ type: "deviceAuthCancelled" })
    return undefined
  }
  // A sign-out still at the CLI decides whether the grant this callback committed survives: wait for its
  // confirmed outcome instead of claiming into a request that may already have removed the account.
  await ctx.awaitSignOuts?.()
  if (ctx.ownsBackend?.() === false) {
    if (attempt === getAttempt()) ctx.postMessage({ type: "deviceAuthCancelled" })
    return undefined
  }
  let generation: number | undefined
  if ((ctx.signedOutCount?.() ?? 0) !== signOuts) {
    const claimedAfter = await claimAfterCompletedSignOut(
      ctx,
      client,
      attempt,
      getAttempt,
      start,
      signOutRequest,
      cliVersionAtStart,
    )
    if (typeof claimedAfter === "function") return claimedAfter
    if (claimedAfter === undefined) {
      if (attempt === getAttempt()) ctx.postMessage({ type: "deviceAuthCancelled" })
      return undefined
    }
    generation = claimedAfter
  }

  // The callback resolved, so the grant is committed and a Cancel can no longer undo it: cancel ends an
  // enrollment still in progress, and after the commit it does not sign out. Publishing is owed from here,
  // otherwise the panel stays signed out while Sign In fails as `already_signed_in`. The commit claims the
  // account so a sign-out or a newer commit supersedes this publication instead of being overwritten by it.
  generation ??= ctx.claimAccount?.() ?? start
  onClaim(generation)
  const signOutEpoch = ctx.signOutEpoch?.() ?? 0
  const current = () => ctx.accountCurrent?.(generation) !== false && ctx.ownsBackend?.() !== false
  console.log("[Kilo New] KiloProvider: 🔐 Login successful")

  ctx.invalidateProviderUsage()
  ctx.invalidateProviders()
  // Disposal refreshes config and providers; the profile read below owns the single publication after the
  // account transition ends, so the webview never paints a signed-in picker while switches are still blocked.
  await ctx.disposeGlobal(() => false)

  // Step 3: Fetch profile; caller publishes after withAccountTransition releases accountScope().
  const { data: profile } = await client.kilo.profile({ scope: "policy" }, { throwOnError: true })
  return () =>
    finishCommit(ctx, client, attempt, getAttempt, generation, signOutRequest, signOutEpoch, current, profile)
}

function claimForProof(ctx: AuthContext, basis: AccountPhaseSnapshot | undefined) {
  if (ctx.claimFrom !== undefined && basis !== undefined) return ctx.claimFrom(basis)
  return ctx.claimAccount?.() ?? ctx.accountGeneration?.() ?? 0
}

/**
 * Whether a read record is the one this flow proved: the explicit version and, when the CLI showed an
 * identity for approval, that same email.
 */
function provenRecord(profile: unknown, expectedVersion: string, expectedEmail?: string) {
  if (profileAccountVersion(profile) !== expectedVersion) return false
  if (expectedEmail === undefined) return true
  if (!record(profile)) return false
  const body = profile.profile
  return record(body) && body.email === expectedEmail
}

/**
 * Publish an account another flow just had the CLI commit (Reconnect Kilo's confirmed grant), through the
 * same reconcile an ordinary commit uses: wait out any sign-out in flight, claim only while the account phase
 * is unchanged, dispose under that claim, then read the profile and publish it only if it carries the exact
 * CLI account version the flow proved for its attempt. A same-identity replacement between the proof and the
 * read fails that comparison rather than publishing the wrong account.
 *
 * The reconnect flow owns the terminal card message.
 */
export async function publishConfirmedAccount(
  ctx: AuthContext,
  client: KiloClient,
  expectedVersion: string,
  expectedEmail?: string,
  basis = ctx.accountPhaseSnapshot?.(),
  ownsFlow = () => true,
): Promise<"published" | "cancelled" | "failed"> {
  await ctx.awaitSignOuts?.()
  // The caller's ownership closure includes its CLI backend, so a replaced client cannot claim or dispose.
  if (!ownsFlow()) return "cancelled"
  // Claim only from the phase this flow's proof began on (when the caller has it): a Cancel or newer flow
  // that ran while the replay was in flight retires the receipt instead of letting it claim afterwards.
  const claimed = claimForProof(ctx, basis)
  if (claimed === undefined) return "cancelled"
  const generation = claimed
  const signOutEpoch = ctx.signOutEpoch?.() ?? 0
  const accountCurrent = (value: number) => ownsFlow() && ctx.accountCurrent?.(value) !== false
  const publishingContext: AuthContext = {
    ...ctx,
    accountCurrent,
    postMessage: ctx.broadcastProfile ?? ctx.postMessage,
  }
  try {
    ctx.invalidateProviderUsage()
    ctx.invalidateProviders()
    await ctx.disposeGlobal(() => false)
    if (!ownsFlow()) return "cancelled"
    // Even when a sign-out began during disposal, read the CLI's record: the exact version check decides
    // whether that grant is still the one proved, and finishCommit repairs a failed sign-out's supersession.
    const { data: profile } = await client.kilo.profile({ scope: "policy" }, { throwOnError: true })
    if (!provenRecord(profile, expectedVersion, expectedEmail)) return "cancelled"
    const posted = await finishCommit(
      publishingContext,
      client,
      0,
      () => -1,
      generation,
      ctx.signOutSerial?.() ?? 0,
      signOutEpoch,
      () => accountCurrent(generation),
      profile,
      expectedVersion,
      expectedEmail,
    )
    if (!posted) return "cancelled"
  } catch {
    // The flow owns the card's terminal message; report the failure once, without posting it here.
    return "failed"
  }
  const phase = ctx.accountPhase?.()
  return phase === undefined || phase.kind === "signed-in" ? "published" : "cancelled"
}

/**
 * Settle a claimed commit after its final profile read. A sign-out that began while disposal or the read was
 * in flight gets its confirmed outcome first; a failed one is repaired by a fresh guarded read rather than
 * the snapshot from its superseded claim, while a completed one drops the publication entirely.
 */
async function finishCommit(
  ctx: AuthContext,
  client: KiloClient,
  attempt: number,
  getAttempt: () => number,
  generation: number,
  signOutRequest: number,
  signOutEpoch: number,
  current: () => boolean,
  profile: unknown,
  expectedVersion?: string,
  expectedEmail?: string,
): Promise<boolean> {
  await ctx.awaitSignOuts?.()
  const profileVersion = profileAccountVersion(profile)
  let phase = ctx.accountPhase?.()
  if (((ctx.signOutEpoch?.() ?? 0) !== signOutEpoch || phase?.kind === "signing-out") && phase?.kind !== "signed-out") {
    const repaired = await publishCommitted(
      ctx,
      client,
      attempt,
      getAttempt,
      generation,
      signOutRequest,
      expectedVersion,
      expectedEmail,
    )
    if (repaired === "published") return true
    // A repair read that is not this flow's record drops the snapshot entirely; the card still settles.
    if (repaired === "stale") {
      if (attempt === getAttempt()) ctx.postMessage({ type: "deviceAuthCancelled" })
      return false
    }
    phase = ctx.accountPhase?.()
  }
  return postFinalProfile(ctx, attempt, getAttempt, current, phase, profile, profileVersion)
}

function publishProfile(ctx: AuthContext, data: unknown) {
  const msg = { type: "profileData", data }
  ctx.postMessage(msg)
  if (ctx.broadcastProfile && ctx.broadcastProfile !== ctx.postMessage) ctx.broadcastProfile(msg)
}

/** Publish a claimed commit's final snapshot if it still owns the account, and settle its card. */
function postFinalProfile(
  ctx: AuthContext,
  attempt: number,
  getAttempt: () => number,
  current: () => boolean,
  phase: AccountPhase | undefined,
  profile: unknown,
  profileVersion: string | undefined,
): boolean {
  // A superseded generation or a replaced backend must not publish its account; the card still belongs to this
  // local attempt, so a sign-out or replacement settles it without publishing.
  const landed =
    ctx.ownsBackend?.() !== false && current() && phase?.kind !== "signed-out" && phase?.kind !== "signing-out"
  if (landed) {
    if (profileVersion !== undefined) ctx.recordCliAccountVersion?.(profileVersion)
    publishProfile(ctx, profile)
  }
  if (attempt === getAttempt()) {
    ctx.postMessage(
      phase !== undefined && phase.kind !== "signed-in"
        ? { type: "deviceAuthCancelled" }
        : { type: "deviceAuthComplete" },
    )
  }
  return landed
}

/**
 * Whether a recovery snapshot is ambiguous because a sign-out lifecycle changed under it. A claim-only
 * change does not reread: the newer commit owns publication. A sign-out begun after this enrollment and
 * confirmed gone also wins instead of being reconciled away.
 */
function shouldRereadCommitted(
  ctx: AuthContext,
  capturedCurrent: boolean,
  signOutEpoch: number,
  completedSignOut: number,
  signOutRequest: number,
) {
  const completedNow = ctx.completedSignOutSerial?.() ?? 0
  return (
    !capturedCurrent &&
    (ctx.signOutEpoch?.() ?? 0) !== signOutEpoch &&
    (completedNow === completedSignOut || completedNow <= signOutRequest)
  )
}

/** Publish one stable recovery snapshot and settle the card it belongs to. */
function stopped(ctx: AuthContext, attempt: number, getAttempt: () => number) {
  if (ctx.ownsBackend?.() !== false) return false
  if (attempt === getAttempt()) ctx.postMessage({ type: "deviceAuthCancelled" })
  return true
}

function postCommittedProfile(
  ctx: AuthContext,
  attempt: number,
  getAttempt: () => number,
  captured: number,
  data: unknown,
) {
  if (stopped(ctx, attempt, getAttempt)) return
  const capturedCurrent = ctx.accountCurrent?.(captured) !== false
  const version = profileAccountVersion(data)
  if (capturedCurrent && version !== undefined) ctx.recordCliAccountVersion?.(version)
  // A valid profile captured under a stable generation is CLI truth. If the host still calls that state
  // signed out—because an earlier callback response was lost—the read reconciles the phase by claiming it;
  // retries would otherwise repeat the same already-signed-in refusal forever.
  let phase = ctx.accountPhase?.()
  if (capturedCurrent && version === undefined && phase?.kind === "signed-out") {
    ctx.claimAccount?.()
    phase = ctx.accountPhase?.()
  }
  const signedIn = phase === undefined || phase.kind === "signed-in" || (capturedCurrent && version !== undefined)
  // A sign-out or a newer commit owns the account now, so this flow publishes no account into it. The card is
  // still this attempt's: it must leave the device code, or the committed account stays hidden behind it, and
  // a sign-out settles it without reporting success for the account it dropped.
  if (capturedCurrent && signedIn) publishProfile(ctx, data)
  if (attempt === getAttempt()) {
    ctx.postMessage(signedIn ? { type: "deviceAuthComplete" } : { type: "deviceAuthCancelled" })
  }
}

/**
 * Read the committed account snapshot under its generation guard. Callers that must defer publishing until a
 * transition closes can read here and call `postCommittedProfile` synchronously right after.
 */
async function readCommitted(
  ctx: AuthContext,
  client: KiloClient,
  generation: number,
  signOutRequest: number,
  expectedVersion?: string,
  expectedEmail?: string,
): Promise<{ captured: number; data: unknown } | "none" | "stale"> {
  while (true) {
    if (ctx.ownsBackend?.() === false) return "none"
    // Read under the generation that is current now that any sign-out settled, so a failed sign-out's
    // bookkeeping cannot drop the account it failed to remove, and a newer transition still supersedes it.
    const captured = ctx.accountGeneration?.() ?? generation
    const signOutEpoch = ctx.signOutEpoch?.() ?? 0
    const completedSignOut = ctx.completedSignOutSerial?.() ?? 0
    const committed = await client.kilo.profile({ scope: "policy" }).catch(() => undefined)
    if (!committed?.data) return "none"
    await ctx.awaitSignOuts?.()
    const capturedCurrent = ctx.accountCurrent?.(captured) !== false
    if (shouldRereadCommitted(ctx, capturedCurrent, signOutEpoch, completedSignOut, signOutRequest)) continue
    // The repair must prove the same grant and approved identity as the first read.
    if (
      expectedVersion !== undefined &&
      (!capturedCurrent || !provenRecord(committed.data, expectedVersion, expectedEmail))
    )
      return "stale"
    if (ctx.ownsBackend?.() === false) return "stale"
    return { captured, data: committed.data }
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
  signOutRequest: number,
  expectedVersion?: string,
  expectedEmail?: string,
): Promise<"published" | "none" | "stale"> {
  const snapshot = await readCommitted(ctx, client, generation, signOutRequest, expectedVersion, expectedEmail)
  if (typeof snapshot === "string") return snapshot
  if (ctx.ownsBackend?.() === false) return "stale"
  if (expectedVersion !== undefined && ctx.accountCurrent?.(snapshot.captured) === false) return "stale"
  postCommittedProfile(ctx, attempt, getAttempt, snapshot.captured, snapshot.data)
  return "published"
}

/**
 * Report a failed sign-in, unless the failure itself proves the account already exists: a retry after a committed
 * grant fails as `already_signed_in`, and showing that account beats an error the person can only repeat. The
 * recovery read is bounded to that case (and to failures after this flow's own commit); an ordinary refusal —
 * rate limited, denied, a rejected callback — never reads the profile it did not create.
 */
function ownsInactiveRecovery(
  ctx: AuthContext,
  attempt: number,
  getAttempt: () => number,
  generation: number,
  signOuts: number,
  signOutEpoch: number,
): boolean {
  return (
    attempt === getAttempt() &&
    ctx.ownsBackend?.() !== false &&
    ctx.accountCurrent?.(generation) !== false &&
    (ctx.signedOutCount?.() ?? 0) === signOuts &&
    (ctx.signOutEpoch?.() ?? 0) === signOutEpoch &&
    ctx.accountPhase?.().kind !== "signing-out"
  )
}

async function clearInactiveGrant(
  ctx: AuthContext,
  client: KiloClient,
  attempt: number,
  getAttempt: () => number,
  generation: number,
  signOuts: number,
  signOutEpoch: number,
): Promise<boolean> {
  const owned = () => ownsInactiveRecovery(ctx, attempt, getAttempt, generation, signOuts, signOutEpoch)
  if (!client.kilo.authStatus || !owned()) return false
  const status = await client.kilo.authStatus().catch(() => undefined)
  if (!inactiveLogin(status?.data) || !owned()) return false
  await ctx.awaitSignOuts?.()
  if (!owned()) return false
  return client.auth.remove({ providerID: "kilo" }, { throwOnError: true }).then(
    () => true,
    () => false,
  )
}

async function failLogin(
  ctx: AuthContext,
  client: KiloClient,
  error: unknown,
  attempt: number,
  getAttempt: () => number,
  generation: number,
  signOuts: number,
  signOutRequest: number,
  signOutEpoch: number,
  committedHere: boolean,
  retriedInactive: boolean,
): Promise<void> {
  // A sign-out in flight may be why the CLI aborted this enrollment, and its outcome decides what the failure
  // means: wait for the confirmed state before reading or reporting anything.
  await ctx.awaitSignOuts?.()
  const duplicate = alreadySignedIn(error)
  if (
    (committedHere || duplicate) &&
    (await publishCommitted(ctx, client, attempt, getAttempt, generation, signOutRequest)) === "published"
  )
    return
  if (attempt !== getAttempt()) return
  // A sign-out that interrupted this enrollment is a cancellation, not a failed sign-in.
  if ((ctx.signedOutCount?.() ?? 0) !== signOuts || ctx.accountPhase?.().kind === "signing-out") {
    ctx.postMessage({ type: "deviceAuthCancelled" })
    return
  }
  // An inactive stored grant rejects authorize with already_signed_in while profile() returns no data. Clear the
  // dead grant once and retry login so users on the expired ProfileView are never trapped without a Logout button.
  if (
    !committedHere &&
    !retriedInactive &&
    duplicate &&
    (await clearInactiveGrant(ctx, client, attempt, getAttempt, generation, signOuts, signOutEpoch))
  ) {
    if (!ownsInactiveRecovery(ctx, attempt, getAttempt, generation, signOuts, signOutEpoch)) return
    return handleLogin(ctx, attempt, getAttempt, true)
  }
  if (attempt !== getAttempt()) return
  const seconds = retryDelay(error)
  const failure: DeviceAuthFailedMessage =
    seconds === undefined
      ? { type: "deviceAuthFailed", error: loginFailureMessage(error) }
      : { type: "deviceAuthFailed", retryAfterSeconds: seconds }
  ctx.postMessage(failure)
}

const LOGIN_FAILURE_MESSAGES: Record<string, string> = {
  already_signed_in: "Already signed in to Kilo. Refresh your profile or sign out before signing in again.",
  account_busy: "Another Kilo account operation is running. Wait a moment and try again.",
  sign_in_in_progress: "A Kilo sign-in is already in progress. Finish or cancel it and try again.",
  store_unavailable:
    "Kilo could not access the system credential store. Unlock your keyring and try again (for a new SSH/headless Linux sign-in, set KILO_ACCOUNT_BACKEND=file).",
  store_inconsistent:
    "The saved Kilo credential is missing or unreadable. Sign out or run `kilo account logout`, then sign in again.",
  revocation_pending:
    "A previous Kilo sign-out is still pending. Sign out or run `kilo account logout`, then try again.",
  reconnect_required: "Use Reconnect Kilo to migrate your existing account.",
  denied: "Kilo sign-in was denied.",
  expired: "Kilo sign-in expired. Try again.",
  cancelled: "Kilo sign-in was cancelled.",
  rate_limited: "Kilo sign-in is rate-limited. Wait a moment and try again.",
  unavailable: "Kilo sign-in is temporarily unavailable. Try again.",
}

function loginFailureMessage(error: unknown): string {
  const body = errorBody(error)
  if ((body?.name === "BadRequest" || body?.name === "ProviderAuthOauthCallbackFailed") && record(body.data)) {
    if (typeof body.data.message === "string" && body.data.message.trim()) return body.data.message.trim()
    if (typeof body.data.reason === "string" && body.data.reason.trim()) {
      const reason = body.data.reason.trim()
      return LOGIN_FAILURE_MESSAGES[reason] ?? `Login failed (${reason})`
    }
  }
  return getErrorMessage(error) || "Login failed"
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

type CliAccountSnapshot =
  | { kind: "signed-in"; version?: string }
  | { kind: "signed-out"; version?: string | null }
  | { kind: "unknown" }

/**
 * Read the CLI's current account after a removal outcome. Explicit managed versions distinguish an active
 * record from the signed-out sentinel; an absent field is unknown, never a matching version.
 */
async function readCliAccount(client: KiloClient): Promise<CliAccountSnapshot> {
  const result = await client.kilo.authStatus?.().catch(() => undefined)
  const rawData = (result as { data?: unknown } | undefined)?.data
  const data = record(rawData) ? rawData : undefined
  const rawUts = data?.uts
  const uts = record(rawUts) ? rawUts : undefined
  const hasVersion = uts !== undefined && "version" in uts
  if (uts?.state === "signed_in") {
    return { kind: "signed-in", ...(typeof uts.version === "string" ? { version: uts.version } : {}) }
  }
  if (uts?.state === "signed_out") {
    return { kind: "signed-out", ...(hasVersion && uts.version === null ? { version: null } : {}) }
  }
  // A managed pending/failed status is nonterminal (e.g. revocation still pending): its accompanying
  // authenticated:false means "not usable yet", never a confirmed sign-out.
  if (uts !== undefined) return { kind: "unknown" }
  if (data?.authenticated === true) return { kind: "signed-in" }
  if (data?.authenticated === false) return { kind: "signed-out" }
  return { kind: "unknown" }
}

/** Read CLI account state until the host generation is stable across the read, then record its explicit version. */
async function readCurrentCliAccount(ctx: AuthContext, client: KiloClient): Promise<CliAccountSnapshot> {
  while (true) {
    const captured = ctx.accountGeneration?.()
    const current = await readCliAccount(client)
    if (captured !== undefined && ctx.accountCurrent?.(captured) === false) continue
    if (current.kind === "signed-in" && current.version !== undefined) ctx.recordCliAccountVersion?.(current.version)
    if (current.kind === "signed-out" && current.version === null) ctx.recordCliAccountVersion?.(null)
    return current
  }
}

/** Handle logout: remove auth credentials, then publish the CLI account that actually remains. */
export async function handleLogout(ctx: AuthContext): Promise<boolean> {
  if (!ctx.client) return false

  const serial = ctx.beginSignOut?.()
  let removalError: unknown
  try {
    console.log("[Kilo New] KiloProvider: 🚪 Logging out...")
    await ctx.client.auth.remove({ providerID: "kilo" }, { throwOnError: true })
  } catch (error) {
    removalError = error
  }

  // The removal response can arrive after the CLI has already accepted a newer grant. Reconcile against the
  // CLI's current account before recording an outcome: a signed-in snapshot is not cleared by that late
  // response, and a signed-out snapshot is the outcome even when the removal response itself was lost.
  const current = await readCurrentCliAccount(ctx, ctx.client)
  if (current.kind === "signed-in") {
    if (current.version !== undefined) ctx.recordCliAccountVersion?.(current.version)
    if (serial !== undefined) ctx.completeSignOut?.(serial, false)
    if (removalError !== undefined) {
      console.error("[Kilo New] KiloProvider: ❌ Logout failed:", removalError)
      ctx.postMessage({
        type: "error",
        message: getErrorMessage(removalError) || "Failed to logout",
      })
      return false
    }
    console.log("[Kilo New] KiloProvider: 🚪 Logged out successfully")
    ctx.invalidateProviderUsage()
    ctx.invalidateProviders()
    await ctx.disposeGlobal()
    await ctx.fetchAndSendProviders()
    return true
  }

  const gone = current.kind === "signed-out" || removalError === undefined
  if (current.kind === "signed-out" && current.version === null) ctx.recordCliAccountVersion?.(null)
  if (serial !== undefined) ctx.completeSignOut?.(serial, gone)
  if (!gone) {
    console.error("[Kilo New] KiloProvider: ❌ Logout failed:", removalError)
    ctx.postMessage({
      type: "error",
      message: getErrorMessage(removalError) || "Failed to logout",
    })
    return false
  }

  console.log("[Kilo New] KiloProvider: 🚪 Logged out successfully")
  // Every surface drops the account on the confirmed CLI state itself, so no panel keeps showing it when the
  // cleanup that follows cannot complete.
  const cleared = { type: "profileData", data: null }
  if (ctx.broadcastProfile) ctx.broadcastProfile(cleared)
  else ctx.postMessage(cleared)
  await forgetOrganization(ctx)

  ctx.invalidateProviderUsage()
  ctx.invalidateProviders()
  await ctx.disposeGlobal()

  await ctx.fetchAndSendProviders()
  return true
}

/**
 * The next sign-in may be another account, so no organization choice carries over to it; the CLI drops its own on
 * sign-out the same way. A failure to forget must not skip the sign-out cleanup that follows.
 */
async function forgetOrganization(ctx: AuthContext) {
  try {
    await ctx.forgetWorkspaceOrganization?.()
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to forget the workspace organization:", error)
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

type SwitchFailure = Pick<OrganizationSwitchResultMessage, "cancelled" | "error" | "reason" | "retryAfterSeconds">
type SwitchWrite = SwitchFailure & { ok: boolean }

/** Managed refusals the webview explains in its own words; any other code falls back to its generic copy. */
const SWITCH_REASONS = [
  "denied",
  "expired",
  "account_mismatch",
  "browser_unavailable",
  "rate_limited",
  "account_busy",
  "revocation_pending",
] as const

function ownsOrganizationSwitch(ctx: AuthContext, generation: number | undefined): boolean {
  const phase = ctx.accountPhase?.()
  return (
    ctx.ownsBackend?.() !== false &&
    (generation === undefined || ctx.accountCurrent?.(generation) !== false) &&
    (phase === undefined || phase.kind === "signed-in")
  )
}

function switchFailure(error: unknown): SwitchFailure {
  const code = errorBody(error)?.error
  if (error instanceof Error && record(error.cause) && error.cause.status === 409 && typeof code === "string") {
    if (code === "cancelled") return { cancelled: true }
    // Managed account errors carry a code, not user-facing text. Account context errors carry a message.
    const reason = SWITCH_REASONS.find((item) => item === code)
    if (!reason) return {}
    const seconds = errorBody(error)?.retryAfterSeconds
    return typeof seconds === "number" ? { reason, retryAfterSeconds: seconds } : { reason }
  }
  const message = backendText(error)
  return message === undefined ? {} : { error: message }
}

function transientConflict(error: unknown): boolean {
  if (!(error instanceof Error) || !record(error.cause) || error.cause.status !== 409) return false
  const code = errorBody(error)?.error
  return code === "account_busy" || code === "unavailable"
}

function delay(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  const waited = Promise.withResolvers<boolean>()
  const onAbort = () => {
    clearTimeout(timer)
    waited.resolve(false)
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort)
    waited.resolve(true)
  }, ms)
  signal?.addEventListener("abort", onAbort, { once: true })
  return waited.promise
}

async function confirmOrganization(
  ctx: AuthContext,
  client: KiloClient,
  id: string | null,
  current: () => boolean,
  signal?: AbortSignal,
) {
  const load = (): Promise<{ data: ProfileData | null; error?: string; retry: boolean }> =>
    client.kilo.profile({ scope: "policy" }, { throwOnError: true, signal }).then(
      ({ data }) => ({ data: data ?? null, retry: false }),
      (error: unknown) => {
        const retry = transientConflict(error)
        if (!signal?.aborted && !retry)
          console.error("[Kilo New] KiloProvider: Failed to refresh profile after org switch:", error)
        return { data: null, error: backendText(error), retry }
      },
    )
  let read = await load()
  if (read.retry && current() && (await delay(500, signal)) && current()) {
    read = await load()
    if (read.retry && !signal?.aborted)
      console.error("[Kilo New] KiloProvider: Failed to refresh profile after org switch: transient conflict")
  }
  const profile = read.data
  if (!profile || !current()) return { data: read.data, error: read.error, ok: false }
  const version = profileAccountVersion(profile)
  if (version !== undefined) ctx.recordCliAccountVersion?.(version)
  const publish = ctx.broadcastProfile ?? ctx.postMessage
  publish({ type: "profileData", data: profile })
  return {
    data: read.data,
    error: read.error,
    ok:
      (profile.currentOrgId?.toLowerCase() ?? null) === (id?.toLowerCase() ?? null) &&
      (id !== null || !profile.policyOrganization || profile.profile.hasPersonalAccount === true),
  }
}

function failedWrite(error: unknown, signal?: AbortSignal): SwitchWrite {
  if (signal?.aborted) return { ok: false, cancelled: true }
  const failure = switchFailure(error)
  if (!failure.cancelled && !failure.reason)
    console.error("[Kilo New] KiloProvider: Failed to switch organization:", error)
  return { ok: false, ...failure }
}

/**
 * Select the organization in two steps: `start` answers at once when no consent is needed, or with the challenge
 * the CLI waits on. A device code opens in the user's browser and shows in the webview, so a remote or headless
 * host needs no copy-paste; `complete` then waits for the approval. A CLI from before the two steps answers 404 and
 * is switched through its one-request route instead.
 */
async function requestOrganization(
  ctx: AuthContext,
  client: KiloClient,
  id: string | null,
  requestID: string,
  signal?: AbortSignal,
): Promise<SwitchWrite> {
  const flow = ctx.isRemote?.() ? "device" : "auto"
  const started = await client.kilo.organization
    .start({ organizationId: id, scope: "policy", flow }, { throwOnError: true, signal })
    .then(
      ({ data }) => ({ data }),
      (error: unknown) => ({ error }),
    )
  const cancelSwitch = (attemptID?: string) => {
    void client.kilo.organization
      .cancel({ ...(attemptID === undefined ? {} : { attemptID }), scope: "policy" }, { throwOnError: true })
      .catch((error: unknown) =>
        console.error("[Kilo New] KiloProvider: Failed to cancel the organization switch:", error),
      )
  }
  if ("error" in started) {
    const { error } = started
    if (signal?.aborted) {
      if (errorBody(error)?.error !== "account_busy") cancelSwitch()
      return failedWrite(error, signal)
    }
    if (error instanceof Error && record(error.cause) && error.cause.status === 404)
      return client.kilo.organization.set({ organizationId: id, scope: "policy" }, { throwOnError: true, signal }).then(
        ({ data }) => ({ ok: data === true }),
        (error: unknown) => failedWrite(error, signal),
      )
    return failedWrite(error, signal)
  }
  const start = started.data
  if (start.status === "completed") return { ok: true }
  if (signal?.aborted) {
    cancelSwitch(start.attemptID)
    return { ok: false, cancelled: true }
  }
  if (start.kind === "device") {
    void Promise.resolve()
      .then(() => ctx.openExternal?.(start.completeUrl ?? start.url))
      .catch((error: unknown) =>
        console.error("[Kilo New] KiloProvider: Failed to open the organization approval page:", error),
      )
    const challenge: OrganizationSwitchChallengeMessage = {
      type: "organizationSwitchChallenge",
      requestID,
      organizationId: id,
      kind: "device",
      url: start.url,
      ...(start.completeUrl === undefined ? {} : { completeUrl: start.completeUrl }),
      code: start.code,
      expiresAt: start.expiresAt,
    }
    ctx.postMessage(challenge)
  } else {
    // CLI already opened the local browser URL before resolving `start`; notify the webview so it can
    // display waiting status, reopen the page if needed, and let the user cancel a closed tab.
    const challenge: OrganizationSwitchChallengeMessage = {
      type: "organizationSwitchChallenge",
      requestID,
      organizationId: id,
      kind: "browser",
      url: start.url,
    }
    ctx.postMessage(challenge)
  }
  const { attemptID } = start
  return client.kilo.organization.complete({ attemptID, scope: "policy" }, { throwOnError: true, signal }).then(
    ({ data }) => ({ ok: data === true }),
    (error: unknown) => {
      // The CLI also cancels when this request disconnects; the explicit cancel covers a connection kept open.
      if (signal?.aborted) cancelSwitch(attemptID)
      return failedWrite(error, signal)
    },
  )
}

async function reconcileCancelledOrganization(
  ctx: AuthContext,
  client: KiloClient,
  id: string | null,
  version: string | null | undefined,
  current: () => boolean,
) {
  if (!current()) return null
  // The CLI may have committed a selection before the caller lost its reply.
  const read = await confirmOrganization(ctx, client, id, current, AbortSignal.timeout(5_000))
  if (!current()) return null
  const confirmed = profileAccountVersion(read.data)
  if (confirmed !== undefined && confirmed !== version) {
    ctx.invalidateProviderUsage()
    ctx.invalidateProviders()
  }
  return read.data
}

/**
 * The CLI owns policy and browser consent. Publish its confirmed profile, never an optimistic selection.
 */
export async function handleSetOrganization(
  ctx: AuthContext,
  organizationId: string | null,
  requestID: string,
  signal?: AbortSignal,
): Promise<void> {
  const settle = (details: Partial<Omit<OrganizationSwitchResultMessage, "type" | "requestID" | "organizationId">>) => {
    const message: OrganizationSwitchResultMessage = {
      type: "organizationSwitchResult",
      requestID,
      organizationId,
      ok: false,
      data: null,
      ...details,
    }
    ctx.postMessage(message)
  }
  const client = ctx.client
  if (!client) return settle({})
  const generation = ctx.accountGeneration?.()
  const current = () => ownsOrganizationSwitch(ctx, generation)
  if (!current() || signal?.aborted) return settle({ cancelled: true })
  const version = ctx.cliAccountVersion?.()

  console.log("[Kilo New] KiloProvider: Switching organization:", organizationId ?? "personal")
  const write = await requestOrganization(ctx, client, organizationId, requestID, signal)
  if (write.cancelled) {
    const data = await reconcileCancelledOrganization(ctx, client, organizationId, version, current)
    return settle({ cancelled: true, data })
  }
  const active = () => current() && (write.ok || !signal?.aborted)
  if (!active()) return settle({ cancelled: true })
  if (write.ok) {
    ctx.invalidateProviderUsage()
    ctx.invalidateProviders()
    // Disposal refreshes config on every surface; the single read below owns the profile broadcast.
    await ctx
      .disposeGlobal(() => false)
      .catch((error) => {
        console.error("[Kilo New] KiloProvider: Failed to dispose global state after org switch:", error)
      })
  }
  const read = await confirmOrganization(ctx, client, organizationId, active, write.ok ? undefined : signal)
  if (!active()) return settle({ cancelled: true })
  if (write.ok) {
    await finishOrganizationSwitch(ctx, organizationId, read.ok)
    if (!active()) return settle({ cancelled: true })
  }
  const error = write.error ?? read.error
  settle({
    ...write,
    ok: write.ok && read.ok,
    data: read.data,
    ...(error === undefined ? {} : { error }),
  })
}

async function finishOrganizationSwitch(ctx: AuthContext, organizationId: string | null, confirmed: boolean) {
  if (confirmed) {
    // A failure to remember, synchronous or not, must not skip the refresh below.
    try {
      await ctx.rememberWorkspaceOrganization?.(organizationId)
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to remember the workspace organization:", error)
    }
  }
  const refreshed = await Promise.allSettled([
    ctx.fetchAndSendProviders(),
    ctx.fetchAndSendAgents(),
    ctx.fetchAndSendSpeechToTextModels(),
  ])
  for (const result of refreshed) {
    if (result.status === "rejected")
      console.error("[Kilo New] KiloProvider: Org switch refresh failed:", result.reason)
  }
}

/** Handle profile refresh request. */
export async function handleRefreshProfile(ctx: AuthContext): Promise<void> {
  if (!ctx.client) return

  console.log("[Kilo New] KiloProvider: 🔄 Refreshing profile...")
  const generation = ctx.accountGeneration?.()
  const scope = accountScope()
  const version = ctx.cliAccountVersion?.()
  await sendProfile(
    ctx.client,
    (msg) => ctx.postMessage(msg),
    undefined,
    () =>
      ctx.ownsBackend?.() !== false &&
      (generation === undefined || ctx.accountCurrent?.(generation) !== false) &&
      accountScope() === scope &&
      ctx.cliAccountVersion?.() === version,
    ctx.notifyLegacyLogin,
  )
}

async function loadProfile(read: () => ReturnType<KiloClient["kilo"]["profile"]>, canPublish?: () => boolean) {
  const load = () =>
    read().catch((error: unknown) => {
      console.error("[Kilo New] KiloProvider: Profile read failed:", error)
      return undefined
    })
  const result = await load()
  const status = result?.response?.status
  if (result?.data || status === undefined || canPublish?.() === false) return result
  const error = result?.error
  const reason = error && "error" in error ? error.error : undefined
  if (status < 500 && !(status === 409 && (reason === "account_busy" || reason === "unavailable"))) return result
  await new Promise<void>((resolve) => setTimeout(resolve, 500))
  if (canPublish?.() === false) return result
  return load()
}

export function legacyLogin(status: unknown): boolean {
  if (!record(status) || status.legacyAccount !== true || !record(status.uts)) return false
  const uts = status.uts
  return uts.state === "signed_out" || (uts.state === "failed" && uts.version === null)
}

export function inactiveLogin(status: unknown): boolean {
  return record(status) && record(status.uts) && status.uts.state === "failed" && status.uts.reason === "inactive"
}

export function expiredLogin(status: unknown): boolean {
  if (!record(status)) return false
  if (record(status.uts)) return inactiveLogin(status)
  return status.type === "oauth"
}

/** Publish profile status without overwriting details owned by a newer account transition. */
export async function sendProfile(
  client: KiloClient,
  post: (msg: unknown) => void,
  read = () => client.kilo.profile({ scope: "policy" }),
  canPublish?: () => boolean,
  notifyLegacyLogin?: () => void,
): Promise<void> {
  const result = await loadProfile(read, canPublish)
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
  if (expiredLogin(auth?.data)) post({ type: "profileStatus", status: "expired" })
  if (legacyLogin(auth?.data)) notifyLegacyLogin?.()
}
