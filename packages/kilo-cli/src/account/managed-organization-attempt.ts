// The two-step, challenge-aware organization switch on top of `setOrganization`. A switch that needs no approval
// (Personal, a cached policy grant, the silent `/token` mint) or that this host's browser approves completes in
// `startOrganization`. A device challenge returns at once so a client (the VS Code webview) can show the code and
// open the user's own browser, then waits for it in `completeOrganization`. Only a device challenge is returned: a
// browser challenge can still fall back to the device flow when the browser does not open. Exactly one attempt is
// active; a new start, a cancel, an idle timeout, or sign-out aborts it.
import { randomUUID } from "node:crypto"
import { openAccountBrowser } from "./browser"
import {
  ManagedAccountError,
  type ManagedOrganizationChallenge,
  type ManagedOrganizationInteraction,
  type ManagedOrganizationStart,
  type ManagedSetOrganizationResult,
} from "./managed-shared"
import type { OrganizationFlow } from "./uts"

type SetOrganization = (
  org: string | null,
  signal?: AbortSignal,
  expectedVersion?: string,
  interaction?: ManagedOrganizationInteraction,
) => Promise<ManagedSetOrganizationResult>

type Active =
  | { kind: "idle" }
  | {
      kind: "pending"
      id: string
      abort: AbortController
      result: Promise<ManagedSetOrganizationResult>
      timer: NodeJS.Timeout | undefined
    }

/** A pending attempt nobody completes is aborted after this long; the issuer's own challenge expires sooner. */
export const ORGANIZATION_ATTEMPT_IDLE_MS = 15 * 60_000

export function createOrganizationAttempts(
  setOrganization: SetOrganization,
  logout: (signal: AbortSignal) => Promise<void>,
  idleMs = ORGANIZATION_ATTEMPT_IDLE_MS,
) {
  let active: Active = { kind: "idle" }

  function cancelOrganization(attemptID?: string) {
    const current = active
    if (current.kind === "idle" || (attemptID !== undefined && current.id !== attemptID)) return
    active = { kind: "idle" }
    clearTimeout(current.timer)
    current.abort.abort()
  }

  async function startOrganization(
    org: string | null,
    expectedVersion?: string,
    options?: { flow?: OrganizationFlow },
    signal?: AbortSignal,
  ): Promise<ManagedOrganizationStart> {
    signal?.throwIfAborted()
    cancelOrganization()
    const id = randomUUID()
    const abort = new AbortController()
    const challenge = Promise.withResolvers<ManagedOrganizationChallenge>()
    const result = setOrganization(org, abort.signal, expectedVersion, {
      flow: options?.flow ?? "auto",
      open: openAccountBrowser,
      display: (shown) => {
        if (shown.kind === "device") challenge.resolve(shown)
      },
    })
    // The caller's signal owns only the start: once the challenge is returned, `completeOrganization` owns it.
    const stop = () => abort.abort()
    signal?.addEventListener("abort", stop, { once: true })
    const attempt: Extract<Active, { kind: "pending" }> = { kind: "pending", id, abort, result, timer: undefined }
    active = attempt
    // A settled attempt nobody awaits must not surface as an unhandled rejection.
    result.catch(() => undefined)
    try {
      const first = await Promise.race([
        result.then((done) => ({ kind: "completed" as const, done })),
        challenge.promise.then((shown) => ({ kind: "challenge" as const, shown })),
      ])
      if (first.kind === "completed") return { status: "completed", result: first.done }
      // The idle cleanup never keeps the process alive on its own.
      if (active === attempt) attempt.timer = setTimeout(() => cancelOrganization(id), idleMs).unref()
      return { status: "pending", attemptID: id, ...first.shown }
    } catch (error) {
      if (active === attempt) active = { kind: "idle" }
      throw error
    } finally {
      signal?.removeEventListener("abort", stop)
      if (active === attempt && attempt.timer === undefined) active = { kind: "idle" }
    }
  }

  async function completeOrganization(attemptID: string, signal?: AbortSignal) {
    const attempt = active
    if (attempt.kind === "idle" || attempt.id !== attemptID) throw new ManagedAccountError("expired")
    clearTimeout(attempt.timer)
    const stop = () => cancelOrganization(attemptID)
    if (signal?.aborted) stop()
    signal?.addEventListener("abort", stop, { once: true })
    try {
      return await attempt.result
    } finally {
      signal?.removeEventListener("abort", stop)
      if (active === attempt) active = { kind: "idle" }
    }
  }

  return {
    setOrganization,
    startOrganization,
    completeOrganization,
    cancelOrganization,
    /** Sign-out aborts the active attempt first, so no switch can publish into the account being removed. */
    logout: (signal: AbortSignal) => {
      cancelOrganization()
      return logout(signal)
    },
  }
}
