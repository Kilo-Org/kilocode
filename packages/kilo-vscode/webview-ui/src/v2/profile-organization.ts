// The organization switch of the profile panel: the picker's value namespace, one correlated attempt, and its
// outcome. A switch belongs to the account that made it (version when the issuer provides one, else its display
// email), so another account never inherits its refusal, and a committed selection is a warning, never a Retry.
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createSignal } from "solid-js"
import type { ProfileData } from "./profile-account"

/** The picker's value namespace: no organization ID can collide with Personal or the unselected placeholder. */
export const PERSONAL_SELECTION = "personal"
export const ORG_SELECTION = "org:"
export const UNSELECTED_SELECTION = "unselected"
export const organizationSelection = (id: string) => ORG_SELECTION + id

/** What the account currently shows: `null` is Personal only when the account still has one. */
export const selectionOf = (profile: ProfileData["profile"] | undefined) => {
  if (profile === undefined) return undefined
  if (profile.organizationID !== null) return organizationSelection(profile.organizationID)
  return profile.hasPersonalAccount === false ? UNSELECTED_SELECTION : PERSONAL_SELECTION
}

/**
 * The default or remembered SSO organization to authorize right after sign-in completes, or `undefined` when an
 * organization is already active or the target is not offered by the profile.
 */
export function pendingLoginOrganization(
  data: ProfileData,
  status: KiloGatewayRpc.AuthStatus | undefined,
): string | undefined {
  if (data.profile.organizationID !== null || status?.uts?.state !== "signed_in") return undefined
  const id = status.uts.pendingOrganizationID
  if (!id) return undefined
  return data.profile.organizations.some((item) => item.id === id) ? id : undefined
}

/** The account a request belongs to: its version when the issuer provides one, else its display email. */
export type Owner = { email: string | undefined; version: string | undefined }

const sameOwner = (shown: ProfileData | undefined, owner: Owner) =>
  shown !== undefined &&
  (owner.version !== undefined ? shown.profile.accountVersion === owner.version : shown.profile.email === owner.email)

/** One correlated switch attempt and its outcome. */
export type OrgSwitchState =
  | { kind: "idle" }
  | { kind: "switching"; id: number; target: string; email: string | undefined; version: string | undefined }
  /**
   * The organization needs the user's approval in their own browser (SSO through the device flow, e.g. on a remote
   * host): the code and where to enter it. The current account stays active until the approval lands.
   */
  | {
      kind: "challenge"
      id: number
      attemptID: string
      target: string
      email: string | undefined
      version: string | undefined
      url: string
      completeUrl?: string
      code: string
      expiresAt?: number
    }
  /** `organization.set` has already returned; post-RPC reconciliation is running and no longer cancellable. */
  | { kind: "reconciling"; id: number; target: string; email: string | undefined; version: string | undefined }
  | {
      kind: "failed"
      target: string
      origin: string | null
      email: string | undefined
      version: string | undefined
      message: string
    }
  /** The selection committed; this is what still needs attention. It never offers a mutation Retry. */
  | { kind: "warning"; email: string | undefined; accountVersion: string | undefined; message: string }

// A real Gateway refusal is a `{ type, message }` object with a declared error name, and its message is the server's
// fixed, actionable sentence (e.g. the device-flow hint when the browser could not open). A transport, decoding or
// unknown error is not a user-facing sentence: its message may carry raw HTTP or content-type text, so it yields an
// empty string and the view renders its translated fallback.
const ORG_REFUSALS: Record<string, true> = {
  failed: true,
  unauthorized: true,
  not_available_in_this_mode: true,
}

function rpcMessage(error: unknown) {
  if (typeof error !== "object" || error === null || !("type" in error)) return ""
  if (typeof error.type !== "string" || !Object.hasOwn(ORG_REFUSALS, error.type)) return ""
  return "message" in error && typeof error.message === "string" ? error.message.trim() : ""
}

// The version the server published for a committed switch, when it could report one.
function committedVersion(error: unknown) {
  if (typeof error !== "object" || error === null || !("data" in error)) return undefined
  const data = error.data
  return typeof data === "object" && data !== null && "accountVersion" in data && typeof data.accountVersion === "string"
    ? data.accountVersion
    : undefined
}

