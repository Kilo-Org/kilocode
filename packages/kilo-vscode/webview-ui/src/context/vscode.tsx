/**
 * VS Code API context provider
 * Provides access to the VS Code webview API for posting messages
 */

import { createContext, useContext, onCleanup, ParentComponent, createSignal } from "solid-js"
import type { VSCodeAPI, WebviewMessage, ExtensionMessage } from "../types/messages"
import { ClipboardProvider } from "@kilocode/kilo-ui/context/clipboard"
import { edge } from "../sidebar-position"
import { protect } from "../utils/webview-message"
import { readKiloInitialState } from "../v2/initial-state"

// Get the VS Code API (only available in webview context)
let vscodeApi: VSCodeAPI | undefined

export function getVSCodeAPI(): VSCodeAPI {
  if (!vscodeApi) {
    // In VS Code webview, acquireVsCodeApi is available globally
    if (typeof acquireVsCodeApi === "function") {
      vscodeApi = acquireVsCodeApi()
    } else {
      // Mock for development/testing outside VS Code
      console.warn("[Kilo New] Running outside VS Code, using mock API")
      vscodeApi = {
        postMessage: (msg) => console.log("[Kilo New] Mock postMessage:", msg),
        getState: () => undefined,
        setState: () => {},
      }
    }
  }
  return vscodeApi
}

// Context value type
interface VSCodeContextValue {
  postMessage: (message: WebviewMessage) => void
  onMessage: (handler: (message: ExtensionMessage) => void) => () => void
  getState: <T>() => T | undefined
  setState: <T>(state: T) => void
  sidebarSide: () => "left" | "right" | undefined
  active: () => boolean
  focused: () => boolean
  windowFocused: () => boolean
  autoApproveFailures: () => readonly string[]
  getModelSelectorExpanded: () => boolean
  setModelSelectorExpanded: (value: boolean) => void
}

const VSCodeContext = createContext<VSCodeContextValue>()

export const VSCodeProvider: ParentComponent = (props) => {
  const release = protect()
  const api = getVSCodeAPI()
  const handlers = new Set<(message: ExtensionMessage) => void>()
  const copies = new Map<string, { resolve: () => void; reject: (err: Error) => void }>()
  const initial = document.documentElement.dataset.sidebar
  const saved = (api.getState() as { sidebarSide?: unknown } | undefined)?.sidebarSide
  const [side, setSide] = createSignal<"left" | "right" | undefined>(
    initial === "left" || initial === "right" ? (saved === "left" || saved === "right" ? saved : initial) : undefined,
  )

  const position = (event: PointerEvent) => {
    const next = edge(event, window)
    if (!next || next === side()) return
    setSide(next)
    api.setState({ ...(api.getState() as Record<string, unknown> | undefined), sidebarSide: next })
  }

  if (side()) {
    window.addEventListener("pointerover", position, true)
    window.addEventListener("pointermove", position, true)
  }

  // Model-selector expand/collapse preference. Stored in extension globalState
  // so it is shared across webviews (sidebar + agent-manager panel); a local
  // signal mirrors it for synchronous reads.
  const [expanded, setExpanded] = createSignal(true)
  // Keep failures across composer remounts, including messages received while History is open.
  const [autoApproveFailures, setAutoApproveFailures] = createSignal<readonly string[]>([])

  // Listen for messages from the extension
  const messageListener = (event: MessageEvent) => {
    const message = event.data as ExtensionMessage
    if (message.type === "clipboardWriteResult") {
      const copy = copies.get(message.id)
      if (!copy) return
      copies.delete(message.id)
      if (message.ok) {
        copy.resolve()
        return
      }
      copy.reject(new Error(message.error ?? "Failed to write to clipboard"))
      return
    }
    handlers.forEach((handler) => handler(message))
  }

  window.addEventListener("message", messageListener)
  const [active, setActive] = createSignal(false)
  const [focused, setFocused] = createSignal(document.hasFocus())
  const [windowFocused, setWindowFocused] = createSignal(true)
  const [docVisible, setDocVisible] = createSignal(document.visibilityState !== "hidden")
  const reportFocus = () => {
    const next = document.hasFocus()
    setFocused(next)
    api.postMessage({ type: "webviewFocusChanged", focused: next })
  }
  const reportVisibility = () => setDocVisible(document.visibilityState !== "hidden")
  window.addEventListener("focus", reportFocus)
  window.addEventListener("blur", reportFocus)
  document.addEventListener("visibilitychange", reportVisibility)
  reportFocus()
  const seededExpanded = readKiloInitialState()?.modelSelectorExpanded
  if (seededExpanded !== undefined) setExpanded(seededExpanded)
  handlers.add((message) => {
    if (message?.type === "autoApproveFailed") {
      setAutoApproveFailures((ids) => [message.requestID, ...ids.slice(0, 99)])
    }
    if (message?.type === "modelSelectorExpandedLoaded") setExpanded(message.value)
    if (message?.type === "webviewActiveChanged") setActive(message.active)
    if (message?.type === "windowFocusChanged") setWindowFocused(message.focused)
  })
  if (seededExpanded === undefined) api.postMessage({ type: "requestModelSelectorExpanded" })

  onCleanup(() => {
    release()
    window.removeEventListener("message", messageListener)
    window.removeEventListener("focus", reportFocus)
    window.removeEventListener("blur", reportFocus)
    document.removeEventListener("visibilitychange", reportVisibility)
    window.removeEventListener("pointerover", position, true)
    window.removeEventListener("pointermove", position, true)
    handlers.clear()
    copies.clear()
  })

  const value: VSCodeContextValue = {
    postMessage: (message: WebviewMessage) => {
      api.postMessage(message)
    },
    onMessage: (handler: (message: ExtensionMessage) => void) => {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    getState: <T,>() => api.getState() as T | undefined,
    setState: <T,>(state: T) => api.setState(state),
    sidebarSide: side,
    active,
    focused,
    windowFocused: () => windowFocused() && docVisible(),
    autoApproveFailures,
    getModelSelectorExpanded: expanded,
    setModelSelectorExpanded: (value: boolean) => {
      setExpanded(value)
      api.postMessage({ type: "persistModelSelectorExpanded", value })
    },
  }

  return (
    <VSCodeContext.Provider value={value}>
      <ClipboardProvider
        write={(text) =>
          new Promise((resolve, reject) => {
            const id = crypto.randomUUID()
            copies.set(id, { resolve, reject })
            api.postMessage({ type: "copyToClipboard", id, text })
            setTimeout(() => {
              if (!copies.delete(id)) return
              reject(new Error("Clipboard write timed out"))
            }, 5000)
          })
        }
      >
        {props.children}
      </ClipboardProvider>
    </VSCodeContext.Provider>
  )
}

export function useVSCode(): VSCodeContextValue {
  const context = useContext(VSCodeContext)
  if (!context) {
    throw new Error("useVSCode must be used within a VSCodeProvider")
  }
  return context
}
