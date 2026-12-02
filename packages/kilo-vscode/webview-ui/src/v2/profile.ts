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

type DeviceMode = "login" | "reconnect"
type DeviceFlow = { flow: number; mode: DeviceMode }
type Challenge = { code?: string; verificationUrl: string; expiresIn: number }
type Held = DeviceFlow & { attemptID: string; confirmation: Integration.ManagedConfirmation }
type DeviceAuthState =
  | { status: "idle" }
  | (DeviceFlow & { status: "initiating" })
  | (DeviceFlow & { status: "success" | "cancelled" })
  | (DeviceFlow & { status: "pending"; attemptID: string; challenge: Challenge })
  | (Held & { status: "held"; retry?: "confirm" | "status" })
  | (Held & { status: "confirming" })
  | (DeviceFlow & { status: "error"; error?: string; rateLimitedSeconds?: number })

function live(
  phase: DeviceAuthState,
): phase is Extract<DeviceAuthState, { status: "initiating" | "pending" | "held" | "confirming" }> {
  return (
    phase.status === "initiating" ||
    phase.status === "pending" ||
    phase.status === "held" ||
    phase.status === "confirming"
  )
}

function eligible(status: KiloGatewayRpc.AuthStatus | undefined) {
  return status?.legacyAccount === true && (status.uts?.state === "signed_out" || status.uts?.state === "failed")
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
  const [offer, setOffer] = createSignal<number>()
  let generation = 0
  let readGeneration = 0
  let eventGeneration = 0
  let usageGeneration = 0
  let held = false
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let connecting: Promise<void> | undefined
  let cancelling: Promise<void> | undefined
  let signingOut: Promise<void> | undefined

  const authStatus = () => rpc.authStatus({}, { location })
  const updateOffer = (current: KiloGatewayRpc.AuthStatus | undefined) => {
    if (eligible(current) && !signingOut && auth().status === "idle") {
      setOffer((previous) => previous ?? ++generation)
    } else setOffer(undefined)
  }

  const showSnapshot = (next: ProfileRead, current: KiloGatewayRpc.AuthStatus | undefined, phase: DeviceAuthState) => {
    if (next.kind === "ok") {
      setData(next.data)
      setProfileStatus(undefined)
      if ((phase.status === "cancelled" || phase.status === "error") && phase.mode === "login")
        setAuth({ status: "idle" })
    } else if (next.kind === "unavailable") {
      const shown = data()
      const version = current?.uts?.state === "signed_in" ? current.uts.version : undefined
      if (shown === undefined || (version !== undefined && shown?.profile.accountVersion !== version)) setData(null)
      setProfileStatus("unavailable")
    } else {
      setData(null)
      setProfileStatus(next.kind === "expired" ? "expired" : undefined)
    }
    if (phase.status === "success") setAuth({ status: "idle" })
    updateOffer(current)
  }

  // All account display goes through this path, independently of which integration attempt completed.
  const refresh = async () => {
    if (disposed || signingOut) return
    const phase = auth()
    if (live(phase)) return
    const read = ++readGeneration
    let current: KiloGatewayRpc.AuthStatus | undefined
    const next = await readProfile({
      authStatus: async () => {
        current = undefined
        return (current = await authStatus())
      },
      profile: () => rpc.profile({}, { location }),
      balance: () => rpc.balance({}, { location }),
      kiloPass: () => rpc.kiloPass({}, { location }),
    })
    if (disposed || read !== readGeneration || auth() !== phase || signingOut) return
    showSnapshot(next, current, phase)
  }

  onCleanup(
    v2.data.on("provider.updated", (event) => {
      if (event.location?.directory !== v2.directory) return
      const eventID = ++eventGeneration
      const phase = auth()
      setOffer(undefined)
      if (signingOut || live(phase)) return
      void authStatus()
        .then((current) => {
          if (disposed || eventID !== eventGeneration || auth() !== phase || signingOut) return
          const action = accountAction(data(), current, held, profileStatus())
          held = action === "hold"
          updateOffer(current)
          if (action !== "refresh" && action !== "clear") return
          loadUsage(true)
          return refresh()
        })
        .catch(v2.report)
    }),
  )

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

  const poll = async (pending: Extract<DeviceAuthState, { status: "pending" }>) => {
    try {
      const { data: result } = await oauth.status(attempt(pending.attemptID))
      if (auth() !== pending) return
      if (result.status === "pending") {
        timer = setTimeout(() => void poll(pending), POLL)
      } else if (result.status === "confirm") {
        if (
          pending.mode !== "reconnect" ||
          typeof result.confirmation?.email !== "string" ||
          typeof result.confirmation.displayName !== "string"
        ) {
          void settle(pending.attemptID)
          fail(pending)
          return
        }
        const { email, displayName, name } = result.confirmation
        setAuth({
          status: "held",
          mode: pending.mode,
          flow: pending.flow,
          attemptID: pending.attemptID,
          confirmation: { email, displayName, ...(typeof name === "string" && { name }) },
        })
      } else if (result.status === "complete") {
        complete(pending)
      } else if (result.status === "failed" || result.status === "expired") {
        refuse(pending, result)
      } else {
        void settle(pending.attemptID)
        fail(pending)
      }
    } catch (error) {
      if (auth() !== pending) return
      if (!isMissingAttempt(error, pending.attemptID)) void settle(pending.attemptID)
      fail(pending, pending.mode === "login" ? { error: text(error) } : {})
    }
  }

  const confirm = async (phase: Extract<DeviceAuthState, { status: "held" }>) => {
    const exact = attempt(phase.attemptID)
    const confirming = { ...phase, status: "confirming" } as const
    setAuth(confirming)
    try {
      if (phase.retry !== "status") {
        const approval = await oauth.confirm({ ...exact, accept: true }).catch(() => undefined)
        if (auth() !== confirming) return
        if (approval?.confirmationRequired === false) return complete(phase)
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
        case "failed":
        case "expired":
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
  const settle = (attemptID: string) => {
    cancelling = oauth.cancel(attempt(attemptID)).catch(() => undefined)
    return cancelling
  }

  const cancel = (flow: number, attemptID?: string) => {
    const phase = auth()
    if (!live(phase)) return
    const exact = "attemptID" in phase ? phase.attemptID : undefined
    if (phase.flow !== flow || exact !== attemptID) return
    clearTimeout(timer)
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

  const begin = (mode: DeviceMode) => {
    if (disposed) return
    cancelCurrent()
    setOffer(undefined)
    ++readGeneration
    setData(null)
    setProfileStatus(undefined)
    const phase = { status: "initiating", flow: ++generation, mode } as const
    setAuth(phase)
    void (async () => {
      await connecting
      await cancelling
      await signingOut
      if (auth() !== phase) return
      await v2.data.location.integration.sync()
      if (auth() !== phase) return
      const current = await authStatus()
      if (auth() !== phase) return
      const mayReconnect = eligible(current)
      if (mode === "reconnect" && !mayReconnect) {
        fail(phase)
        return
      }
      if (mode === "login" && mayReconnect) {
        setAuth({ status: "idle" })
        updateOffer(current)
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
      connecting = request.then(
        () => undefined,
        () => undefined,
      )
      const { data: result } = await request
      // The generated Promise client does not validate response fields at runtime.
      if (typeof result?.attemptID !== "string" || !result.attemptID.trim())
        throw new Error("Kilo did not name the sign-in attempt.")
      if (auth() !== phase) {
        void settle(result.attemptID)
        return
      }
      const challenge = readChallenge(result)
      if (!challenge) {
        void settle(result.attemptID)
        throw new Error("Kilo did not return a sign-in challenge.")
      }
      const pending = { ...phase, status: "pending", attemptID: result.attemptID, challenge } as const
      setAuth(pending)
      void poll(pending)
    })().catch((error: unknown) => {
      if (auth() !== phase) return
      const seconds = throttleCause(error)
      if (seconds !== undefined) return fail(phase, { rateLimitedSeconds: seconds })
      fail(phase, mode === "login" ? { error: text(error) } : {})
      if (mode === "login") void refresh().catch(v2.report)
    })
  }

  onCleanup(() => {
    disposed = true
    cancelCurrent()
  })

  return {
    data,
    status: profileStatus,
    auth,
    refresh: () => void refresh().catch(v2.report),
    usage,
    usageLoading,
    usageError,
    requestUsage: () => loadUsage(false),
    refreshUsage: () => loadUsage(true),
    offer,
    login() {
      if (offer() === undefined) begin("login")
    },
    reconnect(offerID: number) {
      if (auth().status === "idle" && offer() === offerID) begin("reconnect")
    },
    retry(flow: number) {
      const phase = auth()
      if ((phase.status === "cancelled" || phase.status === "error") && phase.flow === flow) begin(phase.mode)
    },
    dismissReconnect(flow: number) {
      const phase = auth()
      if (
        (phase.status !== "cancelled" && phase.status !== "error") ||
        phase.mode !== "reconnect" ||
        phase.flow !== flow
      )
        return
      setAuth({ status: "idle" })
      void refresh().catch(v2.report)
    },
    confirm(flow: number, attemptID: string) {
      const phase = auth()
      if (phase.status === "held" && phase.flow === flow && phase.attemptID === attemptID) void confirm(phase)
    },
    cancel,
    logout() {
      if (signingOut) return
      setOffer(undefined)
      cancelCurrent()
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
    },
    setOrganization(organizationID: string | null) {
      // A failure still refreshes, so the selector shows the account that requests use.
      void rpc["organization.set"]({ organizationID }, { location })
        .catch(v2.report)
        .then(() => {
          loadUsage(true)
          return refresh()
        })
        .catch(v2.report)
    },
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
  requestUsage: () => void
  refreshUsage: () => void
  offer: () => number | undefined
  login: () => void
  reconnect: (offerID: number) => void
  retry: (flow: number) => void
  confirm: (flow: number, attemptID: string) => void
  dismissReconnect: (flow: number) => void
  cancel: (flow: number, attemptID?: string) => void
  logout: () => void
  setOrganization: (organizationID: string | null) => void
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
    expiresIn: Math.max(0, Math.round((result.time.expires - Date.now()) / 1000)),
  }
}

function text(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error && "message" in error && typeof error.message === "string")
    return error.message
  return String(error)
}
