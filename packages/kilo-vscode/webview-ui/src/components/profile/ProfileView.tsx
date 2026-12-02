import { Component, Show, createSignal, createMemo, onMount, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card } from "@kilocode/kilo-ui/card"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Select } from "@kilocode/kilo-ui/select"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useVSCode } from "../../context/vscode"
import { useLanguage } from "../../context/language"
import DeviceAuthCard from "./DeviceAuthCard"
import type { ProfileData, ProviderUsageData, DeviceAuthState } from "../../types/messages"
import { ProviderUsageCards } from "./ProviderUsageCards"

export type { ProfileData }

export interface ProfileViewProps {
  profileData: ProfileData | null | undefined
  /** Why the latest profile read returned no profile: a rejected login, or a read that could not complete. */
  profileStatus?: "expired" | "unavailable"
  deviceAuth: DeviceAuthState
  /** The CLI verified no prior account; the user must approve the account it shows. */
  /** Only a managed CLI with no active managed grant may offer Reconnect Kilo. */
  reconnectAvailable?: boolean
  reconnectConfirm?: {
    attemptID: string
    account?: { email: string; name?: string }
    displayName?: string
    error?: string
  }
  onReconnect: () => void
  onConfirmReconnect: (attemptID: string) => void
  providerUsage?: ProviderUsageData
  providerUsageLoading?: boolean
  providerUsageError?: string
  onLogin: () => void
  onRequestProviderUsage?: () => void
  onRefreshProviderUsage?: () => void
}

const formatBalance = (amount: number): string => {
  return `$${amount.toFixed(2)}`
}

const PERSONAL = "personal"

interface OrgOption {
  value: string
  label: string
  description?: string
}

/**
 * The account the selector shows, and the one its options are compared against:
 * the explicit organization, else personal when the profile has one, else the
 * first organization the selector lists (and personal when it lists none).
 * Both the displayed value and a switch attempt's recorded origin come from
 * here, so the panel never compares one derivation against another.
 */
const shownAccount = (profile: ProfileData | null | undefined): string => {
  if (profile?.currentOrgId) return profile.currentOrgId
  if (profile?.profile.hasPersonalAccount !== false) return PERSONAL
  return profile?.profile.organizations?.[0]?.id ?? PERSONAL
}

/** One switch attempt: awaiting its correlated result, or failed with its message and target kept for retry. */
type Attempt =
  | { kind: "idle" }
  | { kind: "pending"; requestID: string; target: string; origin: string }
  | { kind: "failed"; message: string; target: string; origin: string }

