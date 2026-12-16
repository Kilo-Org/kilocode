/** A document preview for the Documents panel, or the read error. */
export interface DocumentPreview {
  file: string
  content?: string
  kind?: "text" | "image"
  mime?: string
  data?: string
  error?: string
}

export interface DocumentPayload extends DocumentPreview {
  sessionId: string
  contextKey?: string
  requestedFile?: string
}

export interface AgentManagerDocumentMessage extends DocumentPayload {
  type: "agentManager.document"
}

export type ScratchpadRequest =
  | { type: "agentManager.scratchpad.list"; sessionId: string | null; watch: boolean; projectId?: string; candidate?: string }
  | { type: "agentManager.scratchpad.reveal"; sessionId: string; projectId?: string }

export interface ScratchpadMessage {
  type: "agentManager.scratchpad"
  sessionId: string
  projectId?: string
  /** Absent for a session without a scratchpad. File names are relative to this directory. */
  directory?: string
  files: string[]
  changed?: string[]
}
