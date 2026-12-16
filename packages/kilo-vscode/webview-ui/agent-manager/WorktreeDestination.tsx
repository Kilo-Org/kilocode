import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { DropdownMenu } from "@kilocode/kilo-ui/dropdown-menu"
import { Icon } from "@kilocode/kilo-ui/icon"
import type { WorktreeLaunch } from "../../src/shared/worktree-launch"
import { useLanguage } from "../src/context/language"
import { defaultParent, type WorkerParent, type WorkerTarget } from "./worker-parents"

export type DestinationProps = {
  launch?: WorktreeLaunch
  onLaunchChange?: (launch: WorktreeLaunch) => void
  worker?: WorkerTarget
  onWorkerClose: () => void
  activeSession?: string
  parents: (project: string) => WorkerParent[]
}

const labels = {
  agent: "agentManager.dialog.agentSession",
  terminal: "agentManager.tab.terminal",
  worker: "agentManager.worker.mode",
} as const

function ParentLabel(props: { item: WorkerParent }) {
  const folder = () => !props.item.branch ||
    (props.item.worktree !== props.item.title && props.item.worktree !== props.item.branch)
  return (
    <span class="am-parent-label">
      <strong>{props.item.title}</strong>
      <span class="am-parent-location">
        <Show when={folder()}>
          <Icon name="folder" size="small" />
          <span>{props.item.worktree}</span>
        </Show>
        <Show when={props.item.branch}>
          <Icon name="branch" size="small" />
          <span>{props.item.branch}</span>
        </Show>
      </span>
    </span>
  )
}

export function createWorktreeDestination(props: DestinationProps, project: () => string | undefined) {
  const { t } = useLanguage()
  // Worker is a one-off destination, never the saved default for the next worktree.
  const [worker, setWorker] = createSignal(!!props.worker)
  // The context menu item that opened the dialog is gone by the time the dialog returns focus.
  onCleanup(() => {
    if (worker()) queueMicrotask(props.onWorkerClose)
  })
  const launch = () => worker() ? "worker" : props.launch ?? "agent"
  const parents = createMemo(() => {
    const id = project()
    return id ? props.parents(id) : []
  })
  const [parent, setParent] = createSignal<string>()
  // Only a project change can reset the choice. Never silently retarget a worker if a session closes.
  createEffect(on(project, () => setParent(defaultParent(parents(), props.activeSession, props.worker))))
  const destination = () => parents().find((item) => item.id === parent())
  const fixed = () => !!props.worker?.parent || (!!props.worker?.worktreeId && parents().length === 1 && !!destination())
  const hint = () => {
    const item = destination()
    if (!item) return
    return [...new Set([item.title, item.worktree, item.branch].filter(Boolean))].join(" · ")
  }
  const Selected = () => (
    <>
      <Show when={destination()}>
        <span class="am-parent-prefix">{t("agentManager.worker.joins")}</span>
      </Show>
      <span class="am-parent-value">
        {destination()?.title ?? t(parent() ? "agentManager.worker.unavailable" : "agentManager.worker.choose")}
      </span>
    </>
  )
  const launches = () => worker() || parents().length
    ? (["agent", "terminal", "worker"] as const)
    : (["agent", "terminal"] as const)
  const Controls = (input: { disabled: boolean; onChange: () => void }) => (
    <div class="am-nv-destination">
      <div class="am-nv-launch" role="group" aria-label={t("agentManager.dialog.startIn")}>
        <span class="am-nv-config-label">{t("agentManager.dialog.startIn")}</span>
        <div class="am-nv-pills">
          <For each={launches()}>
            {(value) => (
              <button
                type="button"
                class="am-nv-pill"
                classList={{ "am-nv-pill-active": launch() === value }}
                aria-pressed={launch() === value}
                disabled={input.disabled}
                onClick={() => {
                  setWorker(value === "worker")
                  if (value !== "worker") props.onLaunchChange?.(value)
                  input.onChange()
                }}
              >
                {t(labels[value])}
              </button>
            )}
          </For>
        </div>
      </div>
      <Show when={worker()}>
        <div class="am-nv-parent">
          <Show when={!fixed()} fallback={<div class="am-parent-control" title={hint()}><Selected /></div>}>
            <DropdownMenu placement="bottom-end" gutter={4}>
              <DropdownMenu.Trigger class="am-parent-control" title={hint()}>
                <Selected />
                <Icon name="chevron-down" size="small" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="am-parent-menu" data-owns-escape>
                  <DropdownMenu.RadioGroup value={parent() ?? ""} onChange={setParent}>
                    <For each={parents()}>
                      {(item) => (
                        <DropdownMenu.RadioItem value={item.id} textValue={item.title} closeOnSelect>
                          <ParentLabel item={item} />
                          <DropdownMenu.ItemIndicator><Icon name="check-small" size="small" /></DropdownMenu.ItemIndicator>
                        </DropdownMenu.RadioItem>
                      )}
                    </For>
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
          </Show>
        </div>
      </Show>
    </div>
  )
  return {
    Controls, launch, worker,
    parent: () => worker() ? destination()?.id : undefined,
    valid: (prompt: string) => !worker() || (!!destination() && !!prompt.trim()),
  }
}
