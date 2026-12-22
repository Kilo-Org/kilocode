import { type JSX, onCleanup, onMount, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useDialog } from "@tui/ui/dialog"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import { useToast } from "@tui/ui/toast"
import { Link } from "@tui/ui/link"
import * as Clipboard from "@tui/clipboard"
import type { KiloClient } from "@kilocode/sdk/v2"
import { orgSwitchChallenge, orgSwitchDenied } from "@tui/kilocode/policy"

type PendingChallenge =
  | { status: "pending"; attemptID: string; kind: "browser"; url: string }
  | {
      status: "pending"
      attemptID: string
      kind: "device"
      url: string
      completeUrl?: string
      code: string
      expiresAt: number
    }

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  denied: orgSwitchDenied,
  expired: "Organization authorization expired. Try again.",
  account_mismatch: "Approve the organization change using the same Kilo account.",
  browser_unavailable: "Could not open a browser to approve the organization change. Try again.",
  account_busy: "Another Kilo account operation is in progress. Try again in a moment.",
  rate_limited: "Too many organization changes. Try again shortly.",
  organization_access_blocked: "Access to the selected Kilo organization is blocked.",
  invalid_request: "The organization switch request is no longer valid. Try again.",
  not_available_in_this_mode: "Organization switching is not available in this session mode.",
  store_unavailable: "Could not update the local Kilo account store. Try again.",
  unavailable: "Kilo account service is temporarily unavailable. Try again shortly.",
}

const INACTIVE_MESSAGE = "Your Kilo sign-in is inactive. Sign in again to switch organizations."

function record(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null
}

/** Map a managed organization switch error into a readable message for TUI toasts. */
export function organizationSwitchError(error: unknown, fallback: string, status?: number): string {
  if (record(error)) {
    const code = typeof error.error === "string" ? error.error : undefined
    if (code === "rate_limited") {
      const seconds = typeof error.retryAfterSeconds === "number" ? error.retryAfterSeconds : undefined
      if (seconds !== undefined && seconds > 0) return `Too many organization changes. Try again in ${seconds} seconds.`
      return ERROR_MESSAGES.rate_limited
    }
    if (code && Object.hasOwn(ERROR_MESSAGES, code)) return ERROR_MESSAGES[code]
    const message =
      typeof error.message === "string" && error.message.trim().length > 0 ? error.message.trim() : undefined
    if (message) return message
  }
  if (status === 401) return INACTIVE_MESSAGE
  return fallback
}

export function isAmbiguousSwitchFailure(
  error: unknown,
  status: number | undefined,
  aborted: boolean,
): {
  ambiguous: boolean
  pendingRevocation: boolean
} {
  const pendingRevocation = record(error) && error.error === "revocation_pending"
  const ambiguous =
    aborted ||
    (error instanceof DOMException && error.name === "AbortError") ||
    pendingRevocation ||
    status === undefined ||
    status >= 500
  return { ambiguous, pendingRevocation }
}

function cancelAttempt(client: KiloClient, attemptID: string) {
  void client.kilo.organization
    .cancel({ attemptID, scope: "policy" }, { signal: AbortSignal.timeout(5_000) })
    .catch(() => undefined)
}

interface ChallengeProps {
  challenge: PendingChallenge
  title: string
  client: KiloClient
  fallback: string
  onRefresh?: () => void
  onCommitted: (owns: () => boolean) => Promise<void>
}

