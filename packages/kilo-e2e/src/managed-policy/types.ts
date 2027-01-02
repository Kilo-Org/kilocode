export type PolicyMode =
  | {
      kind: "document"
      layers?: Record<string, unknown>[]
      configuration?: Record<string, true>
      maxAgeSeconds?: number
    }
  | { kind: "disabled"; maxAgeSeconds?: number }
  | { kind: "update-required" }
  | { kind: "unavailable" }

export type ModelStep =
  | { kind: "tool"; tool: string; args?: Record<string, unknown> | "auto"; callID?: string }
  | { kind: "text"; text: string; usage?: { input: number; output: number } }

export type ProfileOptions = {
  hasPersonalAccount?: boolean
  locked?: boolean
  accessBlocked?: boolean
}

export type FixtureOptions = {
  byok?: boolean
  multiOrganization?: boolean
  localPermission?: Record<string, string | Record<string, string>>
  customTools?: boolean
  stdioMcp?: boolean
  applyPatch?: boolean
  mcpCodeMode?: boolean
}

export type McpCall = { server: string; tool: string; arguments: unknown }

export type CloudSessionMessageFixture = {
  id: string
  role: "user" | "assistant"
  text?: string
  parentID?: string
  time?: number
  cost?: number
  tokens?: {
    input: number
    output: number
    reasoning?: number
    cache?: { read: number; write: number }
  }
}

export type CloudSessionFixture = {
  id: string
  organization: string | null
  title: string
  createdAt?: string
  updatedAt?: string
  version?: number
  messages: CloudSessionMessageFixture[]
}

export type CloudSessionCall = {
  procedure: string
  sessionID?: string
  organization: string | null
  scope: string | undefined
  status: number
}

export type CloudSessionRawExport = {
  sessionID: string
  organization: string | null
  payload: unknown
}
