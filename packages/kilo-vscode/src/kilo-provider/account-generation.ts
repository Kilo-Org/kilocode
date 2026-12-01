/**
 * The generation of the Kilo account, shared by every VS Code surface.
 *
 * The CLI account and the profile broadcast are process-wide, so the decision that a held profile answer is still
 * owed must be too: a sign-out or a new commit in the standalone Profile panel supersedes an answer the sidebar is
 * still holding, and the reverse.
 */
let generation = 0
/** Every sign-out request takes a serial, so a failure reconciles only the sign-out it belongs to. */
let signOutSerial = 0
/** Whether the account's last transition was a completed sign-out rather than a commit. */
let signedOut = false

/** The generation a publication starts from. */
export function accountGeneration() {
  return generation
}

/** Claim the account for a commit; the returned generation owns its publications. */
export function claimAccount() {
  signedOut = false
  return ++generation
}

/**
 * Record a sign-out request: it supersedes every publication that started before it, and it interrupts an
 * enrollment still in flight. The returned serial lets its outcome reconcile only its own request.
 */
export function beginSignOut() {
  generation++
  signedOut = true
  return ++signOutSerial
}

/**
 * Reconcile a sign-out outcome. A failure restores the account, but only while no newer sign-out has started:
 * an older failure must not undo the protection a newer sign-out asked for.
 */
export function finishSignOut(serial: number, signedOutNow: boolean) {
  if (serial !== signOutSerial || signedOutNow) return
  generation++
  signedOut = false
}

/** The serial of the newest sign-out request, so an enrollment can tell whether one interrupted it. */
export function currentSignOutSerial() {
  return signOutSerial
}

/** True when the account's last transition was a sign-out, not a commit. */
export function accountSignedOut() {
  return signedOut
}

/** True while `value` still owns the account. */
export function accountCurrent(value: number) {
  return value === generation
}