export function DialogKiloOrganizationChallenge(props: ChallengeProps) {
  const { theme } = useTheme()
  const dialog = useDialog()
  const sync = useSync()
  const toast = useToast()
  const ctrl = new AbortController()
  let settled = false
  let mine: (typeof dialog.stack)[number] | undefined
  const owns = () => dialog.stack.at(-1) === mine
  const target = () =>
    props.challenge.kind === "device" ? (props.challenge.completeUrl ?? props.challenge.url) : props.challenge.url

  onCleanup(() => {
    if (settled) return
    ctrl.abort()
    cancelAttempt(props.client, props.challenge.attemptID)
  })

  useKeyboard((evt: { name?: string; ctrl?: boolean; meta?: boolean }) => {
    if (evt.name !== "c" || evt.ctrl || evt.meta) return
    const text = props.challenge.kind === "device" ? props.challenge.code : props.challenge.url
    Clipboard.write(text)
      .then(() => toast.show({ message: "Copied to clipboard", variant: "info" }))
      .catch(toast.error)
  })

  onMount(async () => {
    mine = dialog.stack.at(-1)
    let committed = false
    try {
      const result = await props.client.kilo.organization.complete(
        { attemptID: props.challenge.attemptID, scope: "policy" },
        { signal: ctrl.signal },
      )
      settled = true
      if (result.data !== true) {
        const err: unknown = result.error
        if (record(err) && err.error === "cancelled") {
          if (owns()) dialog.clear()
          return
        }
        const check = isAmbiguousSwitchFailure(err, result.response?.status, ctrl.signal.aborted)
        if (check.ambiguous) {
          void sync.bootstrap({ fatal: false }).catch(() => undefined)
          props.onRefresh?.()
          if (!ctrl.signal.aborted) {
            toast.show({
              variant: "warning",
              message: check.pendingRevocation
                ? "Organization change left previous grant revocation pending. Account state is refreshing."
                : "Could not confirm whether the organization switch completed. Account state is refreshing.",
            })
            if (owns()) dialog.clear()
          }
          return
        }
        if (!ctrl.signal.aborted) {
          toast.show({
            message: organizationSwitchError(err, props.fallback, result.response?.status),
            variant: "error",
          })
          if (owns()) dialog.clear()
        }
        return
      }
      committed = true
    } catch (error) {
      settled = true
      if (ctrl.signal.aborted) {
        void sync.bootstrap({ fatal: false }).catch(() => undefined)
        props.onRefresh?.()
        return
      }
      if (error instanceof DOMException && error.name === "AbortError") return
      toast.show({ message: props.fallback, variant: "error" })
      if (owns()) dialog.clear()
      return
    }
    if (!committed) return
    try {
      await props.onCommitted(owns)
    } catch (error) {
      console.warn("Organization switch committed, but post-commit refresh failed:", error)
      void sync.bootstrap({ fatal: false }).catch(() => undefined)
      props.onRefresh?.()
      toast.show({
        variant: "warning",
        message: "Organization changed, but refreshing the workspace failed.",
      })
      if (owns()) dialog.clear()
    }
  })

  return (
    <KiloChallengeBox title={props.title} theme={theme}>
      <box gap={1}>
        <Link href={target()} fg={theme.primary} />
        <Show
          when={props.challenge.kind === "device" ? props.challenge : undefined}
          fallback={<text fg={theme.textMuted}>{orgSwitchChallenge}</text>}
        >
          {(device) => (
            <text fg={theme.text}>
              Enter code: <span style={{ fg: theme.primary }}>{device().code}</span>
            </text>
          )}
        </Show>
      </box>
      <text fg={theme.textMuted}>Waiting for authorization...</text>
    </KiloChallengeBox>
  )
}

export function KiloChallengeBox(props: {
  title: string
  theme: Pick<ReturnType<typeof useTheme>["theme"], "text" | "textMuted">
  children: JSX.Element
}) {
  return (
    <box paddingLeft={2} paddingRight={2} gap={1} paddingBottom={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={props.theme.text}>
          {props.title}
        </text>
        <text fg={props.theme.textMuted}>esc</text>
      </box>
      {props.children}
      <text fg={props.theme.text}>
        c <span style={{ fg: props.theme.textMuted }}>copy</span>
      </text>
    </box>
  )
}

export async function startKiloOrganizationSwitch(input: {
  client: KiloClient
  organizationId: string | null
  signal: AbortSignal
}): Promise<
  | { status: "completed" }
  | { status: "pending"; challenge: PendingChallenge }
  | { status: "failed"; error: unknown; httpStatus: number | undefined }
> {
  const started = await input.client.kilo.organization.start(
    { organizationId: input.organizationId, scope: "policy", flow: "auto" },
    { signal: input.signal },
  )
  if (started.data) {
    if (started.data.status === "completed") return { status: "completed" }
    if (input.signal.aborted) {
      cancelAttempt(input.client, started.data.attemptID)
      return { status: "failed", error: new DOMException("Aborted", "AbortError"), httpStatus: undefined }
    }
    return { status: "pending", challenge: started.data }
  }
  if (input.signal.aborted) {
    const status = started.response?.status
    if (status === undefined || status >= 500) {
      void input.client.kilo.organization
        .cancel({ scope: "policy" }, { signal: AbortSignal.timeout(5_000) })
        .catch(() => undefined)
    }
    return { status: "failed", error: started.error, httpStatus: status }
  }
  if (started.response?.status === 404) {
    const legacy = await input.client.kilo.organization.set(
      { organizationId: input.organizationId, scope: "policy" },
      { signal: input.signal },
    )
    if (legacy.data === true) return { status: "completed" }
    return { status: "failed", error: legacy.error, httpStatus: legacy.response?.status }
  }
  return { status: "failed", error: started.error, httpStatus: started.response?.status }
}
