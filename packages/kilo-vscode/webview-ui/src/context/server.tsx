/**
 * Server connection context
 * Manages connection state to the CLI backend
 */

import { createContext, useContext, createSignal, onMount, onCleanup, ParentComponent, Accessor } from "solid-js"
import { useVSCode } from "./vscode"
import type {
  ConnectionState,
  ServerInfo,
  ProfileData,
  ProfileStatusMessage,
  ProviderUsageData,
  DeviceAuthState,
  ExtensionMessage,
} from "../types/messages"
import { applyFontSize } from "../font-size"

interface ServerContextValue {
  connectionState: Accessor<ConnectionState>
  serverInfo: Accessor<ServerInfo | undefined>
  extensionVersion: Accessor<string | undefined>
  errorMessage: Accessor<string | undefined>
  errorDetails: Accessor<string | undefined>
  isConnected: Accessor<boolean>
  profileData: Accessor<ProfileData | null>
  profileStatus: Accessor<ProfileStatusMessage["status"] | undefined>
  profileLoading: Accessor<boolean>
  providerUsage: Accessor<ProviderUsageData | undefined>
  providerUsageLoading: Accessor<boolean>
  providerUsageError: Accessor<string | undefined>
  requestProviderUsage: () => void
  refreshProviderUsage: () => void
  deviceAuth: Accessor<DeviceAuthState>
  /** The CLI verified no prior account; the view must ask the user to approve the account it shows. */
  reconnectConfirm: Accessor<
    { attemptID: string; account?: { email: string; name?: string }; displayName?: string; error?: string } | undefined
  >
  startReconnect: () => void
  confirmReconnect: (attemptID: string) => void
  startLogin: () => void
  goToLogin: () => void
  vscodeLanguage: Accessor<string | undefined>
  languageOverride: Accessor<string | undefined>
  workspaceDirectory: Accessor<string>
  gitInstalled: Accessor<boolean>
}

export const ServerContext = createContext<ServerContextValue>()

const initialDeviceAuth: DeviceAuthState = { status: "idle" }
const LOGIN_EVENT = "kilo:login"

/**
 * Intercept `goToLogin()` calls in webviews that do not render ProfileView
 * (such as Agent Manager), preventing an invisible device-auth flow and
 * delegating sign-in to the Profile panel instead.
 */
export function interceptLogin(
  handler: () => void,
  target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
): () => void {
  const listener = (event: Event) => {
    event.preventDefault()
    handler()
  }
  target.addEventListener(LOGIN_EVENT, listener)
  return () => target.removeEventListener(LOGIN_EVENT, listener)
}

