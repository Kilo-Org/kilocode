// The Agent Manager state across the move to Kilo v2. Before the move, `.kilo/agent-manager.json` belongs to Kilo v1
// (the file is shared, and the server serves only the move), so nothing may read, move or rewrite it. The extension
// sets the wait at activation; every load, legacy move, save and project initialization awaits it first.
let wait: () => Promise<void> = () => Promise.resolve()

/** Holds every Agent Manager state access until `until` resolves: the machine has moved, or never had v1 data. */
export function holdAgentManagerState(until: () => Promise<void>) {
  wait = until
}

/** Resolves once the Agent Manager may touch its state files. */
export function agentManagerStateReady() {
  return wait()
}
