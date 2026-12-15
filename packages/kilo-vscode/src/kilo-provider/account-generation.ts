/**
 * The phase of the Kilo account, shared by every VS Code surface.
 *
 * The CLI account and the profile broadcast are process-wide, so the decision that a held profile answer is still
 * owed must be too: a sign-out or a new commit in the standalone Profile panel supersedes an answer the sidebar is
 * still holding, and the reverse.
 *
 * Transitions are recorded where the CLI confirms the account mutation — a resolved callback commits a grant, a
 * resolved credential removal ends one — never around the host cleanup that follows. Host cleanup (global disposal,
 * provider refresh) can finish arbitrarily late; keying the phase to it lets an old sign-out cancel a sign-in the
 * CLI already accepted, or lets a held profile republish an account that is already gone.
 */
export type AccountPhase =
  | { kind: "signed-in"; generation: number }
  | { kind: "signed-out"; generation: number }
  | { kind: "signing-out"; generation: number; serial: number }
  | { kind: "reconnecting"; generation: number; attemptID?: string }

let generation = 0
/** Whether the last CLI-confirmed account mutation was a sign-out rather than a commit. */
let signedOut = false
/** Every sign-out request takes a serial, so its outcome reconciles only the request it belongs to. */
let lastSerial = 0
/** Completed sign-outs: a sign-in must outlive none of them, while a failed request changes nothing. */
let completedWins = 0
/** The newest request serial confirmed gone, so a delayed response is not mistaken for a newer sign-out. */
let completedSerial = 0
/** Sign-out lifecycle transitions, so a read can tell a sign-out epoch change from a newer commit claim. */
let signOutTransitions = 0
/** Last CLI account version actually observed: a grant version, null for signed out, or undefined when unknown. */
let observedCliVersion: string | null | undefined
/** The reconnect flow in flight and the exact CLI attempt it has named, if it has named one yet. */
let reconnecting: { generation: number; attemptID?: string } | undefined

interface PendingSignOut {
  /** The generation this request began at, so a late failure can tell whether a claim followed it. */
  generation: number
  settled: Promise<void>
  settle: () => void
}

const pending = new Map<number, PendingSignOut>()
const transitions = new Set<symbol>()
const listeners = new Set<() => void>()
let scope = 0

/** An account-dependent read cannot start while a credential or organization change is in flight. */
export function accountScope(): number | undefined {
  if (pending.size || reconnecting || transitions.size) return undefined
  return scope
}

