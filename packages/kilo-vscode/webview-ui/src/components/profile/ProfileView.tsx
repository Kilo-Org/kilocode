// Main's ProfileView. Only the data calls changed: the v1 webview messages are the v2 account binding
// (v2/profile.ts) and the relay's `open`.
import { Component, Show, createMemo, onMount } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card } from "@kilocode/kilo-ui/card"
import { Select } from "@kilocode/kilo-ui/select"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../../context/language"
import { useV2 } from "../../v2/client"
import type { Profile, ReconnectSettlement } from "../../v2/profile"
import {
  ORG_SELECTION,
  PERSONAL_SELECTION,
  UNSELECTED_SELECTION,
  organizationSelection,
  selectionOf,
} from "../../v2/profile-organization"
import DeviceAuthCard from "./DeviceAuthCard"
import OrgDeviceChallengeCard from "./OrgDeviceChallengeCard"
import { ProviderUsageCards } from "./ProviderUsageCards"

export interface ProfileViewProps {
  profile: Profile
}

const formatBalance = (amount: number): string => {
  return `$${amount.toFixed(2)}`
}

interface OrgOption {
  value: string
  label: string
  description?: string
}

/**
 * The account choices: Personal plus the selectable teams. A filtered-out active team still keeps Personal, so a
 * user whose organization was removed from the issuer list can switch back, matching the TUI `/teams`.
 */
export function accountChoices(
  orgs: readonly { id: string; name: string; role?: string }[],
  personal: boolean,
  current: string | null,
  personalLabel: string,
): OrgOption[] {
  if (orgs.length === 0 && !(personal && current !== null)) return []
  return [
    ...(personal ? [{ value: PERSONAL_SELECTION, label: personalLabel }] : []),
    ...orgs.map((org) => ({ value: organizationSelection(org.id), label: org.name, description: org.role })),
  ]
}

function ReconnectSettlementCard(props: { profile: Profile; phase: ReconnectSettlement }) {
  const language = useLanguage()
  const expired = () => props.phase.reason === "expired"
  const cleanup = () => props.phase.step === "cleanup" || props.phase.step === "checking-cleanup"
  return (
    <Card style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
      <p role="status">
        {language.t(
          cleanup()
            ? "profile.reconnect.cleanupPending"
            : expired()
              ? "profile.reconnect.releasingExpired"
              : props.phase.step !== "ready"
                ? "profile.reconnect.stopping"
                : "profile.reconnect.stopUnknown",
        )}
      </p>
      <Show when={props.phase.step === "ready" || props.phase.step === "cleanup"}>
        <Show when={!expired() || cleanup()}>
          <Button variant="secondary" onClick={() => props.profile.checkSettlement(props.phase)}>
            {language.t(cleanup() ? "profile.reconnect.checkRetry" : "profile.reconnect.checkStatus")}
          </Button>
        </Show>
      </Show>
      <Show when={props.phase.step === "ready" || cleanup()}>
        <Show
          when={cleanup()}
          fallback={
            <Button variant="ghost" onClick={() => props.profile.releaseSettlement(props.phase)}>
              {language.t(expired() ? "profile.reconnect.releaseExpired" : "common.cancel")}
            </Button>
          }
        >
          <Button variant="ghost" onClick={() => props.profile.dismissReconnect(props.phase.flow)}>
            {language.t("profile.reconnect.back")}
          </Button>
        </Show>
      </Show>
    </Card>
  )
}

