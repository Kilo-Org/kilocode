// The Kilo account for main's ProfileView, on native v2 APIs: the `kilocode.gateway` RPC reads the account and
// switches the team, the `kilo` integration's OAuth method signs in (device authorization, as the TUI connect
// dialog), and signing out uses the gateway's `auth.logout` for the managed CLI account while a legacy account still
// removes its Kilo credentials. createData reloads models and providers on the integration and model events these
// cause, so the prompt's model selector follows without extra work here.
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { ProviderUsage } from "@opencode/schema/kilocode/provider-usage"
import { createSignal, onCleanup } from "solid-js"
import { useV2, type V2 } from "./client"
import { throttleCause } from "./oauth"
import { accountAction, readProfile, type ProfileData, type ProfileStatus } from "./profile-account"

export type { ProfileData, ProfileStatus }

const KILO = "kilo"
const POLL = 1000

export type DeviceAuthStatus = "idle" | "initiating" | "pending" | "confirm" | "success" | "error" | "cancelled"

export type DeviceAuthState = {
  status: DeviceAuthStatus
  code?: string
  verificationUrl?: string
  expiresIn?: number
  error?: string
  /** A managed reconnect held the verified account until the person confirms it. */
  confirmation?: { displayName: string; email: string; name?: string }
  /** A managed issuer throttle: render the localized "try again in N seconds" copy instead of `error`. */
  rateLimitedSeconds?: number
}

/** A JSON body value, or the object itself, without trusting an untyped field. */
function bodyOf(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return undefined
  if ("body" in value) return value.body
  if ("data" in value) return value.data
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** A parsed object from an already parsed value or a JSON string. */
function parsed(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      const result: unknown = JSON.parse(value)
      return isRecord(result) ? result : undefined
    } catch {
      return undefined
    }
  }
  return isRecord(value) ? value : undefined
}

/** The numeric retryAfterSeconds field of an object, or undefined. */
function retrySeconds(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null || !("retryAfterSeconds" in value)) return undefined
  const seconds = value.retryAfterSeconds
  return typeof seconds === "number" && Number.isFinite(seconds) ? seconds : undefined
}

