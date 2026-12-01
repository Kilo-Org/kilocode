// The Kilo account for main's ProfileView, on native v2 APIs: the `kilocode.gateway` RPC reads the account and
// switches the team, the `kilo` integration's OAuth method signs in (device authorization, as the TUI connect
// dialog), and signing out uses the gateway's `auth.logout` for the managed CLI account while a legacy account still
// removes its Kilo credentials. createData reloads models and providers on the integration and model events these
// cause, so the prompt's model selector follows without extra work here.
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { ProviderUsage } from "@opencode/schema/kilocode/provider-usage"
import { createSignal, onCleanup } from "solid-js"
import { useV2 } from "./client"
import { accountAction, readProfile, type ProfileData, type ProfileStatus } from "./profile-account"

export type { ProfileData, ProfileStatus }

const KILO = "kilo"
const POLL = 1000

export type DeviceAuthStatus = "idle" | "initiating" | "pending" | "success" | "error" | "cancelled"

export type DeviceAuthState = {
  status: DeviceAuthStatus
  code?: string
  verificationUrl?: string
  expiresIn?: number
  error?: string
  /** A managed issuer throttle: render the localized "try again in N seconds" copy instead of `error`. */
  rateLimitedSeconds?: number
}

/**
 * The bounded retry interval of the managed sign-in throttle, or undefined for any other failure.
 * The connect 429 body is intentionally undeclared in OpenAPI, so the body is parsed defensively:
 * `{ error: "rate_limited", retryAfterSeconds }` or a `Retry-After` header. Only a body that names
 * `rate_limited` (or a parseable Retry-After on the rejection) selects it; an ordinary failure does not.
 */
export function rateLimitSeconds(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined
  const bodyOf = (value: object): unknown => {
    if ("body" in value) return value.body
    if ("data" in value) return value.data
    return undefined
  }
  const parse = (value: unknown): object | undefined => {
    if (typeof value === "string") {
      try {
        const parsed: unknown = JSON.parse(value)
        return typeof parsed === "object" && parsed !== null ? parsed : undefined
      } catch {
        return undefined
      }
    }
    return typeof value === "object" && value !== null ? value : undefined
  }
  const number = (value: object | undefined): number | undefined => {
    if (!value || !("retryAfterSeconds" in value)) return undefined
    const seconds = value.retryAfterSeconds
    return typeof seconds === "number" && Number.isFinite(seconds) ? seconds : undefined
  }
  const headerNumber = (value: object): number | undefined => {
    const headers = "headers" in value ? value.headers : value
    if (typeof headers !== "object" || headers === null) return undefined
    const record = headers as Record<string, unknown>
    const raw = record["retry-after"] ?? record["Retry-After"]
    if (typeof raw !== "string" || !/^\d+$/.test(raw)) return undefined
    return Number(raw)
  }

  const body = parse(bodyOf(error))
  const bodyMarked = body !== undefined && "error" in body && body.error === "rate_limited"
  const typed = "type" in error && error.type === "rate_limited"
  const fromBody = number(body)
  const fromTop = number(error)
  const fromHeader =
    headerNumber(error) ??
    ("response" in error && typeof error.response === "object" && error.response !== null
      ? headerNumber(error.response)
      : undefined)

  // The generic integration client reports HTTP rejections as ClientError("UnexpectedStatus: <code>")
  // without the response body or headers, so the status is also read from the message.
  const status =
    "status" in error && typeof error.status === "number"
      ? error.status
      : "message" in error && typeof error.message === "string"
        ? Number(/^UnexpectedStatus:\s*(\d{3})/.exec(error.message)?.[1]) || undefined
        : undefined
  // Only the typed managed throttle selects this copy: the body names `rate_limited`, the rejection is typed,
  // or a 429 carries a Retry-After header. Unrelated failures never become the throttle message.
  const seconds = bodyMarked
    ? (fromBody ?? 60)
    : typed
      ? (fromTop ?? fromBody ?? fromHeader ?? 60)
      : status === 429
        ? (fromBody ?? fromHeader ?? 60)
        : undefined
  if (seconds === undefined) return undefined
  // The server clamps the managed hint to 1..600 and defaults 60 when the provider gave none.
  return Math.min(600, Math.max(1, Math.floor(seconds)))
}

