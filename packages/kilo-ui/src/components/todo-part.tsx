import { createUniqueId, Show, type JSX } from "solid-js"
import type { UiI18n } from "../context/i18n"

type TodoItem = { content?: unknown; status?: unknown; changed?: unknown; done?: unknown; started?: unknown }

export type TodoView = {
  mode?: "full" | "compact"
  todos?: TodoItem[]
  hiddenBefore?: number
  hiddenAfter?: number
}

export function isTodoView(value: unknown): value is TodoView {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  return Array.isArray((value as TodoView).todos)
}

export function hiddenTodos(i18n: UiI18n, direction: "earlier" | "later", count: number) {
  return i18n.plural(direction === "earlier" ? "ui.tool.todos.hiddenEarlier" : "ui.tool.todos.hiddenLater", count)
}

export function TodoCheckbox(props: { checked: boolean; done?: boolean; started?: boolean; children: JSX.Element }) {
  const id = createUniqueId()
  const state = () => (props.checked ? "" : undefined)
  return (
    <div
      role="group"
      data-component="checkbox"
      data-readonly=""
      data-checked={state()}
      data-done={props.done ? "" : undefined}
      data-started={props.started ? "" : undefined}
    >
      <input
        type="checkbox"
        id={`${id}-input`}
        data-slot="checkbox-checkbox-input"
        data-readonly=""
        data-checked={state()}
        checked={props.checked}
        readOnly
        aria-readonly="true"
        aria-labelledby={`${id}-label`}
        onChange={(event) => {
          event.currentTarget.checked = props.checked
        }}
      />
      <div data-slot="checkbox-checkbox-control" data-readonly="" data-checked={state()}>
        <Show when={props.checked}>
          <div data-slot="checkbox-checkbox-indicator" data-readonly="" data-checked="">
            <svg viewBox="0 0 12 12" fill="none" width="10" height="10" xmlns="http://www.w3.org/2000/svg">
              <path
                d="M3 7.17905L5.02703 8.85135L9 3.5"
                pathLength="1"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="square"
              />
            </svg>
          </div>
        </Show>
      </div>
      <div data-slot="checkbox-checkbox-content">
        <label
          id={`${id}-label`}
          for={`${id}-input`}
          data-slot="checkbox-checkbox-label"
          data-readonly=""
          data-checked={state()}
        >
          {props.children}
        </label>
      </div>
    </div>
  )
}
