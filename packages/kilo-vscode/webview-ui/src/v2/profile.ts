// The Kilo account for main's ProfileView, on native v2 APIs: the `kilocode.gateway` RPC reads the account and
// switches the team, the `kilo` integration's OAuth method signs in (device authorization, as the TUI connect
// dialog), and signing out uses the gateway's `auth.logout` for the managed CLI account while a legacy account still
// removes its Kilo credentials. createData reloads models and providers on the integration and model events these
// cause, so the prompt's model selector follows without extra work here.
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { ProviderUsage } from "@opencode/schema/kilocode/provider-usage"
import type { Integration } from "@opencode/schema"
import { createSignal, onCleanup } from "solid-js"
import { useV2, type V2 } from "./client"
import { throttleCause } from "./oauth"
import { accountAction, readProfile, type ProfileData, type ProfileRead, type ProfileStatus } from "./profile-account"

export type { ProfileData, ProfileStatus }

const KILO = "kilo"
const POLL = 1000
const OFFER_POLL = 2_000
const CLEANUP_POLLS = 5
const EXACT_SETTLEMENT_TIMEOUT = 10_000

type DeviceMode = "login" | "reconnect"
type DeviceFlow = { flow: number; mode: DeviceMode }
type ConnectResult = { attemptID: string; url: string; instructions: string; time: { expires: number } }
type Challenge = { code?: string; verificationUrl: string; expires: number }
type Held = DeviceFlow & { attemptID: string; confirmation: Integration.ManagedConfirmation }
type HeldPhase = Held & { status: "held"; retry?: "confirm" | "status" }
export type ReconnectSettlement = DeviceFlow & {
  status: "settling"
  attemptID: string
  /** Who owns the stop: the user's Cancel, an expired attempt, or a transport recovery that never cancelled. */
  reason: "stop" | "expired" | "recover"
  /** The device challenge a transport recovery keeps so its pending card and poll can resume. */
  challenge?: Challenge
  step: "ready" | "deleting" | "checking" | "cleanup" | "checking-cleanup"
}
type DeviceAuthState =
  | { status: "idle" }
  | (DeviceFlow & { status: "initiating" })
  | (DeviceFlow & { status: "stopping-connect" })
  | (DeviceFlow & { status: "success" })
  | (DeviceFlow & { status: "cancelled"; attemptID?: string })
  | (DeviceFlow & { status: "pending"; attemptID: string; challenge: Challenge })
  | HeldPhase
  | (Held & { status: "confirming" })
  | ReconnectSettlement
  | (DeviceFlow & { status: "error"; error?: string; rateLimitedSeconds?: number })

/** The picker's value namespace: no organization ID can collide with Personal or the unselected placeholder. */
const PICKER_PERSONAL = "personal"
const PICKER_ORG = "org:"
const pickerOf = (organizationID: string | null) =>
  organizationID === null ? PICKER_PERSONAL : PICKER_ORG + organizationID

/** The organization switch of the profile panel: one correlated attempt, then its outcome. */
export type OrgSwitchState =
  | { kind: "idle" }
  | { kind: "switching"; id: number; target: string; email: string | undefined }
  /** A refusal the user can retry: `origin` is the picker value the account still shows. */
  | { kind: "failed"; target: string; origin: string | null; email: string | undefined; message: string }
  /** The selection committed; this is what still needs attention. It never offers a mutation Retry. */
  | { kind: "warning"; email: string | undefined; message: string }

function live(
  phase: DeviceAuthState,
): phase is Extract<
  DeviceAuthState,
  { status: "initiating" | "stopping-connect" | "pending" | "held" | "confirming" | "settling" }
> {
  return (
    phase.status === "initiating" ||
    phase.status === "stopping-connect" ||
    phase.status === "pending" ||
    phase.status === "held" ||
    phase.status === "confirming" ||
    phase.status === "settling"
  )
}

function eligible(status: KiloGatewayRpc.AuthStatus | undefined) {
  if (status?.legacyAccount !== true) return false
  const managed = status.uts
  if (managed?.state === "signed_out") return managed.version === null
  if (managed?.state !== "failed") return false
  switch (managed.reason) {
    case "account_mismatch":
    case "cancelled":
    case "denied":
    case "expired":
    case "rate_limited":
      return true
    default:
      return false
  }
}

function managedBusy(status: KiloGatewayRpc.AuthStatus | undefined) {
  const managed = status?.uts
  return managed?.state === "pending" || (managed?.state === "failed" && managed.reason === "revocation_pending")
}

function isMissingAttempt(error: unknown, attemptID: string) {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "IntegrationAttemptNotFoundError" &&
    "attemptID" in error &&
    error.attemptID === attemptID &&
    "integrationID" in error &&
    error.integrationID === KILO
  )
}