export function createProfile() {
  const v2 = useV2()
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
  const state: {
    attempt?: string
    timer?: ReturnType<typeof setTimeout>
    usage: number
    profile: number
    held: boolean
    /** Supersedes a connect that has not returned yet, so Cancel/dispose can end its exact attempt. */
    flow: number
    /** A login request is in flight, including the window before connect names its attempt. */
    pending: boolean
  } = { usage: 0, profile: 0, held: false, flow: 0, pending: false }

  // Only the contract's `unauthorized` error means signed out; other failures are real errors.
  const authStatus = () =>
    rpc.authStatus({}, { location }).catch((error: { type?: string }) => {
      if (error?.type === "unauthorized") return undefined
      throw error
    })

  const refresh = async () => {
    // As usage: only the latest read writes, so an answer for an earlier account cannot replace a newer one.
    const read = ++state.profile
    const next = await readProfile({
      authStatus: () => rpc.authStatus({}, { location }),
      profile: () => rpc.profile({}, { location }),
      balance: () => rpc.balance({}, { location }),
      kiloPass: () => rpc.kiloPass({}, { location }),
    })
    if (read !== state.profile) return
    if (next.kind === "ok") {
      setData(next.data)
      setProfileStatus(undefined)
      // A completed sign-in shows its success state until the account loads (see the `provider.updated` handler).
      if (auth().status === "success") setAuth({ status: "idle" })
      return
    }
    if (next.kind === "unavailable") {
      // Keep any previously loaded account visible with a stale notice; only clear the initial loading state.
      if (data() === undefined) setData(null)
      setProfileStatus("unavailable")
      return
    }
    setData(null)
    setProfileStatus(next.kind === "expired" ? "expired" : undefined)
  }

  // The OAuth attempt completes when the credential is saved, but the Gateway loads the new account after that, and
  // reports it as signed out until the load ends with `provider.updated`. Other clients can also sign in or out or
  // switch the team. So after each `provider.updated` of this directory, read the account again when it changed.
  onCleanup(
    v2.data.on("provider.updated", (event) => {
      if (event.location?.directory !== v2.directory) return
      void authStatus()
        .then((current) => {
          const action = accountAction(data(), current, state.held, profileStatus())
          state.held = action === "hold"
          if (action !== "refresh" && action !== "clear") return
          // As v1: a new account invalidates the cached usage.
          loadUsage(true)
          return refresh()
        })
        .catch(v2.report)
    }),
  )

  const stop = () => {
    clearTimeout(state.timer)
    const attempt = state.attempt
    state.attempt = undefined
    return attempt
  }

  const poll = (attempt: string) => {
    void v2.api.integration.oauth
      .status({ integrationID: KILO, attemptID: attempt, location })
      .then((result) => {
        if (state.attempt !== attempt) return
        if (result.data.status === "pending") {
          state.timer = setTimeout(() => poll(attempt), POLL)
          return
        }
        if (result.data.status !== "complete") {
          state.attempt = undefined
          const error = result.data.status === "failed" ? result.data.message : "Authorization expired"
          return void setAuth({ status: "error", error })
        }
        setAuth({ status: "success" })
        // As v1: a new account invalidates the cached usage.
        loadUsage(true)
        // The attempt stays set until the refresh settles, so a failed refresh reaches the error state below.
        return refresh().then(() => {
          if (state.attempt === attempt) state.attempt = undefined
        })
      })
      .catch((error: unknown) => {
        if (state.attempt !== attempt) return
        state.attempt = undefined
        setAuth({ status: "error", error: text(error) })
      })
  }

  const loadUsage = (force: boolean) => {
    // As v1: only the latest request writes, so a response for the previous account cannot replace the new one.
    const generation = ++state.usage
    setUsageLoading(true)
    setUsageError(undefined)
    void (force ? usageRpc.refresh({}, { location }) : usageRpc.get({}, { location }))
      .then((result) => generation === state.usage && setUsage(result))
      .catch((error: unknown) => generation === state.usage && setUsageError(text(error)))
      .finally(() => generation === state.usage && setUsageLoading(false))
  }

  const cancel = () => {
    const attempt = stop()
    // A connect that has not returned owns no stored attempt yet; the new flow supersedes it so its
    // resolution cancels the exact returned ID instead of publishing a challenge.
    ++state.flow
    if (state.pending) {
      state.pending = false
      setAuth({ status: "cancelled" })
    }
    if (!attempt) return
    void v2.api.integration.oauth.cancel({ integrationID: KILO, attemptID: attempt, location }).catch(() => undefined)
  }
  onCleanup(cancel)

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
    login() {
      cancel()
      const flow = state.flow
      // Drop any stale signed-in profile (and supersede an in-flight mount refresh) so DeviceAuthCard shows immediately.
      ++state.profile
      setData(null)
      state.pending = true
      setAuth({ status: "initiating" })
      void (async () => {
        await v2.data.location.integration.sync()
        if (flow !== state.flow) return
        const method = v2.data.location.integration
          .list()
          ?.find((item) => item.id === KILO)
          ?.methods.find((item) => item.type === "oauth")
        if (!method) throw new Error("Kilo Gateway sign-in is not available on this server.")
        const result = await v2.api.integration.oauth.connect({ integrationID: KILO, location, methodID: method.id })
        // Cancel or disposal that landed while connect was in flight owns this exact attempt: end it and
        // publish nothing, so a late approval cannot reach the UI.
        if (flow !== state.flow) {
          void v2.api.integration.oauth
            .cancel({ integrationID: KILO, attemptID: result.data.attemptID, location })
            .catch(() => undefined)
          return
        }
        state.pending = false
        state.attempt = result.data.attemptID
        setAuth({
          status: "pending",
          code: userCode(result.data.url, result.data.instructions),
          verificationUrl: result.data.url,
          expiresIn: Math.max(0, Math.round((result.data.time.expires - Date.now()) / 1000)),
        })
        poll(result.data.attemptID)
      })().catch((error: unknown) => {
        if (flow !== state.flow) return
        state.pending = false
        const seconds = rateLimitSeconds(error)
        setAuth(
          seconds === undefined
            ? { status: "error", error: text(error) }
            : { status: "error", error: "", rateLimitedSeconds: seconds },
        )
      })
    },
    cancel,
    logout() {
      // Environment connections (KILO_API_KEY) are not credentials and stay signed in, as on v1.
      void (async () => {
        await v2.data.location.integration.sync()
        // A managed UTS account is a server-owned grant, not a credential: only the gateway's auth.logout
        // ends it (issuer revoke and key-store clear). `uts` is the additive opt-in discriminator.
        // No fallback on a failed read: the legacy path must not run unless the status proved it lacks `uts`.
        const managed = "uts" in (await rpc.authStatus({}, { location }))
        if (managed) {
          await rpc["auth.logout"]({}, { location })
          loadUsage(true)
          await refresh()
          return
        }
        const credentials =
          v2.data.location.integration
            .list()
            ?.find((item) => item.id === KILO)
            ?.connections.flatMap((item) => (item.type === "credential" ? [item.id] : [])) ?? []
        await Promise.all(credentials.map((id) => v2.api.credential.remove({ credentialID: id })))
        loadUsage(true)
        await refresh()
      })().catch(v2.report)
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

export type Profile = ReturnType<typeof createProfile>

// The code a person types: the verification URL carries it (`?code=ABCD-1234`). The instructions name the device
// code that the server polls with, so they are only the fallback, parsed as v1 did.
function userCode(url: string, instructions: string) {
  const code = URL.canParse(url) ? new URL(url).searchParams.get("code") : null
  return code ?? instructions.match(/code:\s*(\S+)/i)?.[1]
}

function text(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error && "message" in error && typeof error.message === "string")
    return error.message
  return String(error)
}
