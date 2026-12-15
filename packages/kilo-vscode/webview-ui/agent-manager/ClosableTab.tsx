import type { IconProps } from "@kilocode/kilo-ui/icon"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { TooltipKeybind } from "@kilocode/kilo-ui/tooltip"
import { Show, type Component, type JSX } from "solid-js"
import { SessionTabMenu } from "../src/components/chat/SessionTabMenu"
import { SortableTabContainer } from "../src/components/chat/TabDnd"
import { useLanguage } from "../src/context/language"
import type { Activity } from "./v2/activity"
import { parseBindingTokens } from "../src/utils/keybind-tokens"

type TabIcon = IconProps["name"] | "spinner"
type Value<T> = T | (() => T)

function value<T>(input: Value<T>): T {
  return typeof input === "function" ? (input as () => T)() : input
}

export interface ClosableTabProps {
  id?: string
  label: Value<string>
  tooltip: Value<string>
  icon: Value<TabIcon>
  /** Renders instead of `icon`, for tabs that need a per-filetype glyph. */
  iconNode?: Value<JSX.Element>
  iconStatus?: Value<"success" | "failure" | undefined>
  state?: Activity
  stateLabel?: string
  class?: string
  focused?: boolean
  active: boolean
  closeable?: boolean
  showKeybind?: boolean
  keybind?: string
  closeKeybind?: string
  role?: "tab"
  selected?: boolean
  tabIndex?: number
  onKeyDown?: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent>
  onSelect: () => void
  onDoubleClick?: () => void
  onMiddleClick?: (event: MouseEvent) => void
  onClose: () => void
  trailing?: JSX.Element
}

export const ClosableTabChrome: Component<ClosableTabProps> = (props) => {
  const { t } = useLanguage()
  const label = () => value(props.label)
  const tooltip = () => value(props.tooltip)
  const icon = () => value(props.icon)
  const status = () => (props.iconStatus ? value(props.iconStatus) : undefined)
  const keybind = () => (props.showKeybind === false ? "" : (props.keybind ?? ""))
  const closeKeybind = () => (props.showKeybind === false ? "" : (props.closeKeybind ?? ""))
  return (
    <div
      class={`am-tab am-tab-closable ${props.active ? "am-tab-active" : ""} ${props.focused ? "am-tab-focused" : ""} ${props.class ?? ""}`}
      data-activity={props.state}
    >
      <div
        class="am-tab-target"
        role={props.role}
        aria-selected={props.selected}
        aria-label={tooltip()}
        tabIndex={props.tabIndex}
        onClick={props.onSelect}
        onDblClick={() => props.onDoubleClick?.()}
        onMouseDown={props.onMiddleClick}
        onKeyDown={props.onKeyDown}
      >
        <TooltipKeybind
          title={tooltip()}
          keybind={keybind()}
          placement="bottom"
          gutter={8}
          class="am-tab-tooltip"
          openDelay={0}
        >
          <span class="am-tab-title">
            <span
              class="am-tab-icon"
              data-run-status={status()}
              data-activity={props.state}
              aria-label={props.stateLabel}
            >
              <Show
                when={props.iconNode}
                fallback={
                  <Show when={icon() === "spinner"} fallback={<Icon name={icon() as IconProps["name"]} size="small" />}>
                    <Spinner class="am-tab-spinner" />
                  </Show>
                }
              >
                {value(props.iconNode!)}
              </Show>
            </span>
            <span class="am-tab-label">{label()}</span>
          </span>
        </TooltipKeybind>
      </div>
      {props.trailing}
      <Show when={props.closeable !== false}>
        <TooltipKeybind
          title={t("agentManager.tab.close")}
          keybind={closeKeybind()}
          placement="top"
          gutter={8}
          class="am-tab-close-wrap"
          openDelay={0}
        >
          <IconButton
            icon="close-small"
            size="small"
            variant="ghost"
            aria-label={t("agentManager.tab.closeTab")}
            tabIndex={props.active ? 0 : -1}
            class="am-tab-close"
            data-tab-close="true"
            onClick={(event) => {
              event.stopPropagation()
              props.onClose()
            }}
          />
        </TooltipKeybind>
      </Show>
    </div>
  )
}

export const SortableClosableTab: Component<
  ClosableTabProps & {
    id: string
    onCloseOthers: () => void
    onCloseToRight?: () => void
    menuLeading?: JSX.Element
  }
> = (props) => (
  <SortableTabContainer id={props.id}>
    <SessionTabMenu
      onClose={props.onClose}
      onCloseOthers={props.onCloseOthers}
      onCloseToRight={props.onCloseToRight}
      closeable={props.closeable}
      leading={props.menuLeading}
      closeShortcut={
        props.closeKeybind ? (
          <span class="am-menu-shortcut">
            {parseBindingTokens(props.closeKeybind).map((token) => (
              <kbd class="am-menu-key">{token}</kbd>
            ))}
          </span>
        ) : undefined
      }
    >
      <ClosableTabChrome
        label={props.label}
        tooltip={props.tooltip}
        icon={props.icon}
        iconNode={props.iconNode}
        iconStatus={props.iconStatus}
        state={props.state}
        stateLabel={props.stateLabel}
        class={props.class}
        focused={props.focused}
        active={props.active}
        closeable={props.closeable}
        showKeybind={props.showKeybind}
        keybind={props.keybind}
        closeKeybind={props.closeKeybind}
        role={props.role}
        selected={props.selected}
        tabIndex={props.tabIndex}
        onKeyDown={props.onKeyDown}
        onSelect={props.onSelect}
        onDoubleClick={props.onDoubleClick}
        onMiddleClick={props.onMiddleClick}
        onClose={props.onClose}
        trailing={props.trailing}
      />
    </SessionTabMenu>
  </SortableTabContainer>
)