export type DeviceAuthStatus = Extract<
  DeviceAuthState,
  { status: "initiating" | "success" | "cancelled" | "error" | "pending" }
>["status"]

export function createProfile(v2: V2 = useV2()): Profile {
  const location = { directory: v2.directory }
  const rpc = v2.api.rpc(KiloGatewayRpc.Definition)
  const usageRpc = v2.api.rpc(ProviderUsage.Definition)
  /** `undefined` while loading, `null` when signed out. */
  const [data, setData] = createSignal<ProfileData | null>()
  /** Why the latest profile read failed: a rejected OAuth login, or an outage that could not complete. */
  const [profileStatus, setProfileStatus] = createSignal<ProfileStatus>()
  const [auth, setAuth] = createSignal<DeviceAuthState>({ status: "idle" })
  const [usage, setUsage] = createSignal<ProviderUsage.Info>()
  const [usageLoading, setUsageLoading] = createSignal(false)
  const [usageError, setUsageError] = createSignal<string>()
  const [cleanupRetrying, setCleanupRetrying] = createSignal(false)
  const [offer, setOffer] = createSignal<number>()
  const [orgSwitch, setOrgSwitch] = createSignal<OrgSwitchState>({ kind: "idle" })
  const [leaving, setLeaving] = createSignal(false)
  let orgAttempt = 0
  let generation = 0
  let readGeneration = 0
  // Owner tokens for account observations: probes publish in dispatch order, and only while no later refresh
  // has published; a refresh publishes only while its own read is current and nothing invalidated it.
  let observation = 0
  let applied = 0
  let published = 0
  let invalidated = 0
  let issuer: "legacy" | "managed" | undefined
  let refreshing: number | undefined
  let visibility = 0
  let visible = false
  let watchingOffer = false
  let observingOffer = false
  let offerTimer: ReturnType<typeof setTimeout> | undefined
  let usageGeneration = 0
  let held = false
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let connecting: { flow: number; done: Promise<void> } | undefined
  let cancelling: Promise<boolean> | undefined
  let signingOut: Promise<void> | undefined

  // A failure belongs to the account it was read from, so a replaced account or a moved selection retires it. A
  // switch in flight is owned by its own attempt: a publication (a server event, a refresh, a transient clear) never
  // retires it, and a confirmed sign-out retires it next to the reset of its attempt. A committed switch's warning
  // survives a moved selection: the selection is exactly what committed; only another account retires it.
  const publish = (next: ProfileData | null) => {
    setData(next)
    if (next === null) return
    const phase = orgSwitch()
    const email = next.profile.email
    if (phase.kind === "failed") {
      if (phase.email !== email || pickerOf(next.profile.organizationID) !== phase.origin)
        setOrgSwitch({ kind: "idle" })
      return
    }
    if (phase.kind === "warning" && phase.email !== email) setOrgSwitch({ kind: "idle" })
  }

  // A sign-in, sign-out or account change cancels the switch state; its late result is dropped by the attempt id.
  const resetOrgSwitch = () => {
    ++orgAttempt
    if (orgSwitch().kind !== "idle") setOrgSwitch({ kind: "idle" })
  }

  const authStatus = (options?: { signal?: AbortSignal }) => rpc.authStatus({}, { location, ...options })
  // Whether this server connection carries the managed issuer, as its last successful account read showed.
  const noteIssuer = (status: KiloGatewayRpc.AuthStatus) => {
    issuer = status.uts === undefined ? "legacy" : "managed"
  }
  // A connection already known to be legacy sends the ordinary Connect without an unbounded preflight.
  const preflight = async (mode: DeviceMode): Promise<KiloGatewayRpc.AuthStatus | undefined> => {
    if (mode === "login" && issuer === "legacy") return undefined
    return authStatus().then(
      (value) => {
        noteIssuer(value)
        return value
      },
      (error: unknown) => {
        // A rejected read on a known legacy connection still starts the ordinary Connect; an unknown mode never guesses.
        if (mode !== "login" || issuer !== "legacy") throw error
        return undefined
      },
    )
  }
  const hideOffer = () => {
    setOffer(undefined)
    // A reconnect notice is only meaningful while its offer is shown; never leave it standing alone.
    if (profileStatus() === "reconnect") setProfileStatus(undefined)
  }
  const clearOffer = () => {
    watchingOffer = false
    hideOffer()
    clearTimeout(offerTimer)
    offerTimer = undefined
  }

  const updateOffer = (current: KiloGatewayRpc.AuthStatus | undefined) => {
    if (signingOut || auth().status !== "idle" || data() !== null) return clearOffer()
    if (eligible(current)) {
      watchingOffer = true
      setOffer((previous) => previous ?? ++generation)
    } else {
      if (!watchingOffer || !managedBusy(current)) return clearOffer()
      hideOffer()
    }
    scheduleOfferObservation()
  }

  const showSnapshot = (next: ProfileRead, current: KiloGatewayRpc.AuthStatus | undefined, phase: DeviceAuthState) => {
    if (next.kind === "ok") {
      publish(next.data)
      setProfileStatus(undefined)
      if ((phase.status === "cancelled" || phase.status === "error") && phase.mode === "login")
        setAuth({ status: "idle" })
    } else if (next.kind === "unavailable") {
      const shown = data()
      const version = current?.uts?.state === "signed_in" ? current.uts.version : undefined
      if (shown === undefined || (version !== undefined && shown?.profile.accountVersion !== version)) publish(null)
      setProfileStatus("unavailable")
    } else {
      publish(null)
      // A confirmed signed-out, expired or legacy account cannot finish a switch: drop its attempt with its state.
      resetOrgSwitch()
      setProfileStatus(next.kind === "expired" ? "expired" : next.kind === "reconnect" ? "reconnect" : undefined)
    }
    if (phase.status === "success") setAuth({ status: "idle" })
    updateOffer(current)
  }

  const readSnapshot = async () => {
    let current: KiloGatewayRpc.AuthStatus | undefined
    const next = await readProfile({
      authStatus: async () => {
        current = undefined
        current = await authStatus()
        noteIssuer(current)
        return current
      },
      profile: () => rpc.profile({}, { location }),
      balance: () => rpc.balance({}, { location }),
      kiloPass: () => rpc.kiloPass({}, { location }),
    })
    return { next, current }
  }

  // All account display goes through this path, independently of which integration attempt completed.
  const refresh = async (manual = false) => {
    if (disposed || signingOut) return
    const phase = auth()
    if (live(phase)) return
    const read = (refreshing = ++readGeneration)
    const epoch = invalidated
    // An explicit refresh owns publication over every probe dispatched before it.
    if (manual) applied = ++observation
    try {
      const { next, current } = await readSnapshot()
      if (disposed || read !== readGeneration || epoch !== invalidated || auth() !== phase || signingOut) return
      published = read
      showSnapshot(next, current, phase)
    } finally {
      if (refreshing === read) refreshing = undefined
    }
  }

  const applyAccountStatus = (current: KiloGatewayRpc.AuthStatus) => {
    const action = accountAction(data(), current, held, profileStatus())
    held = action === "hold"
    updateOffer(current)
    if (action !== "refresh" && action !== "clear") {
      // A newer managed transition can invalidate the incoming snapshot without changing the painted account.
      const signedOut = current.uts?.state === "signed_out" && current.uts.version === null
      const inactive = current.uts?.state === "failed" && current.uts.reason === "inactive"
      if (refreshing === readGeneration && (signedOut || inactive || managedBusy(current))) ++invalidated
      return
    }
    if (current.uts) publish(null)
    loadUsage(true)
    return refresh()
  }

  onCleanup(
    v2.data.on("provider.updated", (event) => {
      if (event.location?.directory !== v2.directory) return
      hideOffer()
      const phase = auth()
      if (disposed || signingOut || live(phase)) return
      // A newer observation owns the first publication too, even when there is no painted account to compare.
      if (data() === undefined) return void refresh().catch(v2.report)
      // A newer observation owns the account whenever it applies; a later probe alone does not supersede it,
      // and a probe stays eligible across the refresh an earlier probe started until that refresh publishes.
      const read = readGeneration
      const token = ++observation
      void authStatus()
        .then((current) => {
          if (disposed || read < published || token <= applied || auth() !== phase || signingOut) return
          applied = token
          noteIssuer(current)
          return applyAccountStatus(current)
        })
        .catch(v2.report)
    }),
  )

  // An external flow can displace an offer before settling without provider.updated. Follow it while visible.
  function scheduleOfferObservation() {
    if (disposed || !visible || !watchingOffer || observingOffer || offerTimer !== undefined) return
    offerTimer = setTimeout(() => {
      offerTimer = undefined
      void observeOffer()
    }, OFFER_POLL)
  }

  async function observeOffer() {
    if (disposed || !visible || !watchingOffer || observingOffer) return
    if (refreshing === readGeneration) return scheduleOfferObservation()
    const read = readGeneration
    const token = ++observation
    const showing = visibility
    observingOffer = true
    try {
      const current = await authStatus()
      if (disposed || showing !== visibility || read < published || token <= applied) return
      applied = token
      noteIssuer(current)
      await applyAccountStatus(current)
    } catch (error) {
      if (!disposed && showing === visibility && read >= published && token > applied) v2.report(error)
    } finally {
      observingOffer = false
      scheduleOfferObservation()
    }
  }

  const oauth = v2.api.integration.oauth
  const attempt = (attemptID: string) => ({ integrationID: KILO, attemptID, location })

  const fail = (flow: DeviceFlow, extra: { error?: string; rateLimitedSeconds?: number } = {}) => {
    setAuth({ status: "error", flow: flow.flow, mode: flow.mode, ...extra })
  }

  const complete = (flow: DeviceFlow) => {
    // This proves the attempt completed, not the identity of the independently current account.
    setAuth(flow.mode === "reconnect" ? { status: "idle" } : { status: "success", flow: flow.flow, mode: flow.mode })
    loadUsage(true)
    void refresh().catch(v2.report)
  }

  const refuse = (flow: DeviceFlow, result: Extract<Integration.AttemptStatus, { status: "failed" | "expired" }>) => {
    fail(
      flow,
      flow.mode === "reconnect" ? {} : { error: result.status === "failed" ? result.message : "Authorization expired" },
    )
  }

  // Show the exact hold a reconnect must approve; false when the reply cannot name the account.
  const hold = (phase: DeviceFlow & { attemptID: string }, confirmation: Integration.ManagedConfirmation): boolean => {
    if (typeof confirmation?.email !== "string" || typeof confirmation.displayName !== "string") return false
    const { email, displayName, name } = confirmation
    setAuth({
      status: "held",
      mode: phase.mode,
      flow: phase.flow,
      attemptID: phase.attemptID,
      confirmation: { email, displayName, ...(typeof name === "string" && { name }) },
    })
    return true
  }

  const poll = async (pending: Extract<DeviceAuthState, { status: "pending" }>) => {
    try {
      const { data: result } = await oauth.status(attempt(pending.attemptID))
      if (auth() !== pending) return
      if (result.status === "pending") {
        timer = setTimeout(() => void poll(pending), POLL)
      } else if (result.status === "confirm") {
        if (pending.mode !== "reconnect" || !hold(pending, result.confirmation)) {
          void settle(pending.attemptID)
          fail(pending)
          return
        }
      } else if (result.status === "complete") {
        complete(pending)
      } else if (result.status === "expired" && pending.mode === "reconnect") {
        releaseExpired(pending)
      } else if (result.status === "failed" || result.status === "expired") {
        refuse(pending, result)
      } else {
        void settle(pending.attemptID)
        fail(pending)
      }
    } catch (error) {
      if (auth() !== pending) return
      if (isMissingAttempt(error, pending.attemptID))
        return fail(pending, pending.mode === "login" ? { error: text(error) } : {})
      if (pending.mode === "reconnect") {
        // A transport failure is not a refusal: keep the exact attempt and its challenge, and continue from its status.
        return void recoverPoll({
          status: "settling",
          flow: pending.flow,
          mode: pending.mode,
          attemptID: pending.attemptID,
          reason: "recover",
          challenge: pending.challenge,
          step: "ready",
        })
      }
      void settle(pending.attemptID)
      fail(pending, { error: text(error) })
    }
  }

  const confirm = async (phase: HeldPhase) => {
    const exact = attempt(phase.attemptID)
    const confirming = { ...phase, status: "confirming" } as const
    setAuth(confirming)
    try {
      if (phase.retry !== "status") {
        const approval = await oauth.confirm({ ...exact, accept: true }).catch(() => undefined)
        const current = auth()
        const stoppingExact =
          ((current.status === "settling" && current.reason === "stop") || current.status === "cancelled") &&
          current.flow === phase.flow &&
          current.attemptID === phase.attemptID
        if (approval?.confirmationRequired === false && (current === confirming || stoppingExact))
          return complete(phase)
        if (current !== confirming) return
      }
      // A lost POST response is ambiguous. Check status is read-only and addresses this same attempt.
      const { data: result } = await oauth.status(exact)
      if (auth() !== confirming) return
      switch (result.status) {
        case "confirm":
          setAuth({ ...phase, retry: "confirm" })
          break
        case "complete":
          complete(phase)
          break
        case "expired":
          releaseExpired(phase)
          break
        case "failed":
          refuse(phase, result)
          break
        default:
          setAuth({ ...phase, retry: "status" })
      }
    } catch (error) {
      if (auth() !== confirming) return
      if (isMissingAttempt(error, phase.attemptID)) fail(phase)
      else setAuth({ ...phase, retry: "status" })
    }
  }

  const loadUsage = (force: boolean) => {
    const generation = ++usageGeneration
    setUsageLoading(true)
    setUsageError(undefined)
    void (force ? usageRpc.refresh({}, { location }) : usageRpc.get({}, { location }))
      .then((result) => generation === usageGeneration && !disposed && setUsage(result))
      .catch((error: unknown) => generation === usageGeneration && !disposed && setUsageError(text(error)))
      .finally(() => generation === usageGeneration && !disposed && setUsageLoading(false))
  }

  // Queue a new connect behind cleanup of a prior exact attempt.
  const settle = (attemptID: string, bounded = false) => {
    const options = bounded ? { signal: AbortSignal.timeout(EXACT_SETTLEMENT_TIMEOUT) } : undefined
    cancelling = oauth.cancel(attempt(attemptID), options).then(
      () => true,
      () => false,
    )
    return cancelling
  }

  const checkRelease = async (phase: ReconnectSettlement, polls: number) => {
    clearTimeout(timer)
    const checking = { ...phase, step: "checking-cleanup" } as const
    setAuth(checking)
    // A stalled readiness read must not trap the panel; the way back is offered while it is bounded here.
    const current = await authStatus({ signal: AbortSignal.timeout(EXACT_SETTLEMENT_TIMEOUT) }).catch(() => undefined)
    if (auth() !== checking) return

    // The integration DELETE and the managed store's asynchronous revocation have separate lifetimes.
    if (eligible(current)) {
      if (phase.reason === "expired") fail(phase)
      else setAuth({ status: "cancelled", mode: phase.mode, flow: phase.flow, attemptID: phase.attemptID })
      return
    }
    const waiting = { ...phase, step: "cleanup" } as const
    setAuth(waiting)
    if (polls > 0 && managedBusy(current)) {
      timer = setTimeout(() => {
        if (auth() === waiting) void checkRelease(waiting, polls - 1)
      }, POLL)
    }
  }

  const recoverSettlement = async (phase: ReconnectSettlement, release: boolean) => {
    let checking = { ...phase, step: release ? "deleting" : "checking" } as const
    setAuth(checking)
    const released = release && (await settle(phase.attemptID, true))
    if (auth() !== checking) return
    if (phase.reason === "expired") {
      if (released) await checkRelease(phase, CLEANUP_POLLS)
      else setAuth({ ...phase, step: "ready" })
      return
    }

    // A successful DELETE can be a no-op if the exact attempt committed. Only exact Confirm or status proves completion.
    if (release) {
      checking = { ...checking, step: "checking" }
      setAuth(checking)
    }
    try {
      const { data: result } = await oauth.status(attempt(phase.attemptID), {
        signal: AbortSignal.timeout(EXACT_SETTLEMENT_TIMEOUT),
      })
      if (auth() !== checking) return
      if (result.status === "complete") return complete(phase)
      if (result.status === "failed" || (result.status === "expired" && released))
        return checkRelease(phase, CLEANUP_POLLS)
      if (result.status === "expired") return void setAuth({ ...phase, reason: "expired", step: "ready" })
    } catch (error) {
      if (auth() !== checking) return
      if (isMissingAttempt(error, phase.attemptID)) return checkRelease(phase, CLEANUP_POLLS)
    }
    setAuth({ ...phase, step: "ready" })
  }

  // A transient poll error never cancelled this attempt, so its exact status continues the reconnect.
  const recoverPoll = async (phase: ReconnectSettlement) => {
    const checking = { ...phase, step: "checking" } as const
    setAuth(checking)
    try {
      const { data: result } = await oauth.status(attempt(phase.attemptID), {
        signal: AbortSignal.timeout(EXACT_SETTLEMENT_TIMEOUT),
      })
      if (auth() !== checking) return
      if (result.status === "complete") return complete(phase)
      if (result.status === "pending") {
        // A live attempt resumes its own device card, and polls on the normal schedule rather than at settle speed.
        if (!phase.challenge) return setAuth({ ...phase, step: "ready" })
        const resumed = {
          status: "pending",
          flow: phase.flow,
          mode: phase.mode,
          attemptID: phase.attemptID,
          challenge: phase.challenge,
        } as const
        setAuth(resumed)
        timer = setTimeout(() => void poll(resumed), POLL)
        return
      }
      if (result.status === "confirm") {
        if (hold(phase, result.confirmation)) return
        void settle(phase.attemptID, true)
        return fail(phase)
      }
      if (result.status === "expired") return releaseExpired(phase)
      if (result.status === "failed") return fail(phase)
    } catch (error) {
      if (auth() !== checking) return
      if (isMissingAttempt(error, phase.attemptID)) return fail(phase)
    }
    setAuth({ ...phase, step: "ready" })
  }

  const releaseExpired = (phase: DeviceFlow & { attemptID: string }) => {
    void recoverSettlement(
      {
        status: "settling",
        mode: phase.mode,
        flow: phase.flow,
        attemptID: phase.attemptID,
        reason: "expired",
        step: "ready",
      },
      true,
    )
  }

  const cancel = (flow: number, attemptID?: string) => {
    const phase = auth()
    if (!live(phase) || phase.status === "settling" || phase.status === "stopping-connect") return
    const exact = "attemptID" in phase ? phase.attemptID : undefined
    if (phase.flow !== flow || exact !== attemptID) return
    clearTimeout(timer)
    if (phase.mode === "reconnect" && exact !== undefined) {
      void recoverSettlement(
        { status: "settling", flow, mode: phase.mode, attemptID: exact, reason: "stop", step: "ready" },
        true,
      )
      return
    }
    if (phase.mode === "reconnect" && connecting?.flow === flow) {
      setAuth({ status: "stopping-connect", flow, mode: phase.mode })
      return
    }
    const cancelled = { status: "cancelled", flow: phase.flow, mode: phase.mode } as const
    setAuth(cancelled)
    if (exact !== undefined)
      void settle(exact)
        .then(() => {
          if (auth() === cancelled && cancelled.mode === "login") return refresh()
        })
        .catch(v2.report)
  }

  const cancelCurrent = () => {
    const phase = auth()
    if (phase.status !== "idle") cancel(phase.flow, "attemptID" in phase ? phase.attemptID : undefined)
  }

  const projectConnect = (phase: DeviceFlow, result: ConnectResult | undefined) => {
    // The generated Promise client does not validate response fields at runtime.
    if (typeof result?.attemptID !== "string" || !result.attemptID.trim())
      throw new Error("Kilo did not name the sign-in attempt.")
    const currentPhase = auth()
    if (currentPhase !== phase) {
      if (currentPhase.status === "stopping-connect" && currentPhase.flow === phase.flow) {
        void recoverSettlement(
          { ...currentPhase, status: "settling", attemptID: result.attemptID, reason: "stop", step: "ready" },
          true,
        )
      } else {
        void settle(result.attemptID, phase.mode === "reconnect")
      }
      return
    }
    const challenge = readChallenge(result)
    if (!challenge) {
      void settle(result.attemptID, phase.mode === "reconnect")
      throw new Error("Kilo did not return a sign-in challenge.")
    }
    const pending = { ...phase, status: "pending", attemptID: result.attemptID, challenge } as const
    setAuth(pending)
    void poll(pending)
  }

  const begin = (mode: DeviceMode) => {
    if (disposed) return
    cancelCurrent()
    clearOffer()
    ++readGeneration
    publish(null)
    resetOrgSwitch()
    setProfileStatus(undefined)
    const phase = { status: "initiating", flow: ++generation, mode } as const
    setAuth(phase)
    void (async () => {
      await connecting?.done
      await cancelling
      await signingOut
      if (auth() !== phase) return
      await v2.data.location.integration.sync()
      if (auth() !== phase) return
      const current = await preflight(mode)
      if (auth() !== phase) return
      const mayReconnect = current !== undefined && eligible(current)
      if (mode === "reconnect" && !mayReconnect) {
        fail(phase)
        return
      }
      if (mode === "login" && current?.legacyAccount === true && current.uts !== undefined) {
        setAuth({ status: "idle" })
        if (mayReconnect) updateOffer(current)
        else await refresh()
        return
      }
      const method = v2.data.location.integration
        .list()
        ?.find((item) => item.id === KILO)
        ?.methods.find((item) => item.type === "oauth" && (mode === "login" || item.id === "device"))
      if (method?.type !== "oauth") throw new Error("Kilo Gateway sign-in is not available on this server.")
      const request = oauth.connect({
        integrationID: KILO,
        location,
        methodID: method.id,
        ...(mode === "reconnect" ? { reconnect: true } : {}),
      })
      const owner = {
        flow: phase.flow,
        done: request.then(
          () => undefined,
          () => undefined,
        ),
      }
      connecting = owner
      const { data: result } = await request
      if (connecting === owner) connecting = undefined
      projectConnect(phase, result)
    })().catch((error: unknown) => {
      if (connecting?.flow === phase.flow) connecting = undefined
      const currentPhase = auth()
      if (currentPhase.status === "stopping-connect" && currentPhase.flow === phase.flow) {
        setAuth({ ...currentPhase, status: "cancelled" })
        return
      }
      if (auth() !== phase) return
      const seconds = throttleCause(error)
      if (seconds !== undefined) return fail(phase, { rateLimitedSeconds: seconds })
      fail(phase, mode === "login" ? { error: text(error) } : {})
      if (mode === "login") void refresh().catch(v2.report)
    })
  }

  // The outcome of one settled attempt, applied only for the account that made it.
  const settleOrganization = (input: {
    id: number
    target: string
    email: string | undefined
    before: string | undefined
    refusal: unknown
  }) => {
    if (disposed || input.id !== orgAttempt) return
    if (input.refusal === undefined) return setOrgSwitch({ kind: "idle" })
    // The account is gone, or another account replaced this one: no outcome of this attempt applies to it.
    const shown = data()
    if (shown === null || (shown !== undefined && shown.profile.email !== input.email))
      return setOrgSwitch({ kind: "idle" })
    const message = rpcMessage(input.refusal)
    if (committed(input.refusal))
      return setOrgSwitch({ kind: "warning", email: shown?.profile.email ?? input.email, message })
    const moved = shown === undefined ? null : pickerOf(shown.profile.organizationID)
    // A refusal whose request did settle the choice needs no failure notice.
    if (moved === input.target && input.before !== input.target) return setOrgSwitch({ kind: "idle" })
    setOrgSwitch({ kind: "failed", target: input.target, origin: moved, email: shown?.profile.email ?? input.email, message })
  }

  // One organization switch: the picker's generation travels with the choice, so a concurrent switch rejects this
  // stale one, and only the outcome of the account that made the request lands. A committed selection becomes a
  // warning (never a Retry); a refusal keeps the server's sentence for that account only.
  const switchOrganization = async (organizationID: string | null) => {
    if (disposed || leaving() || orgSwitch().kind === "switching") return
    const id = ++orgAttempt
    const target = pickerOf(organizationID)
    const owner = data() ?? null
    const attempt = {
      target,
      email: owner?.profile.email,
      before: owner === null ? undefined : pickerOf(owner.profile.organizationID),
    }
    setOrgSwitch({ kind: "switching", id, ...attempt })
    let refusal: unknown
    try {
      await rpc["organization.set"]({ organizationID, accountVersion: owner?.profile.accountVersion }, { location })
    } catch (error) {
      refusal = error
    }
    if (disposed || id !== orgAttempt) return
    loadUsage(true)
    try {
      await refresh()
    } catch (error) {
      v2.report(error)
    }
    settleOrganization({ id, ...attempt, refusal })
  }

  onCleanup(() => {
    disposed = true
    clearOffer()
    clearTimeout(timer)
    const phase = auth()
    if (
      live(phase) &&
      "attemptID" in phase &&
      (phase.status !== "settling" || phase.step === "ready" || phase.step === "checking")
    )
      void settle(phase.attemptID)
    setAuth({ status: "idle" })
  })

  return {
    data,
    status: profileStatus,
    auth,
    refresh: () => void refresh(true).catch(v2.report),
    usage,
    usageLoading,
    usageError,
    cleanupRetrying,
    retryLegacyCleanup() {
      if (cleanupRetrying()) return
      setCleanupRetrying(true)
      // Retries only the legacy token removal a reconnect still owes; it never enrolls again. The refresh after
      // it shows the warning again only while the server still reports the cleanup as pending.
      void rpc["auth.retryLegacyCleanup"]({}, { location })
        .catch(v2.report)
        .then(() => refresh())
        .catch(v2.report)
        .finally(() => setCleanupRetrying(false))
    },
    requestUsage: () => loadUsage(false),
    refreshUsage: () => loadUsage(true),
    offer,
    setVisible(next) {
      if (visible === next) return
      visible = next
      ++visibility
      if (visible) void observeOffer()
      else {
        clearTimeout(offerTimer)
        offerTimer = undefined
      }
    },
    login() {
      const phase = auth()
      if ((phase.status !== "idle" && phase.mode === "reconnect") || offer() !== undefined) return
      begin("login")
    },
    reconnect(offerID?: number) {
      if (auth().status !== "idle") return
      // Without an offer ID this is the fallback from a shown reconnect status: its preflight decides eligibility.
      if (offerID === undefined) return begin("reconnect")
      if (offer() === offerID) begin("reconnect")
    },
    retry(flow: number) {
      const phase = auth()
      if ((phase.status === "cancelled" || phase.status === "error") && phase.flow === flow) begin(phase.mode)
    },
    dismissReconnect(flow: number) {
      const phase = auth()
      if (phase.status === "idle" || phase.mode !== "reconnect" || phase.flow !== flow) return
      if (phase.status === "stopping-connect") {
        // The connect may still name an attempt: that late ID is released exactly, but this stop is never confirmed.
        if (connecting?.flow === flow) connecting = undefined
        clearTimeout(timer)
        setAuth({ status: "idle" })
        void refresh().catch(v2.report)
        return
      }
      if (
        phase.status !== "cancelled" &&
        phase.status !== "error" &&
        !(phase.status === "settling" && (phase.step === "cleanup" || phase.step === "checking-cleanup"))
      )
        return
      clearTimeout(timer)
      setAuth({ status: "idle" })
      void refresh().catch(v2.report)
    },
    confirm(phase) {
      if (phase.status === "held" && auth() === phase) void confirm(phase)
    },
    checkSettlement(phase) {
      if (auth() !== phase) return
      if (phase.step === "cleanup") void checkRelease(phase, CLEANUP_POLLS)
      else if (phase.step === "ready" && phase.reason === "recover") void recoverPoll(phase)
      else if (phase.step === "ready") void recoverSettlement(phase, false)
    },
    releaseSettlement(phase) {
      if (auth() !== phase || phase.step !== "ready") return
      // Pressing Cancel re-owns a recovery as the user's own cancellation; an expiry keeps its release.
      void recoverSettlement({ ...phase, reason: phase.reason === "expired" ? "expired" : "stop" }, true)
    },
    cancel,
    logout() {
      if (signingOut) return
      clearOffer()
      cancelCurrent()
      resetOrgSwitch()
      setLeaving(true)
      setAuth({ status: "idle" })
      ++readGeneration
      // Environment connections are not credentials and stay signed in. A managed grant must use auth.logout.
      signingOut = (async () => {
        const current = await authStatus()
        if (current.uts !== undefined) {
          await rpc["auth.logout"]({}, { location })
        } else {
          await v2.data.location.integration.sync()
          const credentials =
            v2.data.location.integration
              .list()
              ?.find((item) => item.id === KILO)
              ?.connections.flatMap((item) => (item.type === "credential" ? [item.id] : [])) ?? []
          await Promise.all(credentials.map((id) => v2.api.credential.remove({ credentialID: id })))
        }
      })()
        .catch((error: unknown) => {
          v2.report(error)
        })
        .then(() => {
          signingOut = undefined
          if (disposed || auth().status !== "idle") return
          loadUsage(true)
          return refresh()
        })
        .catch((error: unknown) => {
          v2.report(error)
        })
        .finally(() => setLeaving(false))
    },
    setOrganization(organizationID: string | null) {
      void switchOrganization(organizationID).catch(v2.report)
    },
    orgSwitch,
    retryOrganization() {
      const phase = orgSwitch()
      if (phase.kind !== "failed") return
      void switchOrganization(phase.target === PICKER_PERSONAL ? null : phase.target.slice(PICKER_ORG.length)).catch(
        v2.report,
      )
    },
    signingOut: leaving,
  }
}