export function onAccountScopeChanged(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function changed() {
  scope++
  for (const listener of listeners) listener()
}

export async function withAccountTransition<T>(run: () => Promise<T>): Promise<T> {
  const token = Symbol()
  transitions.add(token)
  changed()
  try {
    return await run()
  } finally {
    if (transitions.delete(token)) changed()
  }
}

/** The generation a publication starts from. */
export function accountGeneration() {
  return generation
}

/** The current account phase: a sign-out in flight outranks a reconnect, which outranks the confirmed state. */
export function accountPhase(): AccountPhase {
  const latest = [...pending.keys()].at(-1)
  if (latest !== undefined) return { kind: "signing-out", generation, serial: latest }
  if (reconnecting !== undefined)
    return {
      kind: "reconnecting",
      generation,
      ...(reconnecting.attemptID === undefined ? {} : { attemptID: reconnecting.attemptID }),
    }
  return signedOut ? { kind: "signed-out", generation } : { kind: "signed-in", generation }
}

/** True while `value` still owns the account. */
export function accountCurrent(value: number) {
  return value === generation
}

/** Claim the account for a commit the CLI confirmed; the returned generation owns its publications. */
export function claimAccount() {
  signedOut = false
  reconnecting = undefined
  const current = ++generation
  changed()
  return current
}

/**
 * Begin a reconnect flow inside the account phase: it supersedes every publication that started before it,
 * and a sign-out or newer flow supersedes it in turn through the same generation. The returned generation
 * is the flow's token; only answers still current under it may publish.
 */
export function beginReconnect() {
  const current = ++generation
  reconnecting = { generation: current }
  changed()
  return current
}

/** Name the exact CLI attempt a reconnect flow owns, only while that flow is still the current one. */
export function nameReconnectAttempt(token: number, attemptID: string) {
  if (reconnecting?.generation === token) reconnecting.attemptID = attemptID
}

/** End a reconnect flow without a commit, superseding its late answers. A stale token ends nothing. */
export function endReconnect(token: number) {
  if (reconnecting?.generation !== token) return
  reconnecting = undefined
  generation++
  changed()
}

/** The account phase a flow is about to act on, so a later claim can prove nothing moved since. */
export type AccountPhaseSnapshot = {
  generation: number
  signOutEpoch: number
  signedOut: number
  completed: number
}

export function accountPhaseSnapshot(): AccountPhaseSnapshot {
  return { generation, signOutEpoch: signOutTransitions, signedOut: completedWins, completed: completedSerial }
}

/**
 * Claim the account only if no sign-out and no newer commit landed since `basis` was read. Publication of a
 * flow's own grant must not steal ownership from a transition that happened in between.
 */
export function claimFrom(basis: AccountPhaseSnapshot): number | undefined {
  if (generation !== basis.generation) return undefined
  if (
    signOutTransitions !== basis.signOutEpoch ||
    completedWins !== basis.signedOut ||
    completedSerial !== basis.completed
  )
    return undefined
  return claimAccount()
}

/**
 * Record a sign-out request: it supersedes every publication that started before it, but it does not yet change
 * the confirmed account state. The returned serial orders its outcome against everything that follows.
 */
export function beginSignOut() {
  generation++
  const serial = ++lastSerial
  const { promise, resolve } = Promise.withResolvers<void>()
  pending.set(serial, { generation, settled: promise, settle: resolve })
  signOutTransitions++
  changed()
  return serial
}

/**
 * Record the account mutation a sign-out performed. Call this where the mutation was confirmed, before any host
 * cleanup, or a sign-in the CLI accepts during that cleanup is cancelled by the stale request.
 *
 * A completed sign-out always supersedes what came before it, whichever request it belongs to. A failure
 * reconciles only its own request: while a newer sign-out is in flight it changes nothing, and a sign-in that
 * claimed the account after the request began is newer than the failure, so its claim stands.
 */
export function completeSignOut(serial: number, gone: boolean) {
  const request = pending.get(serial)
  pending.delete(serial)
  if (request !== undefined || gone) signOutTransitions++
  if (gone) {
    generation++
    signedOut = true
    completedWins++
    completedSerial = Math.max(completedSerial, serial)
  } else if (request !== undefined && serial === lastSerial && generation === request.generation) {
    // Nothing claimed or completed since this request began: close its epoch so reads captured while it was in
    // flight cannot publish into the restored account.
    generation++
  }
  request?.settle()
  if (request !== undefined || gone) changed()
}

/** The count of completed sign-outs, so an enrollment can tell whether one interrupted it. */
export function signedOutCount() {
  return completedWins
}

/** The newest sign-out request serial, whether or not its response has arrived. */
export function signOutSerial() {
  return lastSerial
}

/** The newest sign-out request serial confirmed gone. */
export function completedSignOutSerial() {
  return completedSerial
}

/** Bumped whenever a sign-out begins or settles, but not when a sign-in claims the account. */
export function signOutEpoch() {
  return signOutTransitions
}

/** The last CLI account version actually observed, or undefined when the CLI has not supplied one. */
export function cliAccountVersion() {
  return observedCliVersion
}

/**
 * Record a CLI account snapshot. Missing versions are unknown and deliberately never compare equal to a
 * snapshot, including another missing version; callers fall back to the profile identity they just read.
 */
export function recordCliAccountVersion(version: string | null | undefined) {
  if (version === undefined) return false
  const moved = observedCliVersion !== version
  observedCliVersion = version
  signedOut = version === null
  if (moved) changed()
  return true
}

/** True only for an explicitly supplied version matching the last CLI snapshot actually observed. */
export function cliAccountVersionIs(version: string | null | undefined) {
  return version !== undefined && observedCliVersion === version
}

/**
 * Wait until no sign-out is in flight. Sign-in decisions key on the confirmed account state, so a commit or a
 * failure that lands while a sign-out is still at the CLI waits for that request's outcome instead of guessing
 * whether the grant it is about to publish (or report as failed) still exists.
 */
export async function awaitSignOutSettlement(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all([...pending.values()].map((request) => request.settled))
  }
}

/** Reset the shared account phase. Tests only: the real phase is process-wide and never resets. */
export function resetAccountForTests() {
  generation = 0
  signedOut = false
  lastSerial = 0
  completedWins = 0
  completedSerial = 0
  signOutTransitions = 0
  observedCliVersion = undefined
  reconnecting = undefined
  for (const request of pending.values()) request.settle()
  pending.clear()
  transitions.clear()
  scope++
}
