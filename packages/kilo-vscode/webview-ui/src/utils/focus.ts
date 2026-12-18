const nonText = new Set(["button", "checkbox", "file", "hidden", "image", "radio", "range", "reset", "submit"])
const QUESTION_OPTION = '[data-component="question-dock"] button[data-slot="question-option"]'

export const hasPopup = (root: ParentNode = document): boolean =>
  root.querySelector(".popup-selector[data-expanded]") !== null

/** True when a modal dialog is open, so background prompt focus recovery never steals focus from it. */
export const hasDialog = (root: ParentNode = document): boolean =>
  root.querySelector('[data-slot="dialog-content"][data-expanded]') !== null

/**
 * Whether a focusPrompt request may move focus into the composer. A restore
 * keeps focus in an open popup, question or another text control, and never
 * drops a selection; `force` only overrides a keyboard focus region.
 */
export function promptFocusAllowed(input: {
  force: boolean
  deferToQuestion: boolean
  questionOption: boolean
  ownsRegion: boolean
  popup: boolean
  textControl: boolean
  selection: boolean
}): boolean {
  if (input.deferToQuestion && input.questionOption) return false
  return !((!input.force && input.ownsRegion) || input.popup || input.textControl || input.selection)
}

const HIDDEN_SLOT = "[inert], .am-chat-wrapper-hidden, .am-side-host-hidden"

/** Return whether the visible question dock has an enabled option to focus. */
export function hasQuestionOption(root: ParentNode = document): boolean {
  for (const option of root.querySelectorAll<HTMLButtonElement>(QUESTION_OPTION)) {
    if (!option.disabled && !option.closest(HIDDEN_SLOT)) return true
  }
  return false
}

/** Focus the first enabled option in the visible question dock, if one exists. */
export function focusQuestionOption(root: ParentNode = document): boolean {
  const options = [...root.querySelectorAll<HTMLButtonElement>(QUESTION_OPTION)].filter(
    (option) => !option.disabled && !option.closest(HIDDEN_SLOT),
  )
  const option = options.find((item) => item.dataset.picked === "true") ?? options.at(0)
  if (!option) return false
  option.focus({ preventScroll: true })
  return true
}

/**
 * Marker for a scroll region that owns keyboard focus, such as the diff
 * viewport. Delayed prompt focus recovery must not steal focus from it.
 */
export const FOCUS_REGION_ATTRIBUTE = "data-focus-region"

/** Whether the element sits inside a keyboard focus region. */
export const ownsFocusRegion = (el: Element | null | undefined = document.activeElement): boolean =>
  !!el && typeof el.closest === "function" && el.closest(`[${FOCUS_REGION_ATTRIBUTE}]`) !== null

/** Whether the element itself is a keyboard focus region. */
export const isFocusRegion = (el: Element | null | undefined): boolean =>
  !!el && typeof el.matches === "function" && el.matches(`[${FOCUS_REGION_ATTRIBUTE}]`)

/** Release a viewport or its inner scroller without changing native editor behavior. */
export function releaseFocusRegion(event: PointerEvent, doc: Document = document): void {
  const active = doc.activeElement
  const region = active?.closest(`[${FOCUS_REGION_ATTRIBUTE}]`)
  if (!region || event.composedPath().includes(region)) return
  let target = active
  while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement
  if (target && !isTextControl(target)) (target as HTMLElement).blur()
}

/** Route paste from non-editable surfaces without taking paste away from another editor. */
export const isPromptPaste = (event: ClipboardEvent): boolean =>
  !event.defaultPrevented &&
  !hasPopup() &&
  !event.composedPath().some((node) => node instanceof Element && (isTextControl(node) || node.closest(".am-terminal-host")))

/** Check writability without visibility, since review can cover the intended prompt. */
export const isWritablePrompt = (prompt: HTMLTextAreaElement | undefined): prompt is HTMLTextAreaElement =>
  !!prompt?.isConnected && !prompt.readOnly && !prompt.disabled && prompt.getAttribute("aria-disabled") !== "true"

/**
 * Whether the prompt can receive a paste once it is revealed. Visibility is
 * excluded because review covers the prompt before the paste reveals it, but an
 * inert or aria-hidden prompt stays unreachable and must not be revealed.
 */
export const isReachablePrompt = (prompt: HTMLTextAreaElement | undefined): prompt is HTMLTextAreaElement =>
  isWritablePrompt(prompt) && prompt.closest('[inert], [aria-hidden="true"], .am-chat-wrapper-hidden') === null

/**
 * Whether the user holds a text selection outside any text control. Focusing
 * the prompt would move the document selection into the textarea and drop it.
 */
export const hasTextSelection = (doc: Document = document): boolean => {
  const selection = doc.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
  const node = selection.anchorNode
  const el = node instanceof Element ? node : node?.parentElement
  return !isTextControl(el ?? null)
}

/** Whether an element owns editable text focus that should not be stolen. */
export const isTextControl = (el: Element | null): boolean => {
  if (!el) return false
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true
  if (el.tagName === "INPUT") return !nonText.has((el as HTMLInputElement).type.toLowerCase())
  return ("isContentEditable" in el && (el as HTMLElement).isContentEditable) || el.getAttribute("role") === "textbox"
}
