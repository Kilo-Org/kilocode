/**
 * JSX helpers for the agent-manager tab bar and terminal layer.
 *
 * Extracted from AgentManagerApp.tsx to keep that file under the
 * `max-lines` lint cap. These are not standalone components — they are
 * render helpers the main component composes with its `<For>` tab loop
 * and content area.
 */

import { Show, createMemo } from "solid-js"
import type { Accessor, JSX } from "solid-js"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { DropdownMenu } from "@kilocode/kilo-ui/dropdown-menu"
import { Icon } from "@kilocode/kilo-ui/icon"
import { TooltipKeybind } from "@kilocode/kilo-ui/tooltip"
import { SortableTab, SortableReviewTab } from "./sortable-tab"
import type { TerminalStateControls } from "./terminal"
import { isTerminalTabId, renderTerminalTab } from "./terminal"
import { terminalTabDeps } from "./terminal-tab-deps"
import { closeOthers } from "./close-others"
import { closableRightOf, closeToRight } from "./close-to-right"
import type { SessionInfo } from "../src/types/messages/agent-manager"
import type { Activity } from "./v2/activity"
import { parseBindingTokens } from "../src/utils/keybind-tokens"
import { useLanguage } from "../src/context/language"

interface FocusTabDeps {
  id: string
  terms: TerminalStateControls
  isTerminal: (id: string) => boolean
  isPending: (id: string) => boolean
  reviewId: string
  reviewOpen: Accessor<boolean>
  setReviewOpen: (open: boolean) => void
  setReviewActive: (active: boolean) => void
  tabLookup: Accessor<Map<string, SessionInfo>>
  setActivePendingId: (id: string | undefined) => void
  clearSession: () => void
  selectSession: (id: string) => void
  activateTerminal: (id: string) => void
}

export function focusCurrentTab(deps: FocusTabDeps) {
  if (deps.isTerminal(deps.id)) {
    deps.activateTerminal(deps.id)
    return
  }
  deps.terms.setActiveId(undefined)
  if (deps.id === deps.reviewId) {
    if (!deps.reviewOpen()) deps.setReviewOpen(true)
    deps.setReviewActive(true)
    return
  }
  const target = deps.tabLookup().get(deps.id)
  if (!target) return
  deps.setReviewActive(false)
  if (deps.isPending(target.id)) {
    deps.setActivePendingId(target.id)
    deps.clearSession()
    return
  }
  deps.setActivePendingId(undefined)
  deps.selectSession(target.id)
}

export interface TabRenderDeps {
  terms: TerminalStateControls
  REVIEW_TAB_ID: string
  tabIds: () => string[]
  kb: () => Record<string, string>
  reviewActive: () => boolean
  currentSessionID: () => string | undefined
  activePendingId: () => string | undefined
  /** Id of the currently visible tab. Single source of truth — kept in
   *  the parent component as `visibleTabId` (sessions, review, and
   *  terminal kinds collapsed into one id string). Consumed here as a
   *  getter so Solid tracks its reactivity inside rendered JSX. */
  visibleTabId: () => string | undefined
  isPending: (id: string) => boolean
  activityFor: (id: string) => Activity
  stateLabel: (state: Activity) => string
  tabLookup: () => Map<string, SessionInfo>
  adjacentHint: (id: string, activeId: string, ids: string[], prev: string, next: string) => string
  // Handlers
  activateTerminal: (id: string) => void
  deactivateTerminal: () => void
  closeTerminal: (id: string) => void
  terminalMiddleClick: (id: string, e: MouseEvent) => void
  closeReview: () => void
  reviewMiddleClick: (e: MouseEvent) => void
  selectReviewTab: () => void
  selectSessionTab: (id: string, pending: boolean) => void
  sessionMiddleClick: (id: string, e: MouseEvent) => void
  sessionClose: (id: string) => void
  sessionFork: (id: string) => void
  worker: () => string | undefined
  sessionWorker: (id: string) => (() => void) | undefined
  isPinned: (id: string) => boolean
  togglePinned: (id: string) => void
  onTabKey: (id: string, event: KeyboardEvent) => void
  reviewLabel: string
  reviewTooltip: string
}

