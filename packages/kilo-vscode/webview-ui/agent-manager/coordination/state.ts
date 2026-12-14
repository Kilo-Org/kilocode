// Which parents show their children in the sidebar.
import { createSignal, untrack } from "solid-js"
import type { VSCodeContext } from "../v2/bridge"

type Bridge = Pick<VSCodeContext, "getState" | "setState">

/** Which parents show their children in the sidebar, kept in the webview state. Collapsed by default. */
export function createExpanded(bridge: Bridge) {
  const [keys, setKeys] = createSignal(new Set(bridge.getState<{ childrenExpanded?: string[] }>()?.childrenExpanded))
  const save = (next: Set<string>) => {
    setKeys(next)
    bridge.setState({ ...(bridge.getState<Record<string, unknown>>() ?? {}), childrenExpanded: [...next] })
  }
  return {
    has: (key: string) => keys().has(key),
    toggle: (key: string) => {
      const next = new Set(keys())
      if (next.has(key)) next.delete(key)
      else next.add(key)
      save(next)
    },
    prune: (keep: (project: string, row: string) => boolean) => {
      const current = untrack(keys)
      const next = new Set(current)
      for (const key of current) {
        const [project, row] = key.split(":")
        if (!project || !row || !keep(project, row)) next.delete(key)
      }
      if (next.size !== current.size) save(next)
    },
  }
}