// `organization.set` publishes the selection even when finishing the switch failed (`catalog`, `revocation`).
function committed(error: unknown) {
  if (typeof error !== "object" || error === null || !("data" in error)) return false
  const data = error.data
  return typeof data === "object" && data !== null && "committed" in data && data.committed === true
}

export type OrganizationSwitchHost = {
  data: () => ProfileData | null | undefined
  sync: (input: { committed: boolean; beforeVersion: string | undefined; target: string }) => Promise<void>
  report: (error: unknown) => void
  signingOut: () => boolean
  disposed: () => boolean
  /** `organization.start`: completes a switch that needs no approval, or returns its device challenge. */
  start: (input: {
    organizationID: string | null
    accountVersion?: string
    signal?: AbortSignal
  }) => Promise<KiloGatewayRpc.OrganizationStart>
  /** `organization.complete`: waits for the approval of a pending attempt; aborting `signal` cancels it. */
  complete: (input: { attemptID: string; signal?: AbortSignal }) => Promise<unknown>
  /** `organization.cancel`: abandons the pending attempt on the server. */
  abandon: (attemptID: string) => void
  /** Opens a URL in the user's own browser (the local machine, also for a remote workspace). */
  open: (url: string) => void
  /**
   * Persists the confirmed selection for this workspace, with the target organization's own name (never the name of
   * the organization the view showed before). Called only after the switch committed.
   */
  persist?: (organizationID: string | null, organizationName?: string) => void
}

// The switched-to organization's name: its own entry in the listed organizations, or the shown profile's name only
// once that profile already reports the target. The view can still show the previous organization's name here.
function nameOf(data: ProfileData | null | undefined, organizationID: string | null) {
  if (organizationID === null) return undefined
  const listed = data?.profile.organizations.find((org) => org.id === organizationID)?.name?.trim()
  if (listed) return listed
  return data?.profile.organizationID === organizationID ? data.profile.organizationName : undefined
}

export type OrganizationSwitch = {
  state: () => OrgSwitchState
  reconcile: (next: ProfileData | null) => void
  reset: () => void
  switchTo: (organizationID: string | null) => Promise<void>
  cancel: () => void
  retry: () => Promise<void> | undefined
}

