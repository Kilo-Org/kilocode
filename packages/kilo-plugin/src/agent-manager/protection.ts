const STATE_FILE = "agent-manager.json"
// The Agent Manager state is `.kilo/agent-manager.json`, shared with Kilo v1 (packages/kilo-vscode/src/agent-manager/constants.ts).
const STATE_DIRECTORY = ".kilo"

export const MESSAGE =
  "Do not edit Agent Manager state directly. Use the agent_manager tool: call action=list to read section and session IDs, then call action=move with the returned IDs."

/**
 * Agent Manager state is persisted UI and recovery state. A direct edit can overwrite live sessions, so the
 * model-facing mutation tools must not touch it.
 */
export function assertMutablePath(filepath: string) {
  const normalize = (value: string) =>
    process.platform === "win32" || process.platform === "darwin" ? value.toLowerCase() : value
  const parts = filepath.split(/[\\/]/)
  const file = parts.at(-1)
  const dir = parts.at(-2)
  if (normalize(file ?? "") !== normalize(STATE_FILE)) return
  if (normalize(dir ?? "") !== normalize(STATE_DIRECTORY)) return
  throw new Error(MESSAGE)
}
