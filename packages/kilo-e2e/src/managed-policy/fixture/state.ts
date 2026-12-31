import type {
  CloudSessionCall,
  CloudSessionFixture,
  CloudSessionRawExport,
  FixtureOptions,
  McpCall,
  ModelStep,
  PolicyMode,
  ProfileOptions,
} from "../types"

export type Grant = { sub: string; sid: string; org?: string }
export type ServerLike = { stop(closeActiveConnections?: boolean): void }

export type McpDefinition = {
  name: string
  tools: string[]
}

export type FixtureState = {
  options: FixtureOptions
  grants: Map<string, Grant>
  accessTokens: Map<string, Grant>
  tokenScopes: Map<string, string>
  devices: Map<string, { org?: string }>
  authorizationCodes: Map<string, { org?: string }>
  subject: string
  modelRequests: number
  script: ModelStep[]
  policy: PolicyMode
  revision: number
  missing: string[]
  available: string[]
  toolResultSamples: string[]
  cloudSessions: CloudSessionFixture[]
  policyFetchLog: number[]
  cloudCalls: CloudSessionCall[]
  cloudExports: CloudSessionRawExport[]
  profile: ProfileOptions
  calls: McpCall[]
}