export function createOrganizationSwitch(host: OrganizationSwitchHost): OrganizationSwitch {
  const [state, setState] = createSignal<OrgSwitchState>({ kind: "idle" })
  let attempt = 0
  let controller: AbortController | undefined

  // A failure belongs to the account it was read from, so a replaced account or a moved selection retires it. A
  // switch in flight is owned by its own attempt: a publication (a server event, a refresh, a transient clear) never
  // retires it, and a confirmed sign-out retires it next to the reset of its attempt. A committed switch's warning
  // survives a moved selection: the selection is exactly what committed; only another account retires it.
  const reconcile = (next: ProfileData | null) => {
    if (next === null) return
    const phase = state()
    if (phase.kind === "failed") {
      if (!sameOwner(next, phase) || selectionOf(next.profile) !== phase.origin) setState({ kind: "idle" })
      return
    }
    if (
      phase.kind === "warning" &&
      (phase.accountVersion === undefined
        ? phase.email !== next.profile.email
        : phase.accountVersion !== next.profile.accountVersion)
    )
      setState({ kind: "idle" })
  }

  // A sign-in, sign-out or confirmed account change cancels the switch state; its late result is dropped by the id.
  const reset = () => {
    ++attempt
    controller?.abort()
    controller = undefined
    if (state().kind !== "idle") setState({ kind: "idle" })
  }

  // The outcome of one settled attempt, applied only for the account that made it. A committed switch is a warning
  // even when its first follow-up read fails: only a confirmed sign-out (not an outage) retires it.
  const settle = (input: Owner & { id: number; target: string; before: string | undefined; refusal: unknown }) => {
    if (host.disposed() || input.id !== attempt) return
    const shown = host.data()
    const message = rpcMessage(input.refusal)
    if (committed(input.refusal)) {
      // The warning belongs to the account that switched: another account replacing it drops the warning, and a
      // transient clear keeps it under the requester's owner so a later publication can retire it.
      const version = committedVersion(input.refusal)
      // A failed follow-up read keeps the pre-switch snapshot visible; that snapshot still belongs to this switch.
      if (
        shown !== null &&
        shown !== undefined &&
        !sameOwner(shown, { email: input.email, version }) &&
        !sameOwner(shown, input)
      )
        return setState({ kind: "idle" })
      return setState({ kind: "warning", email: input.email, accountVersion: version, message })
    }
    if (input.refusal === undefined) return setState({ kind: "idle" })
    if (shown === null || shown === undefined || !sameOwner(shown, input)) return setState({ kind: "idle" })
    const moved = selectionOf(shown.profile)
    // A refusal whose request did settle the choice needs no failure notice.
    if (moved === input.target && input.before !== input.target) return setState({ kind: "idle" })
    setState({
      kind: "failed",
      target: input.target,
      origin: moved ?? null,
      email: shown?.profile.email ?? input.email,
      version: input.version,
      message,
    })
  }

  // One organization switch: the picker's generation travels with the choice, so a concurrent switch rejects this
  // stale one, and only the outcome of the account that made the request lands.
  const switchTo = async (organizationID: string | null) => {
    const phase = state().kind
    if (host.disposed() || host.signingOut() || (phase !== "idle" && phase !== "failed" && phase !== "warning")) return
    const id = ++attempt
    const mine = new AbortController()
    controller = mine
    const owner = host.data() ?? null
    const target = organizationID === null ? PERSONAL_SELECTION : organizationSelection(organizationID)
    const correlation = {
      target,
      email: owner?.profile.email,
      version: owner?.profile.accountVersion,
      before: selectionOf(owner?.profile),
    }
    setState({ kind: "switching", id, ...correlation })
    let refusal: unknown
    try {
      const started = await host.start({ organizationID, accountVersion: correlation.version, signal: mine.signal })
      if (started.status === "pending") await approve(id, correlation, started, mine.signal)
    } catch (error) {
      refusal = error
    }
    if (controller === mine) controller = undefined
    if (host.disposed() || id !== attempt) return
    const didCommit = refusal === undefined || committed(refusal)
    // The switch committed (success, or a committed refusal): persist this workspace's choice. A Deny or cancel
    // never reaches here, so the saved selection — and this window's server — stay on the current organization.
    if (didCommit) host.persist?.(organizationID, nameOf(host.data(), organizationID))
    // `organization.set` has settled; leave the cancellable phase before running post-RPC reconciliation.
    setState({ kind: "reconciling", id, ...correlation })
    // Reuse any refresh `provider.updated` already started for this switch; otherwise refresh once so refusals
    // and delayed server events still reconcile the shown account.
    try {
      await host.sync({ committed: didCommit, beforeVersion: correlation.version, target: correlation.target })
    } catch (error) {
      host.report(error)
    }
    settle({ id, ...correlation, refusal })
  }

  // A device challenge: open the prefilled verification page in the user's own browser at once, show the code, and
  // wait for the approval. A switch cancelled meanwhile abandons the server's attempt instead of showing it.
  const approve = async (
    id: number,
    correlation: Owner & { target: string },
    challenge: KiloGatewayRpc.OrganizationChallenge,
    signal: AbortSignal,
  ) => {
    if (id !== attempt || signal.aborted) return host.abandon(challenge.attemptID)
    const { attemptID, url, completeUrl, code, expiresAt } = challenge
    host.open(completeUrl ?? url)
    setState({ kind: "challenge", id, ...correlation, attemptID, url, completeUrl, code, expiresAt })
    await host.complete({ attemptID, signal })
  }

  // Cancels the in-flight switch: aborting the signal stops the pending loopback or device poll on the host, a
  // pending challenge is abandoned on the server, and bumping the attempt drops any late result so the current
  // account stays active and usable.
  const cancel = () => {
    const phase = state()
    if (phase.kind !== "switching" && phase.kind !== "challenge") return
    ++attempt
    controller?.abort()
    controller = undefined
    if (phase.kind === "challenge") host.abandon(phase.attemptID)
    setState({ kind: "idle" })
  }

  const retry = () => {
    const phase = state()
    if (phase.kind !== "failed") return
    return switchTo(phase.target === PERSONAL_SELECTION ? null : phase.target.slice(ORG_SELECTION.length))
  }

  return { state, reconcile, reset, switchTo, cancel, retry }
}
