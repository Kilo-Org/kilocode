// Which parents show their children in the sidebar.
import { createRoot, createSignal } from "solid-js"
import type { VSCodeContext } from "../v2/bridge"

type Bridge = Pick<VSCodeContext, "getState" | "setState">

let expanded: ReturnType<typeof createExpanded> | undefined

/** Which parents show their children in the sidebar, kept in the webview state. Collapsed by default. */
export function useExpanded(bridge: Bridge) {
  expanded ??= createRoot(() => createExpanded(bridge))
  return expanded
}

function createExpanded(bridge: Bridge) {
  const [keys, setKeys] = createSignal(new Set(bridge.getState<{ childrenExpanded?: string[] }>()?.childrenExpanded))
  return {
    has: (key: string) => keys().has(key),
    toggle: (key: string) => {
      const next = new Set(keys())
      if (next.has(key)) next.delete(key)
      else next.add(key)
      setKeys(next)
      bridge.setState({ ...(bridge.getState<Record<string, unknown>>() ?? {}), childrenExpanded: [...next] })
    },
  }
}