export function createProfile(v2: V2 = useV2()) {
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
    /** The last cancel still on the wire; a retry queues behind it so it cannot race `sign_in_in_progress`. */
    settling?: Promise<void>
    /** The connect request still in flight; a retry queues behind it before it enrolls its own attempt. */
    connecting?: Promise<void>
    /** The store's root is gone: a late read must not write into a disposed surface. */
    disposed: boolean
  } = { usage: 0, profile: 0, held: false, flow: 0, pending: false, disposed: false }

  // Only the contract's `unauthorized` error means signed out; other failures are real errors.
  const authStatus = () =>
    rpc.authStatus({}, { location }).catch((error: { type?: string }) => {
      if (error?.type === "unauthorized") return undefined
      throw error
    })

  /** `guard`, when given, is re-checked before the read writes, so a superseded flow cannot publish into a newer one. */
  const refresh = async (guard?: () => boolean) => {
    // A superseded caller must not even claim a generation: bumping one here would discard the newer read
    // that already owns the account, leaving it on the success state with nothing to show.
    if (guard && !guard()) return false
    // As usage: only the latest read writes, so an answer for an earlier account cannot replace a newer one.
    const read = ++state.profile
    const next = await readProfile({
      authStatus: () => rpc.authStatus({}, { location }),
      profile: () => rpc.profile({}, { location }),
      balance: () => rpc.balance({}, { location }),
      kiloPass: () => rpc.kiloPass({}, { location }),
    })
    if (read !== state.profile || (guard && !guard())) return false
    if (next.kind === "ok") {
      setData(next.data)
      setProfileStatus(undefined)
      // The account is what the server has, so a committed sign-in shows even when this surface cancelled: its
      // poll lost the race. A live device code is never cleared.
      const current = auth().status
      if (current === "success" || current === "cancelled" || current === "error") setAuth({ status: "idle" })
      return true
    }
    if (next.kind === "unavailable") {
      // Keep any previously loaded account visible with a stale notice; only clear the initial loading state.
      if (data() === undefined) setData(null)
      setProfileStatus("unavailable")
      return false
    }
    setData(null)
    setProfileStatus(next.kind === "expired" ? "expired" : next.kind === "reconnect" ? "reconnect" : undefined)
    return false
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

  const finish = async (attempt: string) => {
    setAuth({ status: "initiating" })
    loadUsage(true)
    const signedIn = await refresh(() => state.attempt === attempt)
    if (state.attempt !== attempt) return
    state.attempt = undefined
    if (signedIn || data()) setAuth({ status: "idle" })
    else setAuth({ status: "error", error: "Could not verify the Kilo account status. Try refreshing your profile." })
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
        // A managed reconnect whose prior identity is unknown holds the verified account until it is confirmed.
        if (result.data.status === "confirm") {
          setAuth({ status: "confirm", confirmation: result.data.confirmation })
          return
        }
        if (result.data.status !== "complete") {
          state.attempt = undefined
          const error = result.data.status === "failed" ? result.data.message : "Authorization expired"
          return void setAuth({ status: "error", error })
        }
        return finish(attempt)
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

  /** End one attempt and remember that request, so a retry waits for it instead of racing `sign_in_in_progress`. */
  const settle = (attempt: string) => {
    const request = v2.api.integration.oauth
      .cancel({ integrationID: KILO, attemptID: attempt, location })
      .catch(() => undefined)
    state.settling = request
    return request
  }

  const cancel = () => {
    const attempt = stop()
    // A Cancel with nothing in flight has nothing to supersede: bumping the flow would drop the reconciliation an
    // earlier Cancel already scheduled for a grant the server committed.
    if (!state.pending && attempt === undefined) return
    // A connect that has not returned owns no stored attempt yet; the new flow supersedes it so its
    // resolution cancels the exact returned ID instead of publishing a challenge.
    const flow = ++state.flow
    state.pending = false
    setAuth({ status: "cancelled" })
    if (!attempt) return
    void settle(attempt).then(() => {
      // A grant that committed before this surface saw its poll is still signed in, and a managed settlement
      // emits no `provider.updated`: read the account once the cancel ends so the card shows it instead of
      // staying on "Login cancelled". A newer flow owns the card from here on.
      if (state.disposed || flow !== state.flow) return
      return refresh(() => flow === state.flow)
    })
  }
  onCleanup(() => {
    state.disposed = true
    cancel()
  })

  return {
    data,
    status: profileStatus,
    auth,
    refresh: () => void refresh().catch(v2.report),
    usage,
    usageLoading,
    usageError,
    cleanupPending: () => data()?.cleanupPending === true,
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
    login() {
      // D312: with a stored legacy row and no managed account, this sign-in is the guided Reconnect: the same
      // account is verified, and the server holds the grant for explicit confirmation when it knew no subject.
      const reconnect = profileStatus() === "reconnect"
      cancel()
      // The retry owns a new generation: an idle cancel no longer advances the flow, and a reconciliation the
      // previous cancel scheduled must not land in the retry that follows it.
      const flow = ++state.flow
      // Drop any stale signed-in profile (and supersede an in-flight mount refresh) so DeviceAuthCard shows immediately.
      ++state.profile
      setData(null)
      state.pending = true
      setAuth({ status: "initiating" })
      void (async () => {
        await v2.data.location.integration.sync()
        if (flow !== state.flow) return
        // An enrollment still on the wire owns the next attempt and the cancel that may end it, so a retry
        // queues behind both instead of racing `sign_in_in_progress` with an attempt it has not named yet.
        await state.connecting
        if (flow !== state.flow) return
        await state.settling
        if (flow !== state.flow) return
        const method = v2.data.location.integration
          .list()
          ?.find((item) => item.id === KILO)
          ?.methods.find((item) => item.type === "oauth")
        if (!method) throw new Error("Kilo Gateway sign-in is not available on this server.")
        const connect = v2.api.integration.oauth.connect({
          integrationID: KILO,
          location,
          methodID: method.id,
          ...(reconnect ? { reconnect: true as const } : {}),
        })
        state.connecting = connect.then(
          () => undefined,
          () => undefined,
        )
        const result = await connect
        // Cancel or disposal that landed while connect was in flight owns this exact attempt: end it and
        // publish nothing, so a late approval cannot reach the UI.
        if (flow !== state.flow) {
          void settle(result.data.attemptID)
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
      })().catch(async (error: unknown) => {
        const seconds = throttleCause(error)
        if (seconds !== undefined) {
          if (flow !== state.flow) return
          state.pending = false
          setAuth({ status: "error", error: "", rateLimitedSeconds: seconds })
          return
        }
        // A committed sign-in refuses a new enrollment as "already signed in": show the account that is there
        // instead of an error the user can only repeat. `pending` stays set, so a Cancel during this read still
        // owns the card and leaves the cancelled state.
        const signedIn = await refresh(() => flow === state.flow).catch(() => false)
        if (flow !== state.flow) return
        state.pending = false
        if (signedIn) {
          // The committed account owns the card now, even though its enrollment request reported a failure.
          setAuth({ status: "idle" })
          return
        }
        setAuth({ status: "error", error: text(error) })
      })
    },
    confirmReconnect() {
      const attempt = state.attempt
      if (!attempt || auth().status !== "confirm") return
      setAuth({ status: "initiating" })
      void v2.api.integration.oauth
        .confirm({ integrationID: KILO, attemptID: attempt, accept: true, location })
        .then(() => {
          if (state.attempt !== attempt) return
          return finish(attempt)
        })
        .catch((error: unknown) => {
          if (state.attempt !== attempt) return
          state.attempt = undefined
          setAuth({ status: "error", error: text(error) })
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
