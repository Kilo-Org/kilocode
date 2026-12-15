// Agents a host links to a session besides its subagent jobs, such as workers in their own worktrees.
// The session dock shows them in the same agent stack. Only the Agent Manager webview
// provides them; elsewhere the stack shows subagent jobs alone.
import type { BackgroundAgent } from "./background-agents"
import type { Data } from "@opencode/client/solid"
import { createComputed, type Accessor, type JSX } from "solid-js"
import { createStore, reconcile } from "solid-js/store"

export interface StackAgent extends BackgroundAgent {
  /** Managed workers stay in the epic even after their current assignment ends. */
  linked?: {
    /** Worktree sessions open in the main editor, one at a time. */
    worktree: boolean
    /** A dismissal key for this release only. Workers with a worktree never have one. */
    clearKey?: string
    /** Undefined until the worker has a PR. */
    merged?: boolean
    badge: (close: () => void) => JSX.Element
  }
}

export interface LinkedAgents {
  /** Assignment names are stable across directories, session title generation and worktree release. */
  name: (sessionID: string) => string | undefined
  /** The agents linked to a session, as the agent stack shows them. */
  agents: (sessionID: string | undefined) => StackAgent[]
  /** Usage events go to the session's own directory, which changes on release and reopen. */
  store: (sessionID: string) => Data["session"] | undefined
}

let linked: LinkedAgents | undefined

export function provideLinkedAgents(value: LinkedAgents) {
  linked = value
}

export function linkedAgents(): LinkedAgents | undefined {
  return linked
}

/** Project and PR pushes rebuild the worker objects. Keep the dock's keyed rows and their keyboard focus. */
export function dockWorkers(session: Accessor<string | undefined>) {
  const source = linkedAgents()
  if (!source) return []
  const [workers, setWorkers] = createStore<StackAgent[]>([])
  createComputed(() => setWorkers(reconcile(source.agents(session()), { key: "id" })))
  return workers
}
