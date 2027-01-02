import { randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { ManagedPolicyContext } from "../context"
import type { GaCloudState, GaMutation, GaWireResponseId } from "../ga/types"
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
import { startBrokerServer } from "./brokers"
import { applyGaMutationToState, defaultGaState } from "./enrollment"
import { startIssuerServer } from "./issuer"
import { mcpDefinitions, startMcpServer } from "./mcp"
import { applyPatchModel } from "./model"
import { startProfileServer } from "./profile"
import type { FixtureState } from "./state"
import { expireCredentials as expireStateCredentials, nowSeconds } from "./tokens"

export type ManagedPolicyFixture = {
  readonly env: Record<string, string>
  readonly workspace: string
  readonly serverBase: string
  readonly mcpUrl: (server: string) => string
  readonly modelRequests: () => number
  readonly mcpCalls: () => McpCall[]
  readonly missingTools: () => string[]
  readonly availableTools: () => string[]
  readonly toolResults: () => string[]
  readonly policyFetches: () => number[]
  readonly browserLog: string
  readonly cloudCalls: () => CloudSessionCall[]
  readonly cloudExports: () => CloudSessionRawExport[]
  authorizeBrowser: (url: string, outcome: "approve" | "deny") => string
  setPolicy: (policy: PolicyMode) => number
  setEnrollment: (state: GaCloudState) => number
  applyGaMutation: (mutation: GaMutation) => number
  setCompatibilityResponse: (response: GaWireResponseId | "outage" | undefined) => number
  setScript: (script: ModelStep[]) => void
  setProfile: (profile: ProfileOptions) => void
  setCloudSessions: (sessions: CloudSessionFixture[]) => void
  expireCredentials: () => void
  resetCounters: () => void
  stop: () => void
}

function createState(options: FixtureOptions): FixtureState {
  return {
    options,
    grants: new Map(),
    grantExpiry: new Map(),
    accessTokens: new Map(),
    accessExpiry: new Map(),
    tokenScopes: new Map(),
    devices: new Map(),
    authorizationCodes: new Map(),
    subject: "managed-policy-member",
    modelRequests: 0,
    script: [{ kind: "text", text: "Done." }],
    policy: { kind: "document" },
    revision: 1,
    missing: [],
    available: [],
    toolResultSamples: [],
    cloudSessions: [],
    policyFetchLog: [],
    cloudCalls: [],
    cloudExports: [],
    profile: { hasPersonalAccount: true },
    calls: [],
  }
}

function writeBrowserShims(fakeBin: string) {
  mkdirSync(fakeBin, { recursive: true })
  const browserShim = [
    "#!/bin/sh",
    "last=''",
    'for arg in "$@"; do',
    '  case "$arg" in',
    "    --) ;;",
    "    -*) ;;",
    "    *) last=\"$arg\" ;;",
    "  esac",
    "done",
    'printf \'%s\' "$last" > "$KILO_FAKE_BROWSER_LOG"',
    "exit 0",
    "",
  ].join("\n")
  for (const name of ["open", "xdg-open"]) {
    const shim = join(fakeBin, name)
    writeFileSync(shim, browserShim)
    chmodSync(shim, 0o755)
  }
}

function fixtureConfig(input: {
  options: FixtureOptions
  workspace: string
  serverBase: string
  mcpConfig: Record<string, unknown>
}) {
  return {
    formatter: false,
    ...(input.options.customTools
      ? { plugins: [join(dirname(input.workspace), "managed-policy-plugin")] }
      : {}),
    experimental: { full_codemode: false, image_generate: true },
    indexing: { enabled: true },
    model: input.options.applyPatch ? applyPatchModel : "kilo/kilo-auto/free",
    permission: {
      bash: "allow",
      "catalog_*": "allow",
      "other_*": "allow",
      repo_clone: "allow",
      repo_overview: "allow",
      ...(input.options.localPermission ?? {}),
    },
    mcp: input.mcpConfig,
    ...(input.options.byok ? { provider: byokProvider(input.serverBase) } : {}),
  }
}

function byokProvider(serverBase: string) {
  return {
    "byok-fixture": {
      name: "BYOK Fixture",
      id: "byok-fixture",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "byok-model": {
          id: "byok-model",
          name: "BYOK Fixture Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100_000, output: 10_000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: { apiKey: "fixture", baseURL: `${serverBase}/api/v1` },
    },
  }
}

export function startManagedPolicyFixture(input: {
  home: string
  workspace: string
  options?: FixtureOptions
}): ManagedPolicyFixture {
  const options = input.options ?? {}
  const state = createState(options)
  const issuer = startIssuerServer(state)
  const mcp = startMcpServer(state)
  const mcpBase = mcp.base()
  const broker = startBrokerServer()
  let serverBase = ""
  const context = (): ManagedPolicyContext => ({
    base: serverBase,
    catalogUrl: `${mcpBase}/mcp/catalog`,
    otherUrl: `${mcpBase}/mcp/other`,
    workspace: input.workspace,
    root: dirname(input.workspace),
  })
  const profile = startProfileServer({ state, context })
  serverBase = profile.base()
  const profileUrl = `${serverBase}/api/profile`

  const stdioFixture =
    process.env.KILO_STDIO_MCP_FIXTURE ?? resolve(import.meta.dir, "mcp-lifecycle-stdio.ts")
  const mcpCodeMode = options.mcpCodeMode === true
  const mcpConfig = {
    ...Object.fromEntries(
      mcpDefinitions.map((entry) => [
        entry.name,
        { type: "remote", url: `${mcpBase}/mcp/${entry.name}`, oauth: false, codemode: mcpCodeMode },
      ]),
    ),
    ...(options.stdioMcp
      ? { local: { type: "local", command: [process.execPath, stdioFixture], codemode: mcpCodeMode } }
      : {}),
  }

  const browserLog = join(input.home, "browser-open.txt")
  const fakeBin = join(input.home, "bin")
  if (options.applyPatch) {
    const configDir = join(input.home, "config", "kilo2")
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(configDir, "kilo2.json"), JSON.stringify({ model: applyPatchModel }, null, 2))
  }
  writeBrowserShims(fakeBin)
  const brokerEndpoint = broker.endpoint()

  return {
    workspace: input.workspace,
    serverBase,
    browserLog,
    mcpUrl: (server) => `${mcpBase}/mcp/${server}`,
    authorizeBrowser(url, outcome) {
      const target = new URL(url)
      const redirect = target.searchParams.get("redirect_uri")
      const stateParam = target.searchParams.get("state")
      if (!redirect || !stateParam) throw new Error("Malformed organization authorization URL")
      const callback = new URL(redirect)
      callback.searchParams.set("iss", issuer.issuer())
      callback.searchParams.set("state", stateParam)
      if (outcome === "approve") {
        const code = `auth_${randomUUID().replaceAll("-", "")}`
        state.authorizationCodes.set(code, {
          org: target.searchParams.get("org") ?? undefined,
          expiresAt: nowSeconds() + 60,
        })
        callback.searchParams.set("code", code)
      } else {
        callback.searchParams.set("error", "access_denied")
        callback.searchParams.set("error_description", "the user denied the request")
      }
      return callback.href
    },
    env: {
      HOME: input.home,
      USERPROFILE: input.home,
      APPDATA: join(input.home, "AppData", "Roaming"),
      LOCALAPPDATA: join(input.home, "AppData", "Local"),
      XDG_CONFIG_HOME: join(input.home, "config"),
      XDG_CACHE_HOME: join(input.home, "cache"),
      XDG_STATE_HOME: join(input.home, "state"),
      XDG_DATA_HOME: join(input.home, "data"),
      KILO_ACCOUNT_BACKEND: "file",
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_CLI_UTS_DEV_ISSUER: issuer.issuer(),
      KILO_CLI_UTS_DEV_PROFILE: profileUrl,
      KILO_CLI_UTS_DEV_GATEWAY: `${serverBase}/api/v1`,
      KILO_API_URL: serverBase,
      KILO_AI_GATEWAY_URL: `${serverBase}/api/v1`,
      KILO_MODELS_URL: serverBase,
      KILO_CONFIG_CONTENT: JSON.stringify(
        fixtureConfig({ options, workspace: input.workspace, serverBase, mcpConfig }),
      ),
      KILO_AGENT_MANAGER_HOST: "1",
      KILO_BROWSER_BROKER_URL: brokerEndpoint,
      KILO_BROWSER_BROKER_TOKEN: broker.token,
      KILO_NOTEBOOK_BROKER_URL: brokerEndpoint,
      KILO_NOTEBOOK_BROKER_TOKEN: broker.token,
      KILO_FAKE_BROWSER_LOG: browserLog,
      SSH_CONNECTION: "",
      SSH_TTY: "",
      ...(process.platform === "linux" ? { DISPLAY: process.env.DISPLAY || ":0" } : {}),
      ...(process.platform === "win32" ? { KILO_VSCODE_REMOTE: "1" } : {}),
      KILO_REMOTE: "1",
      KILO_TELEMETRY_LEVEL: "off",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      PATH: `${fakeBin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
    },
    modelRequests: () => state.modelRequests,
    mcpCalls: () => [...state.calls],
    missingTools: () => [...state.missing],
    availableTools: () => [...state.available],
    toolResults: () => [...state.toolResultSamples],
    policyFetches: () => [...state.policyFetchLog],
    cloudCalls: () => state.cloudCalls.map((call) => ({ ...call })),
    cloudExports: () => state.cloudExports.map((entry) => ({ ...entry })),
    setPolicy(next) {
      state.policy = next
      state.revision += 1
      return state.revision
    },
    setEnrollment(next) {
      state.ga = structuredClone(next)
      return next.revision
    },
    applyGaMutation(mutation) {
      if (!state.ga) throw new Error("Managed policy fixture has no GA enrollment state")
      state.ga = applyGaMutationToState(state.ga, mutation)
      return state.ga.revision
    },
    setCompatibilityResponse(response) {
      state.ga ??= defaultGaState()
      if (response === undefined) {
        state.ga.wireResponse = undefined
        state.ga.fault = undefined
        state.ga.outage = false
        return state.ga.revision
      }
      if (response === "outage") {
        state.ga.outage = true
        state.ga.wireResponse = undefined
        return state.ga.revision
      }
      state.ga.outage = false
      state.ga.wireResponse = response
      return state.ga.revision
    },
    setScript(next) {
      state.script = next.length ? next : [{ kind: "text", text: "Done." }]
    },
    setProfile(next) {
      state.profile = next
    },
    setCloudSessions(next) {
      state.cloudSessions = next
    },
    expireCredentials() {
      expireStateCredentials(state)
    },
    resetCounters() {
      state.missing = []
      state.available = []
      state.toolResultSamples = []
      state.policyFetchLog.length = 0
      state.cloudCalls.length = 0
      state.cloudExports.length = 0
      state.calls.length = 0
      state.modelRequests = 0
    },
    stop() {
      profile.server.stop(true)
      mcp.server.stop(true)
      broker.server.stop(true)
      issuer.server.stop(true)
    },
  }
}