export const ServerProvider: ParentComponent = (props) => {
  const vscode = useVSCode()

  const [connectionState, setConnectionState] = createSignal<ConnectionState>("connecting")
  const [serverInfo, setServerInfo] = createSignal<ServerInfo | undefined>()
  const [extensionVersion, setExtensionVersion] = createSignal<string | undefined>()
  const [errorMessage, setErrorMessage] = createSignal<string | undefined>()
  const [errorDetails, setErrorDetails] = createSignal<string | undefined>()
  const [profileData, setProfileData] = createSignal<ProfileData | null>(null)
  const [profileStatus, setProfileStatus] = createSignal<ProfileStatusMessage["status"]>()
  const [profileLoading, setProfileLoading] = createSignal(true)
  const [providerUsage, setProviderUsage] = createSignal<ProviderUsageData>()
  const [providerUsageLoading, setProviderUsageLoading] = createSignal(false)
  const [providerUsageError, setProviderUsageError] = createSignal<string>()
  const [deviceAuth, setDeviceAuth] = createSignal<DeviceAuthState>(initialDeviceAuth)
  const [reconnectConfirm, setReconnectConfirm] = createSignal<
    { attemptID: string; account?: { email: string; name?: string }; displayName?: string; error?: string } | undefined
  >()
  const [vscodeLanguage, setVscodeLanguage] = createSignal<string | undefined>()
  const [languageOverride, setLanguageOverride] = createSignal<string | undefined>()
  const [workspaceDirectory, setWorkspaceDirectory] = createSignal<string>("")
  const [gitInstalled, setGitInstalled] = createSignal<boolean>(false)

  // Every device-auth transition takes the next flow number. The success reset timer captures its own, so a
  // timer (or any late answer) from an earlier flow can never reset a newer flow's card.
  let deviceFlow = 0
  let successTimer: ReturnType<typeof setTimeout> | undefined
  /** The flow that opened the reconnect preflight card: a lost connection settles only that card. */
  let preflight: number | undefined
  const nextFlow = () => {
    deviceFlow++
    if (successTimer !== undefined) clearTimeout(successTimer)
    successTimer = undefined
    return deviceFlow
  }
  /**
   * A new connection means a replaced CLI client: a preflight that never named an attempt cannot outlive it.
   * Only the flow that opened that card settles it, never a newer card.
   */
  const settleLostPreflight = (state: ConnectionState) => {
    if (state === "connected" || preflight === undefined || deviceFlow !== preflight) return
    if (deviceAuth().status === "initiating") {
      nextFlow()
      setDeviceAuth(initialDeviceAuth)
    }
    preflight = undefined
  }
  const gitSub = vscode.onMessage((m: ExtensionMessage) => {
    if (m.type === "gitStatus") setGitInstalled(m.repo)
  })

  const fontSub = vscode.onMessage((m: ExtensionMessage) => {
    if (m.type === "ready" && m.fontSize !== undefined) applyFontSize(m.fontSize)
    if (m.type === "fontSizeChanged") applyFontSize(m.fontSize)
  })

  const usageSub = vscode.onMessage((m: ExtensionMessage) => {
    if (m.type !== "providerUsageLoaded") return
    if (m.reset) {
      setProviderUsage(undefined)
      setProviderUsageError(undefined)
      // The reset itself means previous account/project usage was invalidated:
      // never show it again, and reload once via the cache-aware endpoint.
      setProviderUsageLoading(true)
      vscode.postMessage({ type: "requestProviderUsage" })
      return
    }
    if (m.data) setProviderUsage(m.data)
    setProviderUsageError(m.error)
    setProviderUsageLoading(false)
  })

  const resetProviderUsageForDirectory = () => {
    if (providerUsage() === undefined && !providerUsageLoading()) return
    setProviderUsage(undefined)
    setProviderUsageError(undefined)
    setProviderUsageLoading(true)
    vscode.postMessage({ type: "requestProviderUsage" })
  }

  // A profile read (or its absence) clears the status; a status keeps the shown profile.
  const profile = (message: ExtensionMessage) => {
    if (message.type === "profileData") {
      console.log("[Kilo New] Profile data:", message.data ? "received" : "null")
      setProfileData(message.data)
      setProfileStatus(undefined)
      setProfileLoading(false)
    }
    if (message.type === "profileStatus") {
      setProfileStatus(message.status)
      setProfileLoading(false)
    }
  }

  const syncProfileLoading = (state: ConnectionState) => {
    if (state === "error" || state === "disconnected") {
      setProfileLoading(false)
      return
    }
    if (state === "connecting" && profileData() === null && profileStatus() === undefined) {
      setProfileLoading(true)
    }
  }

  const ready = (message: Extract<ExtensionMessage, { type: "ready" }>) => {
    console.log("[Kilo New] Server ready:", message.serverInfo)
    setServerInfo(message.serverInfo)
    if (message.extensionVersion) setExtensionVersion(message.extensionVersion)
    setConnectionState("connected")
    setErrorMessage(undefined)
    setErrorDetails(undefined)
    if (message.vscodeLanguage) {
      setVscodeLanguage(message.vscodeLanguage)
    }
    if (message.languageOverride) {
      setLanguageOverride(message.languageOverride)
    }
    if (message.workspaceDirectory) {
      setWorkspaceDirectory(message.workspaceDirectory)
    }
  }

  onMount(() => {
    const unsubscribe = vscode.onMessage((message: ExtensionMessage) => {
      profile(message)
      switch (message.type) {
        case "ready":
          ready(message)
          break

        case "workspaceDirectoryChanged":
          setWorkspaceDirectory(message.directory)
          resetProviderUsageForDirectory()
          break

        case "languageChanged":
          setLanguageOverride(message.locale || undefined)
          break

        case "connectionState":
          console.log("[Kilo New] Connection state changed:", message.state)
          setConnectionState(message.state)
          syncProfileLoading(message.state)
          if (message.error) {
            setErrorMessage(message.userMessage ?? message.error)
            setErrorDetails(message.userDetails ?? message.error)
          } else if (message.state === "connected") {
            setErrorMessage(undefined)
            setErrorDetails(undefined)
          }
          // A new connection means a replaced CLI client: a preflight that never named an attempt cannot
          // outlive it. Only the flow that opened that card settles it, never a newer card.
          settleLostPreflight(message.state)
          break

        case "error":
          console.error("[Kilo New] Server error:", message.message)
          setErrorMessage(message.message)
          setErrorDetails(message.message)
          break

        case "deviceAuthStarted":
          console.log("[Kilo New] Device auth started")
          nextFlow()
          setDeviceAuth({
            status: "pending",
            code: message.code,
            verificationUrl: message.verificationUrl,
            expiresIn: message.expiresIn,
            kind: message.kind,
            attemptID: message.attemptID,
          })
          break

        case "deviceAuthComplete": {
          console.log("[Kilo New] Device auth complete")
          setReconnectConfirm(undefined)
          const flow = nextFlow()
          setDeviceAuth({ status: "success" })
          // Reset to idle after a short delay, only while this flow still owns the card.
          successTimer = setTimeout(() => {
            if (deviceFlow === flow && deviceAuth().status === "success") setDeviceAuth(initialDeviceAuth)
          }, 1500)
          break
        }

        case "deviceAuthFailed": {
          setReconnectConfirm(undefined)
          const kind = deviceAuth().kind
          nextFlow()
          if ("retryAfterSeconds" in message) {
            setDeviceAuth({
              status: "error",
              kind,
              retryAfterSeconds: message.retryAfterSeconds,
              ...(message.reason ? { reason: message.reason } : {}),
            })
          } else {
            console.log("[Kilo New] Device auth failed:", message.error)
            setDeviceAuth({
              status: "error",
              kind,
              error: message.error,
              ...(message.reason ? { reason: message.reason } : {}),
            })
          }
          break
        }

        case "deviceAuthCancelled":
          console.log("[Kilo New] Device auth cancelled")
          setReconnectConfirm(undefined)
          nextFlow()
          setDeviceAuth(initialDeviceAuth)
          break

        case "reconnectConfirmRequired":
          // The CLI verified no prior identity and holds the grant; show that account for approval.
          setReconnectConfirm({
            attemptID: message.attemptID,
            account: message.account,
            displayName: message.displayName,
            error: message.error,
          })
          break
      }
    })

    onCleanup(() => {
      clearTimeout(successTimer)
      gitSub()
      fontSub()
      usageSub()
      unsubscribe()
    })

    // Let the extension know the webview has mounted and message handlers are registered.
    // Without this handshake, messages posted during a webview refresh can be lost.
    console.log("[Kilo New] Webview ready")
    vscode.postMessage({ type: "webviewReady" })
  })

  const startLogin = () => {
    const status = deviceAuth().status
    if (status === "initiating" || status === "pending") {
      return
    }
    preflight = undefined
    nextFlow()
    setDeviceAuth({ status: "initiating" })
    vscode.postMessage({ type: "login" })
  }

  /**
   * Route any "Sign In" action through the Profile view so the user always
   * sees the device-auth UI (URL, QR, code, timer, cancel). Entry points
   * outside the Profile page — e.g. the Kilo Gateway card in the Providers
   * settings tab, the provider picker, or chat auth errors — must call this
   * helper instead of `startLogin()` directly. Webviews without an inline
   * Profile view (such as Agent Manager) intercept `LOGIN_EVENT` via
   * `interceptLogin()` to open the Profile panel and trigger login there.
   */
  const goToLogin = () => {
    const event = new CustomEvent(LOGIN_EVENT, { cancelable: true })
    if (!window.dispatchEvent(event)) return
    window.postMessage({ type: "navigate", view: "profile" }, window.origin)
    startLogin()
  }

  const startReconnect = () => {
    const status = deviceAuth().status
    if (status === "initiating" || status === "pending") return
    // The card stays locally owned until the CLI names an attempt or a newer action replaces it.
    preflight = nextFlow()
    setReconnectConfirm(undefined)
    setDeviceAuth({ status: "initiating", kind: "reconnect" })
    vscode.postMessage({ type: "reconnectKilo" })
  }

  const confirmReconnect = (attemptID: string) => {
    preflight = undefined
    nextFlow()
    setReconnectConfirm(undefined)
    setDeviceAuth({ status: "initiating", kind: "reconnect", attemptID })
    vscode.postMessage({ type: "confirmReconnect", attemptID })
  }

  const requestProviderUsage = () => {
    setProviderUsageLoading(true)
    setProviderUsageError(undefined)
    vscode.postMessage({ type: "requestProviderUsage" })
  }

  const refreshProviderUsage = () => {
    setProviderUsageLoading(true)
    setProviderUsageError(undefined)
    vscode.postMessage({ type: "refreshProviderUsage" })
  }

  const value: ServerContextValue = {
    connectionState,
    serverInfo,
    extensionVersion,
    errorMessage,
    errorDetails,
    isConnected: () => connectionState() === "connected",
    profileData,
    profileStatus,
    profileLoading,
    providerUsage,
    providerUsageLoading,
    providerUsageError,
    requestProviderUsage,
    refreshProviderUsage,
    deviceAuth,
    reconnectConfirm,
    startReconnect,
    confirmReconnect,
    startLogin,
    goToLogin,
    vscodeLanguage,
    languageOverride,
    workspaceDirectory,
    gitInstalled,
  }

  return <ServerContext.Provider value={value}>{props.children}</ServerContext.Provider>
}

export function useServer(): ServerContextValue {
  const context = useContext(ServerContext)
  if (!context) {
    throw new Error("useServer must be used within a ServerProvider")
  }
  return context
}