/** Render a single tab by id — routes to terminal / review / session render paths. */
export function renderTab(id: string, deps: TabRenderDeps): JSX.Element {
  if (isTerminalTabId(id)) return renderTerminalTab(terminalTabDeps(id, deps))
  if (id === deps.REVIEW_TAB_ID) return renderReviewTab(deps)
  const s = deps.tabLookup().get(id)
  if (!s) return null
  return renderSessionTab(s, deps)
}

function renderReviewTab(deps: TabRenderDeps): JSX.Element {
  const keybind = deps.reviewActive()
    ? ""
    : deps.adjacentHint(
        deps.REVIEW_TAB_ID,
        deps.visibleTabId() ?? "",
        deps.tabIds(),
        deps.kb().previousTab ?? "",
        deps.kb().nextTab ?? "",
      )
  return (
    <SortableReviewTab
      id={deps.REVIEW_TAB_ID}
      label={deps.reviewLabel}
      tooltip={deps.reviewTooltip}
      keybind={keybind}
      closeKeybind={deps.kb().closeTab ?? ""}
      active={deps.reviewActive() && !deps.terms.activeId()}
      role="tab"
      selected={deps.visibleTabId() === deps.REVIEW_TAB_ID}
      tabIndex={deps.visibleTabId() === deps.REVIEW_TAB_ID ? 0 : -1}
      onKeyDown={(event) => deps.onTabKey(deps.REVIEW_TAB_ID, event)}
      onSelect={() => {
        deps.deactivateTerminal()
        deps.selectReviewTab()
      }}
      onMiddleClick={deps.reviewMiddleClick}
      onClose={(e: MouseEvent) => {
        e.stopPropagation()
        deps.closeReview()
      }}
    />
  )
}

function renderSessionTab(s: SessionInfo, deps: TabRenderDeps): JSX.Element {
  const pending = deps.isPending(s.id)
  const state = createMemo(() => deps.activityFor(s.id))
  const active = () =>
    !deps.terms.activeId() &&
    (pending ? s.id === deps.activePendingId() && !deps.currentSessionID() : s.id === deps.currentSessionID())
  const keybind = () => {
    if (active()) return ""
    return deps.adjacentHint(
      s.id,
      deps.visibleTabId() ?? "",
      deps.tabIds(),
      deps.kb().previousTab ?? "",
      deps.kb().nextTab ?? "",
    )
  }
  return (
    <SortableTab
      tab={() => deps.tabLookup().get(s.id) ?? s}
      active={active() && !deps.reviewActive()}
      state={state()}
      stateLabel={deps.stateLabel(state())}
      role="tab"
      selected={deps.visibleTabId() === s.id}
      tabIndex={deps.visibleTabId() === s.id ? 0 : -1}
      onKeyDown={(event) => deps.onTabKey(s.id, event)}
      keybind={keybind()}
      closeKeybind={deps.kb().closeTab ?? ""}
      onSelect={() => {
        deps.deactivateTerminal()
        deps.selectSessionTab(s.id, pending)
      }}
      onMiddleClick={(e: MouseEvent) => deps.sessionMiddleClick(s.id, e)}
      onClose={() => deps.sessionClose(s.id)}
      onCloseOthers={() => closeOthers(s.id, deps)}
      onCloseToRight={
        closableRightOf(s.id, deps.tabIds(), deps.REVIEW_TAB_ID, deps.isPinned).length
          ? () => closeToRight(s.id, deps)
          : undefined
      }
      onFork={pending ? undefined : () => deps.sessionFork(s.id)}
      worker={s.id === deps.worker()}
      onWorker={pending ? undefined : deps.sessionWorker(s.id)}
      pinned={deps.isPinned(s.id)}
      onTogglePin={pending || s.id === deps.worker() ? undefined : () => deps.togglePinned(s.id)}
    />
  )
}

