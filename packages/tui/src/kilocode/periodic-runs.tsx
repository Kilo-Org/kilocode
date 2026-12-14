import type { Plugin } from "@opencode/plugin/tui"
import type { KiloFlowRpc } from "@opencode/schema/kilocode/flow"
import type { Renderable } from "@opentui/core"
import { Show } from "solid-js"
import { CostAmount } from "./periodic-costs"
import { capitalize } from "./periodic-wizard"

export function RunRow(props: {
  run: KiloFlowRpc.Run
  cost?: number
  selected: boolean
  theme: Plugin.Context["theme"]
  ref: (element: Renderable) => void
  onSelect: () => void
  onOpen: () => void
}) {
  const foreground = () => (props.selected ? props.theme.text.action.primary.focused : props.theme.text.base)
  const secondary = () => (props.selected ? props.theme.text.action.primary.focused : props.theme.text.muted)
  return (
    <box
      ref={props.ref}
      width="100%"
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={props.selected ? props.theme.background.action.primary.focused : undefined}
      onMouseOver={props.onSelect}
      onMouseUp={props.onOpen}
    >
      <box flexDirection="row" gap={1}>
        <text flexGrow={1} flexShrink={1} wrapMode="none" truncate minWidth={0} fg={foreground()}>
          <span style={{ fg: foreground() }}>{props.selected ? "› " : "  "}</span>
          <span style={{ fg: props.selected ? foreground() : runColor(props.run.status, props.theme) }}>
            {capitalize(props.run.status)}
          </span>
          <span style={{ fg: secondary() }}>{` · ${runTime(props.run)}`}</span>
          <Show when={place(props.run)}>{(value) => <span style={{ fg: secondary() }}>{` · ${value()}`}</span>}</Show>
        </text>
        <CostAmount value={props.cost} fg={secondary()} />
      </box>
      <Show when={props.run.error}>
        {(message) => (
          <text
            wrapMode="none"
            truncate
            minWidth={0}
            fg={props.selected ? foreground() : props.theme.text.feedback.error.base}
          >
            {`  ${summary(message())}`}
          </text>
        )}
      </Show>
    </box>
  )
}

export function date(value: number) {
  return new Date(value).toLocaleString()
}

export function summary(value: string) {
  return value.split("\n", 1)[0]
}

function runTime(run: KiloFlowRpc.Run) {
  const start = run.time.started ?? run.time.created
  const completed = run.time.completed
  if (completed === undefined || run.status === "skipped") return date(start)
  const sameDay = new Date(start).toDateString() === new Date(completed).toDateString()
  return `${date(start)} → ${sameDay ? new Date(completed).toLocaleTimeString() : date(completed)}`
}

function place(run: KiloFlowRpc.Run) {
  if (run.status === "skipped") return undefined
  const directory = run.directory ?? run.worktreeDirectory
  if (run.worktree === "new") return directory ? `worktree ${directory}` : "new worktree"
  return directory
}

function runColor(value: KiloFlowRpc.RunStatus, theme: Plugin.Context["theme"]) {
  if (value === "failed" || value === "interrupted") return theme.text.feedback.error.base
  if (value === "succeeded") return theme.text.feedback.success.base
  if (value === "skipped") return theme.text.muted
  return theme.text.feedback.info.base
}
