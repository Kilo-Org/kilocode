import type { GaCloudState } from "../ga/types"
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

export type AuthorizationCode = { org?: string; expiresAt?: number }
export type DeviceCode = { org?: string; expiresAt?: number }

export type FixtureState = {
  options: FixtureOptions
  grants: Map<string, Grant>
  grantExpiry: Map<string, number>
  accessTokens: Map<string, Grant>
  accessExpiry: Map<string, number>
  tokenScopes: Map<string, string>
  devices: Map<string, DeviceCode>
  authorizationCodes: Map<string, AuthorizationCode>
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
  ga?: GaCloudState
}
