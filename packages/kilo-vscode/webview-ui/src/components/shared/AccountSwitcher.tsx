/**
 * AccountSwitcher component
 * Welcome header chooser for managed policy scope or legacy account selection.
 */

import { Component, createSignal, createMemo, createEffect, createUniqueId, For, Show, onCleanup } from "solid-js"
import { CardDescription } from "@kilocode/kilo-ui/card"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { useServer } from "../../context/server"
import { useVSCode } from "../../context/vscode"
import { useLanguage } from "../../context/language"
import { BalanceChip } from "./BalanceChip"
import type { OrganizationSwitchChallengeMessage, OrganizationSwitchResultMessage } from "../../types/messages"
import { allowsPersonal, needsOrganization, switchError } from "../profile/organization"
import { OrgDeviceChallenge } from "../profile/OrgDeviceChallenge"

/**
 * One request lifecycle: idle, awaiting its correlated result, waiting on a device code the user approves in the
 * browser, or failed with its target kept for retry.
 */
type Switch =
  | { kind: "idle" }
  | { kind: "switching"; requestID: string; target: string | null }
  | { kind: "challenge"; requestID: string; target: string | null; challenge: OrganizationSwitchChallengeMessage }
  | { kind: "failed"; result: OrganizationSwitchResultMessage; target: string | null; origin: string | null }