const ProfileView: Component<ProfileViewProps> = (props) => {
  const vscode = useVSCode()
  const language = useLanguage()
  const [attempt, setAttempt] = createSignal<Attempt>({ kind: "idle" })
  const [reconnectOpen, setReconnectOpen] = createSignal(false)

  const personal = createMemo(() => props.profileData?.profile.hasPersonalAccount !== false)
  const signed = createMemo(() => (props.deviceAuth.status === "idle" ? props.profileData : null))
  const pendingAuth = () => {
    const auth = props.deviceAuth
    return auth.status === "pending" ? auth : undefined
  }
  const failedAuth = () => {
    const auth = props.deviceAuth
    return auth.status === "error" ? auth : undefined
  }

  // Load current profile and usage when navigating to this view.
  onMount(() => {
    vscode.postMessage({ type: "refreshProfile" })
    vscode.postMessage({ type: "requestReconnectAvailability" })
    props.onRequestProviderUsage?.()
  })

  // The correlated result owns termination: only the reply to this component's
  // request may clear the pending state, so a late reply is ignored. A null
  // profile means the session ended, so no attempt may outlive it either. A
  // failed attempt also ends once a later profile read makes the selector show
  // an account other than the one it started from: a push that still resolves to
  // the origin leaves it unconfirmed, while any other account means the applied
  // context moved on (here or in the other surface), so a stale alert and a
  // Retry for an applied switch cannot survive. Both sides go through
  // `shownAccount`, so the comparison matches what the selector displays.
  const unsubscribe = vscode.onMessage((message) => {
    const state = attempt()
    if (message.type === "profileData") {
      if (message.data === null) {
        setAttempt({ kind: "idle" })
        return
      }
      if (state.kind === "failed" && shownAccount(message.data) !== state.origin) {
        setAttempt({ kind: "idle" })
      }
      return
    }
    if (message.type !== "organizationSwitchResult") return
    if (state.kind !== "pending" || state.requestID !== message.requestID) return
    if (message.ok) {
      setAttempt({ kind: "idle" })
      return
    }
    setAttempt({ kind: "failed", message: message.error ?? "", target: state.target, origin: state.origin })
  })
  onCleanup(unsubscribe)

  const orgOptions = createMemo<OrgOption[]>(() => {
    const orgs = props.profileData?.profile.organizations ?? []
    if (orgs.length === 0) return []
    return [
      ...(personal() ? [{ value: PERSONAL, label: language.t("profile.personalAccount") }] : []),
      ...orgs.map((org) => ({ value: org.id, label: org.name, description: org.role })),
    ]
  })

  const currentId = createMemo(() => shownAccount(props.profileData))

  // The selector is locked for the whole attempt, not just until the refreshed
  // profile arrives: the host pushes that profile before the result, and an
  // early second pick would replace the attempt and discard the first reply.
  const switching = createMemo(() => attempt().kind === "pending")

  const failure = createMemo(() => {
    const state = attempt()
    if (state.kind !== "failed") return undefined
    const message = state.message.trim()
    return message || language.t("profile.switchFailed")
  })

  const currentOrg = createMemo(() => {
    return orgOptions().find((o) => o.value === currentId())
  })

  const submit = (target: string) => {
    const requestID = crypto.randomUUID()
    setAttempt({ kind: "pending", requestID, target, origin: shownAccount(props.profileData) })
    vscode.postMessage({
      type: "setOrganization",
      organizationId: target === PERSONAL ? null : target,
      requestID,
    })
  }

  const selectOrg = (option: OrgOption | undefined) => {
    if (!option) return
    if (option.value === currentId()) return
    submit(option.value)
  }

  const retry = () => {
    const state = attempt()
    if (state.kind !== "failed") return
    submit(state.target)
  }

  const handleLogin = () => {
    props.onLogin()
  }

  const handleLogout = () => {
    vscode.postMessage({ type: "logout" })
  }

  const handleRefresh = () => {
    vscode.postMessage({ type: "refreshProfile" })
  }

  const notice = () => {
    if (props.profileStatus === "expired") return language.t("profile.expired")
    if (props.profileStatus === "unavailable") return language.t("profile.unavailable")
    return language.t("profile.notLoggedIn")
  }

  const handleDashboard = () => {
    vscode.postMessage({ type: "openExternal", url: "https://app.kilo.ai/profile" })
  }

  const openExternal = (url: string) => {
    vscode.postMessage({ type: "openExternal", url })
  }

  const handleTopUp = () => {
    vscode.postMessage({ type: "openExternal", url: "https://app.kilo.ai/credits" })
  }

  const handleGetPass = () => {
    vscode.postMessage({ type: "openExternal", url: "https://kilo.ai/pricing/kilo-pass" })
  }

  const handleCancelLogin = () => {
    setReconnectOpen(false)
    const auth = props.deviceAuth
    const attemptID = props.reconnectConfirm?.attemptID ?? ("attemptID" in auth ? auth.attemptID : undefined)
    vscode.postMessage(attemptID === undefined ? { type: "cancelLogin" } : { type: "cancelLogin", attemptID })
  }

  const reconnect = () => {
    setReconnectOpen(false)
    props.onReconnect()
  }

  const confirmReconnect = () => {
    const attemptID = props.reconnectConfirm?.attemptID
    if (attemptID === undefined) return
    setReconnectOpen(false)
    props.onConfirmReconnect(attemptID)
  }

  const usage = () => (
    <ProviderUsageCards
      data={props.providerUsage}
      loading={props.providerUsageLoading ?? !props.providerUsage}
      error={props.providerUsageError}
      onRefresh={() => props.onRefreshProviderUsage?.()}
      onOpen={openExternal}
      kiloPass={props.profileData?.kiloPass}
      showKiloPass={
        !!props.profileData &&
        (props.profileData.currentOrgId ?? null) === null &&
        props.profileData.profile.hasPersonalAccount !== false
      }
      onGetKiloPass={handleGetPass}
    />
  )

  /** The Reconnect entry, shown with a profile (legacy grant) and without one (the CLI answers no profile). */
  const reconnectCard = (email?: string) => (
    <Show when={props.reconnectAvailable === true}>
      <Card style={{ display: "flex", "flex-direction": "column", gap: "10px" }}>
        <p
          style={{
            "font-size": "var(--kilo-font-size-11)",
            "text-transform": "uppercase",
            "letter-spacing": "0.5px",
            color: "var(--vscode-descriptionForeground)",
            margin: 0,
          }}
        >
          {language.t("profile.reconnect.title")}
        </p>
        <p
          style={{
            "font-size": "var(--kilo-font-size-12)",
            color: "var(--vscode-descriptionForeground)",
            margin: 0,
          }}
        >
          {language.t("profile.reconnect.description")}
        </p>
        <Show
          when={reconnectOpen()}
          fallback={
            <Button variant="secondary" size="small" onClick={() => setReconnectOpen(true)}>
              {language.t("profile.reconnect.action")}
            </Button>
          }
        >
          <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
            <Button variant="primary" size="small" onClick={reconnect}>
              {email === undefined
                ? language.t("profile.reconnect.action")
                : language.t("profile.reconnect.confirm", { account: email })}
            </Button>
            <Button variant="ghost" size="small" onClick={() => setReconnectOpen(false)}>
              {language.t("profile.reconnect.cancel")}
            </Button>
          </div>
        </Show>
      </Card>
    </Show>
  )

  return (
    <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0, overflow: "hidden" }}>
      <div
        style={{
          padding: "12px 16px",
          "border-bottom": "1px solid var(--border-weak-base)",
          display: "flex",
          "align-items": "center",
          gap: "8px",
        }}
      >
        <h2 style={{ "font-size": "var(--kilo-font-size-16)", "font-weight": "600", margin: 0 }}>
          {language.t("profile.title")}
        </h2>
      </div>
      <div
        data-profile-scroll
        style={{
          flex: 1,
          "min-height": 0,
          "overflow-y": "auto",
          "overflow-x": "hidden",
          padding: "16px",
          "max-width": "480px",
          margin: "0 auto",
          width: "100%",
          "box-sizing": "border-box",
        }}
      >
        <Show when={props.reconnectConfirm}>
          {(confirm) => (
            <Card style={{ display: "flex", "flex-direction": "column", gap: "10px" }}>
              <p
                style={{
                  "font-size": "var(--kilo-font-size-13)",
                  "font-weight": "600",
                  color: "var(--vscode-foreground)",
                  margin: 0,
                }}
              >
                {language.t("profile.reconnect.confirm.title")}
              </p>
              <p
                style={{
                  "font-size": "var(--kilo-font-size-12)",
                  color: "var(--vscode-descriptionForeground)",
                  margin: 0,
                }}
              >
                {language.t("profile.reconnect.confirm.description")}
              </p>
              <p
                style={{
                  "font-size": "var(--kilo-font-size-13)",
                  color: "var(--vscode-foreground)",
                  margin: 0,
                }}
              >
                {confirm().account?.name || confirm().account?.email || confirm().displayName}
              </p>
              <Show when={confirm().account?.name && confirm().account?.email}>
                <p
                  style={{
                    "font-size": "var(--kilo-font-size-12)",
                    color: "var(--vscode-descriptionForeground)",
                    margin: 0,
                  }}
                >
                  {confirm().account?.email}
                </p>
              </Show>
              <Show when={confirm().error}>
                <p
                  style={{
                    "font-size": "var(--kilo-font-size-12)",
                    color: "var(--vscode-errorForeground)",
                    margin: 0,
                  }}
                >
                  {confirm().error}
                </p>
              </Show>
              <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                <Button variant="primary" size="small" onClick={confirmReconnect}>
                  {language.t("profile.reconnect.confirm.account", {
                    account: confirm().account?.email ?? confirm().displayName ?? "",
                  })}
                </Button>
                <Button variant="ghost" size="small" onClick={handleCancelLogin}>
                  {language.t("profile.reconnect.cancel")}
                </Button>
              </div>
            </Card>
          )}
        </Show>
        <Show
          when={signed()}
          fallback={
            <Show when={!props.reconnectConfirm}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
                <Show
                  when={props.deviceAuth.status !== "idle"}
                  fallback={
                    <>
                      <p
                        style={{
                          "font-size": "var(--kilo-font-size-13)",
                          color: "var(--vscode-descriptionForeground)",
                          margin: "0 0 8px 0",
                        }}
                      >
                        {notice()}
                      </p>
                      <Show
                        when={props.profileStatus === "unavailable"}
                        fallback={
                          <Button variant="primary" onClick={handleLogin}>
                            {language.t("profile.action.login")}
                          </Button>
                        }
                      >
                        <Button variant="secondary" onClick={handleRefresh}>
                          {language.t("common.retry")}
                        </Button>
                      </Show>
                      {reconnectCard()}
                    </>
                  }
                >
                  <DeviceAuthCard
                    status={props.deviceAuth.status}
                    code={pendingAuth()?.code}
                    verificationUrl={pendingAuth()?.verificationUrl}
                    expiresIn={pendingAuth()?.expiresIn}
                    error={failedAuth()?.error}
                    retryAfterSeconds={failedAuth()?.retryAfterSeconds}
                    kind={props.deviceAuth.kind}
                    onCancel={handleCancelLogin}
                    onRetry={props.deviceAuth.kind === "reconnect" ? reconnect : handleLogin}
                  />
                </Show>
              </div>
            </Show>
          }
        >
          {(data) => (
            <div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
              <Show when={props.profileStatus === "unavailable"}>
                <p
                  style={{
                    "font-size": "var(--kilo-font-size-12)",
                    color: "var(--vscode-descriptionForeground)",
                    margin: "0",
                  }}
                >
                  {language.t("profile.stale")}
                </p>
              </Show>
              {/* User header */}
              <Card>
                <p
                  style={{
                    "font-size": "var(--kilo-font-size-14)",
                    "font-weight": "600",
                    color: "var(--vscode-foreground)",
                    margin: "0 0 4px 0",
                  }}
                >
                  {data().profile.name || data().profile.email}
                </p>
                <p
                  style={{
                    "font-size": "var(--kilo-font-size-12)",
                    color: "var(--vscode-descriptionForeground)",
                    margin: 0,
                  }}
                >
                  {data().profile.email}
                </p>
              </Card>

              {reconnectCard(data().profile.email)}

              {/* Organization selector */}
              <Show when={orgOptions().length > 0}>
                <Card>
                  <p
                    style={{
                      "font-size": "var(--kilo-font-size-11)",
                      "text-transform": "uppercase",
                      "letter-spacing": "0.5px",
                      color: "var(--vscode-descriptionForeground)",
                      margin: "0 0 8px 0",
                    }}
                  >
                    Account
                  </p>
                  <Select
                    options={orgOptions()}
                    current={currentOrg()}
                    value={(o) => o.value}
                    label={(o) => o.label}
                    onSelect={selectOrg}
                    variant="secondary"
                    size="small"
                    triggerVariant="settings"
                    disabled={switching()}
                  />
                  <Show when={failure()}>
                    {(message) => (
                      <div
                        role="alert"
                        style={{
                          display: "flex",
                          "align-items": "center",
                          gap: "8px",
                          margin: "8px 0 0 0",
                        }}
                      >
                        <p
                          style={{
                            "font-size": "var(--kilo-font-size-12)",
                            color: "var(--vscode-errorForeground)",
                            margin: 0,
                          }}
                        >
                          {message()}
                        </p>
                        <Button class="profile-switch-retry" variant="ghost" size="small" onClick={retry}>
                          {language.t("common.retry")}
                        </Button>
                      </div>
                    )}
                  </Show>
                </Card>
              </Show>

              {/* Balance */}
              <Show when={data().balance}>
                {(balance) => (
                  <Card style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
                    <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between" }}>
                      <div>
                        <p
                          style={{
                            "font-size": "var(--kilo-font-size-11)",
                            "text-transform": "uppercase",
                            "letter-spacing": "0.5px",
                            color: "var(--vscode-descriptionForeground)",
                            margin: "0 0 4px 0",
                          }}
                        >
                          {language.t("profile.balance.title")}
                        </p>
                        <p
                          style={{
                            "font-size": "var(--kilo-font-size-18)",
                            "font-weight": "600",
                            color: "var(--vscode-foreground)",
                            margin: 0,
                          }}
                        >
                          {formatBalance(balance().balance)}
                        </p>
                      </div>
                      <Tooltip value={language.t("profile.balance.refresh")} placement="left">
                        <Button variant="ghost" size="small" onClick={handleRefresh}>
                          ↻ {language.t("common.refresh")}
                        </Button>
                      </Tooltip>
                    </div>
                  </Card>
                )}
              </Show>

              {/* Action buttons */}
              <div style={{ display: "flex", gap: "8px" }}>
                <Button variant="secondary" onClick={handleDashboard} style={{ flex: "1" }}>
                  {language.t("profile.action.dashboard")}
                </Button>
                <Button variant="secondary" onClick={handleTopUp} style={{ flex: "1" }}>
                  {language.t("profile.action.topUp")}
                </Button>
                <Button
                  variant="ghost"
                  onClick={handleLogout}
                  style={{ flex: "1", color: "var(--vscode-errorForeground)" }}
                >
                  {language.t("profile.action.logout")}
                </Button>
              </div>

              {usage()}
            </div>
          )}
        </Show>

        <Show when={!signed()}>{usage()}</Show>
      </div>
    </div>
  )
}

export default ProfileView
