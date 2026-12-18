export type TerminalPlacement = "tab" | "side"

export type TerminalActivityRequest = { type: "agentManager.terminal.activity.request"; ids: string[] }
export type TerminalRequest = TerminalActivityRequest | TerminalSocketRequest | TerminalLayoutRequest

/** Durable tab identity, not a socket, ticket, or copy of terminal input/output. */
export interface SavedTerminal {
  terminalId: string
  ptyID: string
  worktreeId: string | null
  projectId?: string
  cwd: string
  title: string
  placement: TerminalPlacement
}

export interface TerminalLayout {
  main?: string
  side?: string
  order: string[]
  visible: boolean
}

export interface SavedTerminals {
  tabs: SavedTerminal[]
  layouts: Record<string, TerminalLayout>
}

export interface TerminalSnapshot {
  tabs: Omit<SavedTerminal, "ptyID" | "cwd">[]
  layouts: Record<string, TerminalLayout>
}

export type TerminalSocketRequest =
  | { type: "agentManager.terminal.socket.open"; socketId: string; terminalId: string; cursor?: number }
  | { type: "agentManager.terminal.socket.send"; socketId: string; data: string | Uint8Array }
  | { type: "agentManager.terminal.socket.close"; socketId: string; code?: number; reason?: string }

export interface TerminalLayoutRequest {
  type: "agentManager.terminal.layout"
  projectId?: string
  context: string
  layout: TerminalLayout
}

export const terminalContext = (projectId: string | undefined, target: string) => `${projectId ?? "single"}:${target}`