// Terminal-specific renderers (layer + add button) live in `./terminal/render.tsx`
// and are re-exported for convenience so AgentManagerApp.tsx has a single
// import point for tab rendering.
export { renderTerminalLayer } from "./terminal"

export interface NewTabButtonDeps {
  contextSelected: () => boolean
  kb: () => Record<string, string>
  shared: () => string | undefined
  onNewSession: (independent?: boolean) => void
  onNewTerminal: () => void
}

function keybind(deps: NewTabButtonDeps, name: string): string {
  return deps.kb()[name] ?? ""
}

/**
 * Render the tab bar's "new" affordance: a split button with the plus
 * icon (primary action: new agent session) and a chevron that opens a
 * dropdown menu for picking between "New Session" and "New Terminal".
 * Mirrors the worktree split-button at the top of the sidebar. Falls
 * back to nothing when no sidebar context is selected (tab bar isn't
 * visible anyway).
 */
export function renderNewTabButton(deps: NewTabButtonDeps): JSX.Element {
  const { t } = useLanguage()
  const label = (name: string) => deps.shared() ? `${name} · ${t("agentManager.documents.scratchpad")}` : name
  // Selecting an item opens a session or terminal that claims focus itself;
  // stop Kobalte's close-autofocus from pulling focus back to the trigger arrow.
  let selectedItem = false
  const run = (action: () => void) => () => {
    selectedItem = true
    action()
  }
  return (
    <Show when={deps.contextSelected()}>
      <div class="am-split-button am-tab-add-split">
        <TooltipKeybind
          title={label(t("agentManager.session.new"))}
          keybind={keybind(deps, "newTab")}
          placement="top"
          gutter={8}
          openDelay={0}
        >
          <IconButton
            icon="plus"
            size="small"
            variant="ghost"
            label={label(t("agentManager.session.new"))}
            onClick={() => deps.onNewSession()}
          />
        </TooltipKeybind>
        <DropdownMenu gutter={4} placement="bottom-end" modal={false}>
          <DropdownMenu.Trigger
            as={IconButton}
            icon="chevron-down"
            size="small"
            variant="ghost"
            class="am-split-arrow"
            aria-label={t("agentManager.tab.newOptions")}
          />
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              class="am-split-menu"
              onCloseAutoFocus={(event: Event) => {
                if (!selectedItem) return
                selectedItem = false
                event.preventDefault()
                // Kobalte unmounts the menu after its close transition, which can
                // drop focus onto <body> after a newly created main terminal mounted.
                queueMicrotask(() => {
                  if (document.activeElement !== document.body) return
                  document
                    .querySelector<HTMLTextAreaElement>(
                      ".am-terminal-layer-active .am-terminal-slot-visible .am-terminal-host textarea",
                    )
                    ?.focus()
                })
              }}
            >
              <DropdownMenu.Item onSelect={run(deps.onNewSession)}>
                <Icon name="plus" size="small" />
                <DropdownMenu.ItemLabel>{label(t("agentManager.session.newSession"))}</DropdownMenu.ItemLabel>
                <span class="am-menu-shortcut">
                  {parseBindingTokens(keybind(deps, "newTab")).map((token) => (
                    <kbd class="am-menu-key">{token}</kbd>
                  ))}
                </span>
              </DropdownMenu.Item>
              <Show when={deps.shared()}>
                <DropdownMenu.Item onSelect={run(() => deps.onNewSession(true))}>
                  <Icon name="plus" size="small" />
                  <DropdownMenu.ItemLabel>{t("agentManager.session.independent")}</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
              </Show>
              <DropdownMenu.Item onSelect={run(deps.onNewTerminal)}>
                <Icon name="console" size="small" />
                <DropdownMenu.ItemLabel>{t("agentManager.terminal.new")}</DropdownMenu.ItemLabel>
                <span class="am-menu-shortcut">
                  {parseBindingTokens(keybind(deps, "newTerminalCenter")).map((token) => (
                    <kbd class="am-menu-key">{token}</kbd>
                  ))}
                </span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>
      </div>
    </Show>
  )
}