const ProfileView: Component<ProfileViewProps> = (props) => {
  const v2 = useV2()
  const language = useLanguage()
  const profileData = () => props.profile.data()
  const profileStatus = () => props.profile.status()
  const activeAuth = () => {
    const phase = props.profile.auth()
    return phase.status === "idle" ? undefined : phase
  }

  const personal = createMemo(() => profileData()?.profile.hasPersonalAccount !== false)

  // Load current profile and usage when navigating to this view.
  onMount(() => {
    props.profile.refresh()
    props.profile.requestUsage()
  })

  const orgOptions = createMemo<OrgOption[]>(() =>
    accountChoices(
      profileData()?.profile.organizations ?? [],
      personal(),
      profileData()?.profile.organizationID ?? null,
      language.t("profile.personalAccount"),
    ),
  )

  // The account in use: its team, Personal, or the unselected placeholder for an org-only account that has not
  // selected yet. Both this view and the store use the same representation, so a refusal's origin always matches.
  const currentId = createMemo(() => selectionOf(profileData()?.profile))

  const currentOrg = createMemo(() => {
    return orgOptions().find((o) => o.value === currentId())
  })

  // A filtered-out active team still names itself in the trigger instead of rendering blank.
  const currentChoice = createMemo<OrgOption>(() => {
    const found = currentOrg()
    if (found) return found
    const id = profileData()?.profile.organizationID ?? null
    if (id !== null) return { value: organizationSelection(id), label: profileData()?.profile.organizationName ?? id }
    return { value: UNSELECTED_SELECTION, label: language.t("profile.account.unselected") }
  })

  const showAccounts = createMemo(() => orgOptions().length > 0 || (profileData()?.profile.organizationID ?? null) !== null)

  const selectOrg = (option: OrgOption | undefined) => {
    if (!option || option.value === UNSELECTED_SELECTION) return
    if (option.value === currentId()) return
    props.profile.setOrganization(
      option.value === PERSONAL_SELECTION ? null : option.value.slice(ORG_SELECTION.length),
    )
  }

  // A refusal belongs to the account it was read from: once that account is gone or moved on, it no longer shows.
  const orgFailure = createMemo(() => {
    const phase = props.profile.orgSwitch()
    if (phase.kind !== "failed") return
    if (!profileData()) return
    if (currentId() !== phase.origin) return
    return phase
  })

  // While approval is pending the current account stays active; the pending card names the wait and offers Cancel.
  const orgSwitching = createMemo(() => {
    const phase = props.profile.orgSwitch()
    return phase.kind === "switching" ? phase : undefined
  })
  // An SSO organization approved through the device flow: the code and the browser link, until approval or Cancel.
  const orgChallenge = createMemo(() => {
    const phase = props.profile.orgSwitch()
    return phase.kind === "challenge" ? phase : undefined
  })
  const orgBusy = createMemo(() => {
    const kind = props.profile.orgSwitch().kind
    return kind === "switching" || kind === "challenge" || kind === "reconciling"
  })

  // A committed switch keeps saying what still needs attention, with no Retry that would repeat the mutation.
  const orgWarning = createMemo(() => {
    const phase = props.profile.orgSwitch()
    return phase.kind === "warning" ? phase : undefined
  })

  const retryable = (target: string) => {
    const id = currentId()
    return (
      id !== target &&
      (target === PERSONAL_SELECTION ? personal() : orgOptions().some((option) => option.value === target))
    )
  }

  const handleLogin = () => {
    props.profile.login()
  }

  const handleLogout = () => {
    props.profile.logout()
  }

  const handleRefresh = () => {
    props.profile.refresh()
  }

  const notice = () => {
    if (profileStatus() === "expired") return language.t("profile.expired")
    if (profileStatus() === "unavailable") return language.t("profile.unavailable")
    if (profileStatus() === "reconnect") return language.t("profile.reconnect")
    return language.t("profile.notLoggedIn")
  }

  const handleDashboard = () => {
    v2.open("https://app.kilo.ai/profile")
  }

  const openExternal = (url: string) => {
    v2.open(url)
  }

  const handleTopUp = () => {
    v2.open("https://app.kilo.ai/credits")
  }

  const handleGetPass = () => {
    v2.open("https://kilo.ai/pricing/kilo-pass")
  }

  const usage = () => (
    <ProviderUsageCards
      data={props.profile.usage()}
      loading={props.profile.usageLoading()}
      error={props.profile.usageError()}
      onRefresh={() => props.profile.refreshUsage()}
      onOpen={openExternal}
      kiloPass={profileData()?.kiloPass}
      showKiloPass={
        !!profileData() &&
        (profileData()?.profile.organizationID ?? null) === null &&
        profileData()?.profile.hasPersonalAccount !== false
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
        <Show
          when={props.profile.auth().status === "idle" ? profileData() : undefined}
          fallback={
            <div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
              <Show
                keyed
                when={activeAuth()}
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
                      keyed
                      when={props.profile.offer()}
                      fallback={
                        <Show
                          when={profileStatus() === "unavailable"}
                          fallback={
                            <Button
                              variant="primary"
                              onClick={profileStatus() === "reconnect" ? () => props.profile.reconnect() : handleLogin}
                            >
                              {language.t(
                                profileStatus() === "reconnect" ? "profile.action.reconnect" : "profile.action.login",
                              )}
                            </Button>
                          }
                        >
                          <Button variant="secondary" onClick={handleRefresh}>
                            {language.t("common.retry")}
                          </Button>
                        </Show>
                      }
                    >
                      {(offer) => (
                        <Button variant="primary" onClick={() => props.profile.reconnect(offer)}>
                          {language.t("profile.reconnect.action")}
                        </Button>
                      )}
                    </Show>
                  </>
                }
              >
                {(phase) => {
                  if (phase.status === "settling") {
                    return <ReconnectSettlementCard profile={props.profile} phase={phase} />
                  }
                  if (phase.status === "stopping-connect") {
                    return (
                      <Card style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                        <p role="status">{language.t("profile.reconnect.stopping")}</p>
                        <Button variant="ghost" onClick={() => props.profile.dismissReconnect(phase.flow)}>
                          {language.t("profile.reconnect.back")}
                        </Button>
                      </Card>
                    )
                  }
                  if (phase.status === "held" || phase.status === "confirming") {
                    return (
                      <Card style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                        <strong>{language.t("profile.reconnect.confirmTitle")}</strong>
                        <div>{phase.confirmation.name || phase.confirmation.displayName}</div>
                        <div>{phase.confirmation.email}</div>
                        <Show when={phase.status === "held" && phase.retry}>
                          <p role="status">{language.t("profile.reconnect.confirmUnknown")}</p>
                        </Show>
                        <Button
                          variant="primary"
                          disabled={phase.status === "confirming"}
                          onClick={() => phase.status === "held" && props.profile.confirm(phase)}
                        >
                          {language.t(
                            phase.status === "confirming"
                              ? "profile.reconnect.confirming"
                              : phase.retry === "status"
                                ? "profile.reconnect.checkStatus"
                                : "profile.reconnect.confirm",
                          )}
                        </Button>
                        <Button variant="ghost" onClick={() => props.profile.cancel(phase.flow, phase.attemptID)}>
                          {language.t("common.cancel")}
                        </Button>
                      </Card>
                    )
                  }
                  const challenge = phase.status === "pending" ? phase.challenge : undefined
                  const error =
                    phase.status === "error" &&
                    (phase.rateLimitedSeconds !== undefined
                      ? language.t("profile.rateLimited", { seconds: phase.rateLimitedSeconds })
                      : (phase.error ??
                        (phase.mode === "reconnect" ? language.t("profile.reconnect.failed") : undefined)))
                  return (
                    <DeviceAuthCard
                      status={phase.status}
                      reconnect={phase.mode === "reconnect"}
                      code={challenge?.code}
                      verificationUrl={challenge?.verificationUrl}
                      expires={challenge?.expires}
                      error={error || undefined}
                      onCancel={() =>
                        props.profile.cancel(phase.flow, "attemptID" in phase ? phase.attemptID : undefined)
                      }
                      onRetry={() => props.profile.retry(phase.flow)}
                      onDismiss={
                        phase.mode === "reconnect" ? () => props.profile.dismissReconnect(phase.flow) : undefined
                      }
                    />
                  )
                }}
              </Show>
            </div>
          }
        >
          {(data) => (
            <div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
              <Show when={profileStatus() === "unavailable"}>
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
              <Show when={data().cleanupPending}>
                <Card>
                  <p
                    style={{
                      "font-size": "var(--kilo-font-size-13)",
                      color: "var(--vscode-foreground)",
                      margin: "0 0 8px 0",
                    }}
                  >
                    {language.t("profile.cleanupPending")}
                  </p>
                  <Button
                    variant="secondary"
                    onClick={() => props.profile.retryLegacyCleanup()}
                    disabled={props.profile.cleanupRetrying()}
                  >
                    {language.t("common.retry")}
                  </Button>
                </Card>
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
              <Show when={showAccounts()}>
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
                    current={currentChoice()}
                    value={(o) => o.value}
                    label={(o) => o.label}
                    onSelect={selectOrg}
                    variant="secondary"
                    size="small"
                    triggerVariant="settings"
                    disabled={orgBusy() || props.profile.signingOut()}
                  />
                </Card>
              </Show>

              <Show when={orgFailure()}>
                {(phase) => (
                  <Card style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                    <p
                      role="alert"
                      style={{
                        "font-size": "var(--kilo-font-size-13)",
                        color: "var(--vscode-errorForeground)",
                        margin: 0,
                      }}
                    >
                      {phase().message || language.t("profile.organization.failed")}
                    </p>
                    <Show when={retryable(phase().target)}>
                      <Button variant="secondary" size="small" onClick={() => props.profile.retryOrganization()}>
                        {language.t("common.retry")}
                      </Button>
                    </Show>
                  </Card>
                )}
              </Show>

              {/* Balance */}
              <Show when={typeof data().balance?.balance === "number" && { amount: data().balance?.balance ?? 0 }}>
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
                          {formatBalance(balance().amount)}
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

        <Show when={orgSwitching()}>
          <Card>
            <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <p
                role="status"
                style={{
                  "font-size": "var(--kilo-font-size-13)",
                  color: "var(--vscode-descriptionForeground)",
                  margin: 0,
                }}
              >
                {language.t("profile.organization.waiting")}
              </p>
              <Button variant="ghost" size="small" onClick={() => props.profile.cancelOrganization()}>
                {language.t("common.cancel")}
              </Button>
            </div>
          </Card>
        </Show>

        <Show when={orgChallenge()}>
          {(phase) => (
            <OrgDeviceChallengeCard
              url={phase().url}
              completeUrl={phase().completeUrl}
              code={phase().code}
              expiresAt={phase().expiresAt}
              onOpen={(url) => v2.open(url, true)}
              onCancel={() => props.profile.cancelOrganization()}
            />
          )}
        </Show>

        <Show when={orgWarning()}>
          {(phase) => (
            <Card style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
              <p
                role="alert"
                style={{
                  "font-size": "var(--kilo-font-size-13)",
                  color: "var(--vscode-descriptionForeground)",
                  margin: 0,
                }}
              >
                {phase().message || language.t("profile.organization.failed")}
              </p>
            </Card>
          )}
        </Show>

        <Show when={!profileData()}>{usage()}</Show>
      </div>
    </div>
  )
}

export default ProfileView