export const AccountSwitcher: Component<{ class?: string }> = (props) => {
  const server = useServer()
  const vscode = useVSCode()
  const language = useLanguage()
  const [open, setOpen] = createSignal(false)
  const [current, setSwitch] = createSignal<Switch>({ kind: "idle" })
  const hint = createUniqueId()
  let ref: HTMLDivElement | undefined

  const profile = () => server.profileData()
  const orgs = () => profile()?.profile.organizations ?? []
  const policy = () => profile()?.policyOrganization === true
  const personal = () => allowsPersonal(profile())
  /** The profile's selected policy scope (or the legacy Gateway organization). */
  const active = () => profile()?.currentOrgId ?? null
  const visible = () => (!!profile() && (orgs().length > 0 || active() !== null)) || current().kind !== "idle"

  const selected = createMemo(() => orgs().find((org) => org.id === active()))

  const label = createMemo(() => {
    const org = selected()
    if (org) return org.name
    if (needsOrganization(profile())) return language.t("profile.selectOrganization")
    return language.t(
      active() === null && (!policy() || personal()) ? "profile.personalAccount" : "profile.unavailableAccount",
    )
  })

  const failure = createMemo(() => {
    const state = current()
    if (state.kind !== "failed") return undefined
    return switchError(state.result, language.t, policy())
  })

  const busy = () => current().kind === "switching" || current().kind === "challenge"
  const scope = () => `${language.t("profile.policyOrganization")}: ${label()}`
  const title = createMemo(() => {
    if (policy()) return failure() ?? scope()
    if (busy()) return language.t("profile.switchingAccount")
    const failed = failure()
    if (failed) return failed
    const org = selected()
    if (org) return `${org.name} – ${org.role.toUpperCase()}`
    return language.t(active() === null ? "profile.personalAccount" : "profile.unavailableAccount")
  })

  // The result message owns termination: only the reply to the active request
  // may move the switcher, so a late reply from an abandoned attempt is ignored.
  function settle(result: OrganizationSwitchResultMessage) {
    const state = current()
    if ((state.kind !== "switching" && state.kind !== "challenge") || state.requestID !== result.requestID) return
    if (result.ok || result.cancelled) {
      setSwitch({ kind: "idle" })
      return
    }
    setSwitch({ kind: "failed", result, target: state.target, origin: active() })
  }

  const unsubscribe = vscode.onMessage((message) => {
    if (message.type === "organizationSwitchResult") {
      settle(message)
      return
    }
    if (message.type === "organizationSwitchChallenge") {
      const state = current()
      if (state.kind !== "switching" || state.requestID !== message.requestID) return
      setSwitch({
        kind: "challenge",
        requestID: state.requestID,
        target: state.target,
        challenge: message,
      })
      return
    }
    if (message.type !== "profileData") return
    // A null profile means the session ended (logout or disconnect), so no
    // attempt may outlive it: a pending one would hang and a failed one would
    // show a retry to a signed-out user. `settle` ignores a late result once
    // the state is idle, so an answer that arrives later changes nothing.
    if (message.data === null) {
      if (current().kind !== "idle") setSwitch({ kind: "idle" })
      return
    }
    // Clear a failure only if a later profile moves on from the selection shown at failure.
    const state = current()
    if (state.kind === "failed" && (message.data.currentOrgId ?? null) !== state.origin) setSwitch({ kind: "idle" })
  })
  onCleanup(unsubscribe)

  function submit(target: string | null) {
    const requestID = crypto.randomUUID()
    setSwitch({ kind: "switching", requestID, target })
    vscode.postMessage({ type: "setOrganization", organizationId: target, requestID })
  }

  function pick(target: string | null) {
    setOpen(false)
    if (target === active()) return
    submit(target)
  }

  function retry() {
    const state = current()
    if (state.kind !== "failed" || !canRetry()) return
    submit(state.target)
  }

  function canRetry() {
    const state = current()
    return (
      state.kind === "failed" &&
      (!policy() ||
        (state.target !== active() &&
          (state.target === null ? personal() : orgs().some((org) => org.id === state.target))))
    )
  }

  // Close on Escape or outside click
  createEffect(() => {
    if (!open()) return

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    const onMouse = (e: MouseEvent) => {
      if (ref && !ref.contains(e.target as Node)) setOpen(false)
    }

    window.addEventListener("keydown", onKey)
    window.addEventListener("mousedown", onMouse)
    onCleanup(() => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("mousedown", onMouse)
    })
  })

  const challenge = createMemo(() => {
    const state = current()
    return state.kind === "challenge" ? state : undefined
  })

  return (
    <Show when={visible()}>
      <div class={`account-switcher ${props.class ?? ""}`} ref={ref}>
        <div class="account-switcher-row">
          <button
            type="button"
            class={`account-switcher-trigger ${busy() ? "account-switcher-switching" : ""}`}
            onClick={() => setOpen((v) => !v)}
            disabled={busy()}
            aria-haspopup="listbox"
            aria-expanded={open()}
            aria-busy={busy()}
            aria-label={policy() ? scope() : undefined}
            title={title()}
          >
            <span class="account-switcher-label">{label()}</span>
            <Show when={!policy()}>
              <BalanceChip class="account-switcher-balance" />
            </Show>
            <span class="account-switcher-badges">
              <Show when={selected() && !busy()}>
                <span class="account-switcher-role">{selected()!.role.toUpperCase()}</span>
              </Show>
              <Show
                when={busy()}
                fallback={
                  <svg
                    class={`account-switcher-chevron ${open() ? "open" : ""}`}
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="rgb(156 163 175)"
                    aria-hidden="true"
                  >
                    <path d="M3 4.5L6 7.5L9 4.5" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                }
              >
                <Spinner style={{ width: "12px", height: "12px" }} />
              </Show>
            </span>
          </button>
          <Show when={policy()}>
            <BalanceChip class="account-switcher-balance" />
          </Show>
        </div>

        <Show when={challenge()}>
          {(state) => {
            const active = state().challenge
            const cancel = () => vscode.postMessage({ type: "cancelOrganizationSwitch", requestID: state().requestID })
            return active.kind === "device" ? (
              <OrgDeviceChallenge
                kind="device"
                url={active.url}
                completeUrl={active.completeUrl}
                code={active.code}
                expiresAt={active.expiresAt}
                onCancel={cancel}
              />
            ) : (
              <OrgDeviceChallenge kind="browser" url={active.url} onCancel={cancel} />
            )
          }}
        </Show>

        <Show when={failure()}>
          {(message) => (
            <div class="account-switcher-error" role="alert">
              <span class="account-switcher-error-text" classList={{ "account-switcher-policy-error": policy() }}>
                {message()}
              </span>
              <Show when={canRetry()}>
                <button type="button" class="account-switcher-retry" onClick={retry}>
                  {language.t("common.retry")}
                </button>
              </Show>
            </div>
          )}
        </Show>

        <Show when={open() && !busy()}>
          <div class="account-switcher-dropdown">
            <Show when={policy()}>
              <CardDescription id={hint} class="account-switcher-hint">
                {language.t("profile.policyOrganization.hint")}
              </CardDescription>
            </Show>
            <div
              role="listbox"
              aria-label={policy() ? language.t("profile.policyOrganization") : "Account"}
              aria-describedby={policy() ? hint : undefined}
            >
              <Show when={personal()}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active() === null}
                  class="account-switcher-item"
                  onClick={() => pick(null)}
                >
                  <span class="account-switcher-item-name">{language.t("profile.personalAccount")}</span>
                </button>
              </Show>
              <For each={orgs()}>
                {(org) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={active() === org.id}
                    class="account-switcher-item"
                    onClick={() => pick(org.id)}
                  >
                    <span class="account-switcher-item-name">{org.name}</span>
                    <span class="account-switcher-role">{org.role.toUpperCase()}</span>
                  </button>
                )}
              </For>
              <Show when={!policy() && active() !== null && !selected()}>
                <button
                  type="button"
                  role="option"
                  aria-selected={true}
                  class="account-switcher-item"
                  disabled
                  title={language.t("profile.unavailableAccount")}
                >
                  <span class="account-switcher-item-name">{language.t("profile.unavailableAccount")}</span>
                </button>
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  )
}
