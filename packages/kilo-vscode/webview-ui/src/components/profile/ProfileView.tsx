import { Component, Show, createSignal, createMemo, createUniqueId, onMount, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card, CardDescription } from "@kilocode/kilo-ui/card"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Select } from "@kilocode/kilo-ui/select"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useVSCode } from "../../context/vscode"
import { useLanguage } from "../../context/language"
import DeviceAuthCard from "./DeviceAuthCard"
import type {
  ProfileData,
  ProviderUsageData,
  DeviceAuthState,
  OrganizationSwitchChallengeMessage,
  OrganizationSwitchResultMessage,
} from "../../types/messages"
import { ProviderUsageCards } from "./ProviderUsageCards"
import { OrgDeviceChallenge } from "./OrgDeviceChallenge"
import { allowsPersonal, needsOrganization, switchError } from "./organization"

export type { ProfileData }

export interface ProfileViewProps {
  profileData: ProfileData | null | undefined
  /** Why the latest profile read returned no profile: a rejected login, or a read that could not complete. */
  profileStatus?: "expired" | "unavailable"
  /** True while the initial profile read is still in flight so signed-in users do not flash "Not logged in". */
  profileLoading?: boolean
  deviceAuth: DeviceAuthState
  /** The CLI verified no prior account; the user must approve the account it shows. */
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
const UNAVAILABLE = "unavailable"

interface OrgOption {
  value: string
  label: string
  description?: string
}

/** Managed policy scope is explicit. Only the legacy picker defaults to the first organization. */
const shownAccount = (profile: ProfileData | null | undefined): string | undefined => {
  if (profile?.currentOrgId) return profile.currentOrgId
  if (allowsPersonal(profile)) return PERSONAL
  if (profile?.policyOrganization) return undefined
  return profile?.profile.organizations?.[0]?.id ?? PERSONAL
}

/**
 * One switch attempt: awaiting its correlated result, waiting on a device code the user approves in the browser, or
 * failed with its message and target kept for retry.
 */
type Attempt =
  | { kind: "idle" }
  | { kind: "pending"; requestID: string; target: string }
  | { kind: "challenge"; requestID: string; target: string; challenge: OrganizationSwitchChallengeMessage }
  | { kind: "failed"; result: OrganizationSwitchResultMessage; target: string; origin: string | undefined }

const ProfileView: Component<ProfileViewProps> = (props) => {
  const vscode = useVSCode()
  const language = useLanguage()
  const hint = createUniqueId()
  const [attempt, setAttempt] = createSignal<Attempt>({ kind: "idle" })

  const policy = () => props.profileData?.policyOrganization === true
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
    props.onRequestProviderUsage?.()
  })

  // The correlated result owns termination: only the reply to this component's
  // request may clear the pending state, so a late reply is ignored. A null
  // profile means the session ended, so no attempt may outlive it either. A
  // failed attempt also ends once a later profile read makes the selector show
  // a different selection than the one shown when the failure arrived.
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
    if (message.type === "organizationSwitchChallenge") {
      if (state.kind !== "pending" || state.requestID !== message.requestID) return
      setAttempt({
        kind: "challenge",
        requestID: state.requestID,
        target: state.target,
        challenge: message,
      })
      return
    }
    if (message.type !== "organizationSwitchResult") return
    if ((state.kind !== "pending" && state.kind !== "challenge") || state.requestID !== message.requestID) return
    if (message.ok || message.cancelled) {
      setAttempt({ kind: "idle" })
      return
    }
    setAttempt({ kind: "failed", result: message, target: state.target, origin: shownAccount(props.profileData) })
  })
  onCleanup(unsubscribe)

  const orgOptions = createMemo<OrgOption[]>(() => {
    const orgs = props.profileData?.profile.organizations ?? []
    if (orgs.length === 0 && (!policy() || !props.profileData?.currentOrgId)) return []
    return [
      ...(allowsPersonal(props.profileData) ? [{ value: PERSONAL, label: language.t("profile.personalAccount") }] : []),
      ...orgs.map((org) => ({ value: org.id, label: org.name, description: org.role })),
    ]
  })

  const currentId = createMemo(() => shownAccount(props.profileData))

  // The selector is locked for the whole attempt, not just until the refreshed
  // profile arrives: the host pushes that profile before the result, and an
  // early second pick would replace the attempt and discard the first reply.
  const switching = createMemo(() => attempt().kind === "pending" || attempt().kind === "challenge")

  const challenge = createMemo(() => {
    const state = attempt()
    return state.kind === "challenge" ? state : undefined
  })

  const failure = createMemo(() => {
    const state = attempt()
    if (state.kind !== "failed") return undefined
    return switchError(state.result, language.t, policy())
  })

  const currentOrg = createMemo(() => {
    const option = orgOptions().find((o) => o.value === currentId())
    if (option || !policy()) return option
    // Keep Select controlled even with no verified selection; a pick cannot fill an uncontrolled value.
    const label = needsOrganization(props.profileData) ? "profile.selectOrganization" : "profile.unavailableAccount"
    return { value: UNAVAILABLE, label: language.t(label) }
  })

  const submit = (target: string) => {
    const requestID = crypto.randomUUID()
    setAttempt({ kind: "pending", requestID, target })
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
    if (state.kind !== "failed" || !canRetry()) return
    submit(state.target)
  }

  const canRetry = () => {
    const state = attempt()
    return (
      state.kind === "failed" &&
      (!policy() || (state.target !== currentId() && orgOptions().some((o) => o.value === state.target)))
    )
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
    const auth = props.deviceAuth
    const attemptID = props.reconnectConfirm?.attemptID ?? ("attemptID" in auth ? auth.attemptID : undefined)
    vscode.postMessage(attemptID === undefined ? { type: "cancelLogin" } : { type: "cancelLogin", attemptID })
  }

  const reconnect = () => {
    props.onReconnect()
  }

  const confirmReconnect = () => {
    const attemptID = props.reconnectConfirm?.attemptID
    if (attemptID === undefined) return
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
        (policy() || ((props.profileData.currentOrgId ?? null) === null && allowsPersonal(props.profileData)))
      }
      onGetKiloPass={handleGetPass}
    />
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
                    <Show
                      when={!props.profileLoading || props.profileStatus !== undefined}
                      fallback={
                        <p
                          role="status"
                          style={{
                            "font-size": "var(--kilo-font-size-13)",
                            color: "var(--vscode-descriptionForeground)",
                            margin: "0 0 8px 0",
                          }}
                        >
                          {language.t("common.loading")}...
                        </p>
                      }
                    >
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
                        <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                          <Button variant="secondary" onClick={handleRefresh}>
                            {language.t("common.retry")}
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={handleLogout}
                            style={{ color: "var(--vscode-errorForeground)" }}
                          >
                            {language.t("profile.action.logout")}
                          </Button>
                        </div>
                      </Show>
                    </Show>
                  }
                >
                  <DeviceAuthCard
                    status={props.deviceAuth.status}
                    code={pendingAuth()?.code}
                    verificationUrl={pendingAuth()?.verificationUrl}
                    expiresIn={pendingAuth()?.expiresIn}
                    error={failedAuth()?.error}
                    retryAfterSeconds={failedAuth()?.retryAfterSeconds}
                    reason={failedAuth()?.reason}
                    kind={props.deviceAuth.kind}
                    onCancel={handleCancelLogin}
                    onRetry={props.deviceAuth.kind === "reconnect" ? reconnect : handleLogin}
                    onLogout={handleLogout}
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

              {/* Organization selector */}
              <Show when={orgOptions().length > 0 || (policy() && !!data().currentOrgId)}>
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
                    {policy() ? language.t("profile.policyOrganization") : "Account"}
                  </p>
                  <Show when={policy()}>
                    <CardDescription id={hint} class="profile-policy-hint">
                      {language.t("profile.policyOrganization.hint")}
                    </CardDescription>
                  </Show>
                  <Select
                    options={orgOptions()}
                    current={currentOrg()}
                    value={(o) => o.value}
                    label={(o) => o.label}
                    onSelect={selectOrg}
                    variant="secondary"
                    size="small"
                    triggerVariant="settings"
                    triggerProps={{
                      "aria-busy": switching(),
                      ...(policy()
                        ? { "aria-label": language.t("profile.policyOrganization"), "aria-describedby": hint }
                        : {}),
                    }}
                    disabled={switching() || orgOptions().length === 0}
                  />
                  <Show when={challenge()}>
                    {(state) => (
                      <OrgDeviceChallenge
                        challenge={state().challenge}
                        onCancel={() =>
                          vscode.postMessage({ type: "cancelOrganizationSwitch", requestID: state().requestID })
                        }
                      />
                    )}
                  </Show>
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
                        <Show when={canRetry()}>
                          <Button class="profile-switch-retry" variant="ghost" size="small" onClick={retry}>
                            {language.t("common.retry")}
                          </Button>
                        </Show>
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
