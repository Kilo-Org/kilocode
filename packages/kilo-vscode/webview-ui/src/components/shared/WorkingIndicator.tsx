/**
 * WorkingIndicator component
 * Shows a spinner, status text, and elapsed time counter while the agent is active.
 * main's WorkingIndicator (v1.0.25 working indicator UX). The session state comes in as props from v2 data
 * (v2/working.ts) instead of main's session context.
 *
 * `SessionDock` decides when this renders (see `showsWorking`). Keeping the
 * decision in one place is what stops the dock from resizing when a turn starts
 * or ends.
 */

import { type Component, Show, createSignal, createEffect, createMemo, onCleanup } from "solid-js"
import type { DataSessionStatus } from "@opencode/client/solid"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { Button } from "@kilocode/kilo-ui/button"
import { useLanguage } from "../../context/language"
import { StatusText } from "./StatusText"
import { active as activeTiming, tracksElapsed, type Timing } from "./working-indicator-utils"

interface WorkingIndicatorProps {
  status: DataSessionStatus
  submitting: boolean
  timing: Timing | undefined
  /** main's statusText: the label of the current step, undefined before the first one. */
  text: string | undefined
  /** A scheduled retry of the running step: its error message and the time of the next attempt. */
  retry: { message: string; next: number } | undefined
  onCancel: () => void
  onScrollToBottom?: () => void
}

export const WorkingIndicator: Component<WorkingIndicatorProps> = (props) => {
  const language = useLanguage()

  const [elapsed, setElapsed] = createSignal(0)
  const [retryCountdown, setRetryCountdown] = createSignal(0)

  createEffect(() => {
    const timing = props.timing
    const status = props.status

    if (!tracksElapsed(status, props.submitting, timing)) {
      setElapsed(0)
      return
    }

    setElapsed(Math.floor(activeTiming(timing, Date.now()) / 1000))

    // A paused turn (parked on a permission/question) has no running stretch to
    // tick — the counter holds its value until the family is cleared.
    if (timing.since === undefined) return

    const id = setInterval(() => {
      setElapsed(Math.floor(activeTiming(timing, Date.now()) / 1000))
    }, 1000)

    onCleanup(() => clearInterval(id))
  })

  createEffect(() => {
    const info = props.retry
    if (!info) {
      setRetryCountdown(0)
      return
    }

    const target = info.next
    setRetryCountdown(Math.max(0, Math.ceil((target - Date.now()) / 1000)))

    const id = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((target - Date.now()) / 1000))
      setRetryCountdown(remaining)
      if (remaining <= 0) clearInterval(id)
    }, 1000)

    onCleanup(() => clearInterval(id))
  })

  // Memoized so an unchanged label never reaches `StatusText`: the status is
  // recomputed on every streamed part, and each pass through would otherwise
  // replay the swap animation.
  const statusText = createMemo(() => {
    const info = props.retry
    if (info) return info.message || language.t("session.status.retry")
    return props.text ?? language.t("ui.sessionTurn.status.thinking")
  })

  const formatElapsed = () => {
    const s = elapsed()
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    const rem = s % 60
    return `${m}m ${rem}s`
  }

  const isRetrying = () => !!props.retry

  // The counter's slot is reserved for exactly as long as the turn is timed, so a
  // state that never counts (a retry with no start time) keeps the row compact.
  const timing = () => tracksElapsed(props.status, props.submitting, props.timing)

  return (
    <div class="working-indicator">
      <Button variant="ghost" size="small" class="working-indicator-scroll" onClick={() => props.onScrollToBottom?.()}>
        <Spinner />
        <Show when={isRetrying()} fallback={<StatusText text={statusText()} />}>
          <span class="working-retry">
            <span class="working-retry-message" title={statusText()}>
              {statusText()}
            </span>
            <Show when={retryCountdown() > 0}>
              <span class="working-count">{language.t("session.retry.countdown", { seconds: retryCountdown() })}</span>
            </Show>
          </span>
        </Show>
        {/* Laid out for the whole turn and only faded until the first tick: mounting
            the counter a second in shifted the whole cluster sideways. */}
        <Show when={timing() && !isRetrying()}>
          <span class="working-elapsed" data-empty={elapsed() > 0 ? undefined : ""}>
            {formatElapsed()}
          </span>
        </Show>
        <span class="sr-only">{language.t("session.messages.scrollToBottom")}</span>
      </Button>
      <Show when={isRetrying()}>
        <Button
          variant="secondary"
          size="small"
          onClick={() => props.onCancel()}
          class="working-cancel"
          style={{ "font-weight": "600", color: "var(--vscode-errorForeground, #f85149)" }}
        >
          {language.t("ui.sessionTurn.cancel") || "Cancel"}
        </Button>
      </Show>
    </div>
  )
}
