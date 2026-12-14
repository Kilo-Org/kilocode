/** A document preview for the Documents panel, or the read error. */
export interface AgentManagerDocumentMessage {
  type: "agentManager.document"
  sessionId: string
  contextKey?: string
  file: string
  requestedFile?: string
  content?: string
  kind?: "text" | "image"
  mime?: string
  data?: string
  error?: string
}

export type ScratchpadRequest =
  | { type: "agentManager.scratchpad.list"; sessionId: string | null; watch: boolean; projectId?: string }
  | { type: "agentManager.scratchpad.reveal"; sessionId: string; projectId?: string }

export interface ScratchpadMessage {
  type: "agentManager.scratchpad"
  sessionId: string
  /** Absent for a session without a scratchpad. File names are relative to this directory. */
  directory?: string
  files: string[]
  changed?: string[]
}
