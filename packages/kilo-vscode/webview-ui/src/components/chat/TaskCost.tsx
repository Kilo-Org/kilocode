import { Icon } from "@kilocode/kilo-ui/icon"
import { Popover } from "@kilocode/kilo-ui/popover"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { createEffect, createMemo, createSignal, For, Index, Show } from "solid-js"
import { useLanguage } from "../../context/language"
import type { createFlowCosts } from "../../v2/flow-costs"
import { collapseCostBreakdown } from "../../v2/session-usage"
import { useViewActive } from "../../v2/view-active"

export function TaskCost(props: {
  session: number
  breakdown: readonly { label: string; cost: number }[]
  source: ReturnType<typeof createFlowCosts>
  onOpenSession?: (id: string, title: string) => void
}) {
  const language = useLanguage()
  const visible = useViewActive()
  const [open, setOpen] = createSignal(false)
  createEffect(() => {
    if (!visible()) setOpen(false)
  })
  const money = createMemo(() => new Intl.NumberFormat(language.locale(), { style: "currency", currency: "USD" }))
  const date = createMemo(
    () => new Intl.DateTimeFormat(language.locale(), { dateStyle: "medium", timeStyle: "medium" }),
  )
  const fmt = (n: number) => money().format(n)
  const costs = createMemo(() =>
    collapseCostBreakdown(props.breakdown, (count) =>
      language.t("context.usage.olderSessions", { count: String(count) }),
    ),
  )
  const automation = createMemo(() => props.source.flows().reduce((sum, flow) => sum + flow.cost, 0))
  const total = () => fmt(props.session + automation())
  const tooltip = () => {
    if (costs().length <= 1) return <span>{language.t("context.usage.sessionCost")}</span>
    return (
      <div style={{ "text-align": "left", "white-space": "nowrap" }}>
        <For each={costs()}>{(e) => <div>{`${e.label}: ${fmt(e.cost)}`}</div>}</For>
      </div>
    )
  }
  return (
    <Show
      when={props.source.flows().length || props.source.failed()}
      fallback={
        <Show when={props.session !== 0}>
          <Tooltip value={tooltip()} placement="bottom">
            <span>{fmt(props.session)}</span>
          </Tooltip>
        </Show>
      }
    >
      <Popover
        open={open()}
        onOpenChange={setOpen}
        placement="bottom-end"
        class="task-cost-panel"
        triggerAs="button"
        triggerProps={{
          type: "button",
          class: "task-cost-trigger",
          "aria-label": props.source.failed()
            ? language.t("flow.cost.unavailable")
            : `${language.t("flow.cost.total")} ${total()}`,
        }}
        trigger={
          <>
            <Show when={!props.source.failed()} fallback={<Icon name="warning-filled" size="small" />}>
              <span>{language.t("flow.cost.total")}</span>
            </Show>
            {total()} <Icon name="chevron-down" size="small" />
          </>
        }
        title={
          props.source.failed() ? language.t("flow.cost.unavailable") : `${language.t("flow.cost.total")} · ${total()}`
        }
      >
        <Show when={props.source.failed()}>
          <button type="button" onClick={props.source.reload}>
            {language.t("common.retry")}
          </button>
        </Show>
        <For each={costs()}>
          {(item) => (
            <div class="task-cost-row">
              <span>{item.label}</span>
              <span>{fmt(item.cost)}</span>
            </div>
          )}
        </For>
        <Show when={props.source.flows().length}>
          <div class="task-cost-row task-cost-subtotal">
            <span>{language.t("flow.cost.flows")}</span>
            <span>{fmt(automation())}</span>
          </div>
          <div class="task-cost-note">{language.t("flow.cost.included")}</div>
          <Index each={props.source.flows()}>
            {(flow) => (
              <section>
                <div class="task-cost-row">
                  <span dir="auto">{flow().name}</span>
                  <span>{fmt(flow().cost)}</span>
                </div>
                <div class="task-cost-note">
                  {language.t("flow.cost.runs")}: {flow().runs.length < flow().count ? `${flow().runs.length}/` : ""}
                  {flow().count}
                  <Show when={flow().active}> · {language.t("task.backgroundAgents.status.running")}</Show>
                </div>
                <Index each={flow().runs}>
                  {(run) => (
                    <Show
                      when={props.onOpenSession}
                      fallback={
                        <div class="task-cost-row">
                          <span>{date().format(run().created)}</span>
                          <span>{fmt(run().cost)}</span>
                        </div>
                      }
                    >
                      {(openSession) => (
                        <button
                          class="task-cost-row"
                          type="button"
                          aria-label={`${flow().name} · ${date().format(run().created)} · ${fmt(run().cost)}`}
                          onClick={() => {
                            setOpen(false)
                            openSession()(run().sessionID, `${flow().name} · ${date().format(run().created)}`)
                          }}
                        >
                          <span>{date().format(run().created)}</span>
                          <span>{fmt(run().cost)}</span>
                        </button>
                      )}
                    </Show>
                  )}
                </Index>
              </section>
            )}
          </Index>
        </Show>
      </Popover>
    </Show>
  )
}
