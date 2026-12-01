/**
 * The generation of the Kilo account, shared by every VS Code surface.
 *
 * The CLI account and the profile broadcast are process-wide, so the decision that a held profile answer is still
 * owed must be too: a sign-out or a new commit in the standalone Profile panel supersedes an answer the sidebar is
 * still holding, and the reverse.
 */
let generation = 0
/** Bumped by every sign-out, so a sign-in that was in flight cannot reclaim an account someone signed out of. */
let signOuts = 0
/** Whether the account's last transition was a sign-out rather than a commit. */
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

/** End the current claim: a sign-out supersedes every publication that started before it. */
export function supersedeAccount() {
  generation++
  signOuts++
  signedOut = true
}

/** The sign-out count a sign-in must outlive: a sign-out during its enrollment owns the account. */
export function signOutToken() {
  return signOuts
}

/** True when the account's last transition was a sign-out, not a commit. */
export function accountSignedOut() {
  return signedOut
}

/** True while `value` still owns the account. */
export function accountCurrent(value: number) {
  return value === generation
}