export type Profile = {
  data: () => ProfileData | null | undefined
  status: () => ProfileStatus | undefined
  auth: () => DeviceAuthState
  refresh: () => void
  usage: () => ProviderUsage.Info | undefined
  usageLoading: () => boolean
  usageError: () => string | undefined
  cleanupRetrying: () => boolean
  retryLegacyCleanup: () => void
  requestUsage: () => void
  refreshUsage: () => void
  offer: () => number | undefined
  setVisible: (visible: boolean) => void
  login: () => void
  reconnect: (offerID?: number) => void
  retry: (flow: number) => void
  confirm: (phase: HeldPhase) => void
  checkSettlement: (phase: ReconnectSettlement) => void
  releaseSettlement: (phase: ReconnectSettlement) => void
  dismissReconnect: (flow: number) => void
  cancel: (flow: number, attemptID?: string) => void
  logout: () => void
  setOrganization: (organizationID: string | null) => void
  /** The one organization switch in flight, its refusal, or idle. */
  orgSwitch: () => OrgSwitchState
  /** Retries the failed switch's target while that choice still applies. */
  retryOrganization: () => void
  /** True while a sign-out is in flight; the account picker stays closed to new switches. */
  signingOut: () => boolean
}

// The generated Promise client does not validate response fields. Keep only the user-facing challenge.
function readChallenge(result: {
  url: string
  instructions: string
  time: { expires: number }
}): Challenge | undefined {
  if (
    typeof result.url !== "string" ||
    typeof result.instructions !== "string" ||
    !Number.isFinite(result.time?.expires)
  )
    return
  const fromURL = URL.canParse(result.url) ? new URL(result.url).searchParams.get("code") : null
  return {
    code: fromURL ?? result.instructions.match(/code:\s*(\S+)/i)?.[1],
    verificationUrl: result.url,
    expires: result.time.expires,
  }
}

function text(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error && "message" in error && typeof error.message === "string")
    return error.message
  return String(error)
}

// A real Gateway refusal is a `{ type, message }` object with a declared error name. A transport, decoding or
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

// `organization.set` publishes the selection even when finishing the switch failed (`catalog`, `revocation`).
function committed(error: unknown) {
  if (typeof error !== "object" || error === null || !("data" in error)) return false
  const data = error.data
  return typeof data === "object" && data !== null && "committed" in data && data.committed === true
}
