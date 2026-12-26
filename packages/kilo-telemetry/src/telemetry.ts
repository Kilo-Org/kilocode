import { release } from "node:os"
import { Client, type PostHogPolicy, type Scope } from "./client.js"
import { Conda } from "./conda.js"
import { Identity } from "./identity.js"
import { TelemetryEvent } from "./events.js"
import { sanitizeClientFailure, type ClientFailureInput } from "./client-failure.js"

export interface TelemetryProperties {
  appName: string
  appVersion: string
  platform: string
  os_name: string
  os_version: string
  os_arch: string
  editorName?: string
  vscodeVersion?: string
  aauClientToken?: string
}

export type ReviewCommand = "review"

export interface IndexingTelemetryProperties extends Record<string, unknown> {
  source: "scan" | "watcher"
  provider: string
  vectorStore: "lancedb" | "qdrant"
  modelId?: string
  trigger?: "background" | "manual"
  mode?: "full" | "incremental"
}

export interface IndexingCompletedTelemetryProperties extends IndexingTelemetryProperties {
  trigger: "background" | "manual"
  mode: "full" | "incremental"
  filesIndexed: number
  filesDiscovered: number
  totalBlocks: number
  batchErrors: number
}

export interface IndexingFileCountTelemetryProperties extends IndexingTelemetryProperties {
  mode: "full" | "incremental"
  discovered: number
  candidate: number
}

export interface IndexingRetryTelemetryProperties extends IndexingTelemetryProperties {
  mode: "full" | "incremental"
  attempt: number
  maxRetries: number
  batchSize: number
  error: string
}

export interface IndexingErrorTelemetryProperties extends IndexingTelemetryProperties {
  location: string
  error: string
  retryCount?: number
  maxRetries?: number
}

/** One explicit MCP sign-in attempt admitted by the CLI runtime. Never carries server names, URLs, or OAuth secrets. */
export interface McpAuthStartedProperties extends Record<string, unknown> {
  schemaVersion: number
  attemptId: string
  /** The client opens the authorization URL itself (editors, console) instead of the CLI process. */
  external: boolean
}

export interface McpAuthCompletedProperties extends McpAuthStartedProperties {
  outcome: "success" | "failure" | "denied" | "cancelled" | "timeout" | "superseded" | "interrupted"
  phase:
    | "prepare"
    | "callback_setup"
    | "authorization"
    | "token_exchange"
    | "credential_store"
    | "reconnect"
    | "tool_discovery"
  oauthOutcome: "success" | "failure" | "not_performed" | "not_reached"
  connectionOutcome: "connected" | "failed" | "needs_auth" | "needs_client_registration" | "not_attempted"
  errorCode?: string
  redirect: boolean
  durationMs: number
  /** `verified` only when the effective config matches a public marketplace MCP method. */
  attribution: "verified" | "unknown"
  itemType?: "mcp"
  itemId?: string
  methodId?: string
  methodName?: string
  oauthRequirement?: string
  authHandler?: string
}

/** One marketplace item installed into, or removed from, one config scope. Never carries parameter values. */
export interface MarketplaceItemProperties extends Record<string, unknown> {
  itemId: string
  itemType: string
  itemName?: string
  target: "project" | "global"
  /** `custom` when `KILO_MARKETPLACE_BASE_URL` points at a non-public catalog. */
  catalog: "public" | "custom"
  hasParameters?: boolean
  installationMethodName?: string
}

export namespace Telemetry {
  export const neutral: Scope = {
    distinctId: null,
    organization: null,
    current: () => true,
    check: async () => true,
  }
  let initialized = false
  let startTime = 0
  let probe = 0
  let host: boolean | undefined
  let props: TelemetryProperties = {
    appName: "kilo-cli",
    appVersion: "unknown",
    platform: process.platform,
    os_name: process.platform,
    os_version: release(),
    os_arch: process.arch,
  }

  export async function init(options: {
    dataPath: string
    version: string
    enabled: boolean
    posthog?: PostHogPolicy
  }): Promise<void> {
    if (initialized) return

    Identity.setDataPath(options.dataPath)
    props.appVersion = options.version

    const app = process.env.KILO_APP_NAME
    if (app) props.appName = app
    const editor = process.env.KILO_EDITOR_NAME
    if (editor) props.editorName = editor
    const platform = process.env.KILO_PLATFORM
    if (platform) props.platform = platform
    const version = process.env.KILO_APP_VERSION
    if (version) props.appVersion = version
    const vscodeVersion = process.env.KILO_VSCODE_VERSION
    if (vscodeVersion) props.vscodeVersion = vscodeVersion

    Client.init(options.dataPath, { policy: options.posthog })

    const enabled = level(options.enabled)
    Client.setEnabled(enabled)

    // Events sent before conda answers carry no client id. Waiting for it would delay startup.
    if (enabled) void refreshConda()
    await Identity.getMachineId()

    initialized = true
    startTime = Date.now()
  }

  export function level(configured: boolean): boolean {
    const env = process.env.KILO_TELEMETRY_LEVEL?.trim().toLowerCase()
    const allowed = !env || env === "all" || env === "on" || env === "true" || env === "1"
    return configured && allowed && (host ?? process.env.KILO_TELEMETRY_HOST_DISABLED !== "1")
  }

  // The editor can lift its own startup restriction, but not a config or environment opt-out.
  export function setHostEnabled(enabled: boolean, configured: boolean) {
    host = enabled
    setEnabled(configured)
  }

  export function setEnabled(configured: boolean) {
    const enabled = level(configured)
    if (enabled === Client.isEnabled()) return enabled
    Client.setEnabled(enabled)
    delete props.aauClientToken
    if (enabled) void refreshConda()
    else probe++
    return enabled
  }

  async function refreshConda() {
    const current = ++probe
    const token = await Conda.clientToken()
    if (current !== probe || !Client.isEnabled()) return
    if (token) props.aauClientToken = token
  }

  export function isEnabled(): boolean {
    return Client.isEnabled()
  }

  export const consent = Client.consent

  export async function updateIdentity(token: string | null, accountId?: string, scope?: Scope | null): Promise<void> {
    if (!token) {
      Identity.reset()
      return
    }
    if (!isEnabled()) return
    if (scope === null || (scope && !scope.current())) return

    const previousId = scope ? Identity.getAnonymousId() : Identity.getDistinctId()
    await Identity.updateFromKiloAuth(token, accountId)
    if (scope && !scope.current()) return

    const email = Identity.getUserId()
    if (email && previousId && email !== previousId) {
      // Link the anonymous machineId to the authenticated email
      Client.alias(email, previousId, scope)
    }
  }

  export function track(event: string, properties?: Record<string, unknown>, scope?: Scope | null) {
    // Legacy standalone callers can record process lifecycle, not session data.
    if (scope === undefined && event !== TelemetryEvent.CLI_START && event !== TelemetryEvent.CLI_EXIT) return false
    if (scope === null || (scope && !scope.current())) return false
    const org = scope ? scope.organization : Identity.getOrganizationId()
    const data = { ...properties }
    delete data.aauClientToken
    delete data.$set
    delete data.$set_once
    const payload = {
      ...props,
      ...data,
      ...((scope ? scope.distinctId : Identity.getUserId()) &&
        (event === TelemetryEvent.CLI_START || event === TelemetryEvent.AUTH_SUCCESS) && {
          $set: {
            ...(org && { kilocodeOrganizationId: org }),
            appName: props.appName,
            appVersion: props.appVersion,
            platform: props.platform,
            os_name: props.os_name,
            os_version: props.os_version,
            os_arch: props.os_arch,
          },
        }),
    }
    return scope ? Client.capture(event, payload, scope) : Client.capture(event, payload)
  }

  // CLI Lifecycle
  export function trackCliStart(scope?: Scope) {
    track(TelemetryEvent.CLI_START, undefined, scope)
  }

  // Upload queued events without blocking. Call after bootstrap so the flush
  // overlaps with command execution and shutdown() stays fast (#10242).
  export function flushInBackground() {
    Client.flushInBackground()
  }

  export function trackCliExit(exitCode?: number, scope?: Scope) {
    track(TelemetryEvent.CLI_EXIT, { duration: Date.now() - startTime, exitCode }, scope)
  }

  // Sessions
  export function trackSessionStart(sessionId: string, scope: Scope | null, model?: string, provider?: string) {
    track(TelemetryEvent.SESSION_START, { sessionId, model, provider }, scope)
  }

  export function trackSessionEnd(
    sessionId: string,
    stats: {
      messageCount?: number
      inputTokens?: number
      outputTokens?: number
      duration?: number
    },
    scope: Scope | null,
  ) {
    track(TelemetryEvent.SESSION_END, { sessionId, ...stats }, scope)
  }

  export function trackSessionMessage(sessionId: string, source: "user" | "assistant", scope: Scope | null) {
    track(TelemetryEvent.SESSION_MESSAGE, { sessionId, source }, scope)
  }

  // LLM
  export function trackLlmCompletion(
    properties: {
      taskId?: string
      mode?: "review"
      feature?: "code_reviews"
      command?: ReviewCommand
      tool?: "suggest"
      apiProvider: string
      modelId: string
      inputTokens?: number
      outputTokens?: number
      cacheReadTokens?: number
      cacheWriteTokens?: number
      cost?: number
      completionTime?: number
      duration?: number
    },
    scope: Scope | null,
  ) {
    track(TelemetryEvent.LLM_COMPLETION, properties, scope)
  }

  // Features
  export function trackCommandUsed(command: string, scope: Scope | null) {
    track(TelemetryEvent.COMMAND_USED, { command }, scope)
  }

  export function trackToolUsed(tool: string, sessionId: string, scope: Scope | null) {
    track(TelemetryEvent.TOOL_USED, { tool, sessionId }, scope ?? null)
  }

  export function trackAgentUsed(agent: string, scope: Scope | null, sessionId?: string) {
    track(TelemetryEvent.AGENT_USED, { agent, sessionId }, scope)
  }

  export function trackPlanFollowup(
    sessionId: string,
    choice: "new_session" | "continue" | "keep_refining" | "custom" | "dismissed",
    scope: Scope | null,
  ) {
    track(TelemetryEvent.PLAN_FOLLOWUP, { sessionId, choice }, scope)
  }

  export function trackSuggestionAccepted(
    properties: {
      sessionId: string
      requestId: string
      index: number
      tool: "suggest"
      command: ReviewCommand
      actionCount?: number
    },
    scope: Scope | null,
  ) {
    track(TelemetryEvent.SUGGESTION_ACCEPTED, properties, scope)
  }

  export function trackSuggestionShown(
    properties: {
      sessionId: string
      requestId: string
      index: number
      tool: "suggest"
      command: ReviewCommand
      actionCount?: number
    },
    scope: Scope | null,
  ) {
    track(TelemetryEvent.SUGGESTION_SHOWN, properties, scope)
  }

  export function trackIndexingStarted(properties: IndexingTelemetryProperties, scope: Scope) {
    track(TelemetryEvent.INDEXING_STARTED, properties, scope ?? null)
  }

  export function trackIndexingCompleted(properties: IndexingCompletedTelemetryProperties, scope: Scope) {
    track(TelemetryEvent.INDEXING_COMPLETED, properties, scope ?? null)
  }

  export function trackIndexingFileCount(properties: IndexingFileCountTelemetryProperties, scope: Scope) {
    track(TelemetryEvent.INDEXING_FILE_COUNT, properties, scope ?? null)
  }

  export function trackIndexingBatchRetry(properties: IndexingRetryTelemetryProperties, scope: Scope) {
    track(TelemetryEvent.INDEXING_BATCH_RETRY, properties, scope ?? null)
  }

  export function trackIndexingError(properties: IndexingErrorTelemetryProperties, scope: Scope) {
    track(TelemetryEvent.INDEXING_ERROR, properties, scope ?? null)
  }

  // Share
  export function trackShareCreated(sessionId: string, scope: Scope | null) {
    track(TelemetryEvent.SHARE_CREATED, { sessionId }, scope)
  }

  export function trackShareDeleted(sessionId: string, scope: Scope | null) {
    track(TelemetryEvent.SHARE_DELETED, { sessionId }, scope)
  }

  // MCP
  export function trackMcpServerConnected(server: string, scope: Scope | null) {
    track(TelemetryEvent.MCP_SERVER_CONNECTED, { server }, scope)
  }

  export function trackMcpServerError(server: string, scope: Scope | null, error?: string) {
    track(TelemetryEvent.MCP_SERVER_ERROR, { server, error }, scope)
  }

  export function trackMcpAuthStarted(properties: McpAuthStartedProperties, scope: Scope) {
    track(TelemetryEvent.MCP_AUTH_STARTED, properties, scope ?? null)
  }

  export function trackMcpAuthCompleted(properties: McpAuthCompletedProperties, scope: Scope) {
    track(TelemetryEvent.MCP_AUTH_COMPLETED, properties, scope ?? null)
  }

  // Marketplace
  export function trackMarketplaceItemInstalled(properties: MarketplaceItemProperties) {
    track(TelemetryEvent.MARKETPLACE_ITEM_INSTALLED, properties, neutral)
  }

  export function trackMarketplaceItemRemoved(properties: MarketplaceItemProperties) {
    track(TelemetryEvent.MARKETPLACE_ITEM_REMOVED, properties, neutral)
  }

  // Remote
  export function trackRemoteConnectionOpened() {
    track(TelemetryEvent.REMOTE_CONNECTION_OPENED, undefined, neutral)
  }

  // Auth
  export function trackAuthSuccess(provider: string, scope: Scope | null) {
    track(TelemetryEvent.AUTH_SUCCESS, { provider }, scope)
  }

  export function trackAuthLogout(provider: string, scope: Scope | null) {
    track(TelemetryEvent.AUTH_LOGOUT, { provider }, scope)
  }

  // Errors
  export function trackError(error: string, scope: Scope | null, context?: string) {
    track(TelemetryEvent.ERROR, { error, context }, scope)
  }

  /**
   * One bounded, PII-free client flow failure. Fire-and-forget: never throws,
   * and the existing consent gate (config, KILO_TELEMETRY_LEVEL=off, host
   * telemetry setting) drops it when telemetry is off.
   */
  export function trackClientFailure(input: ClientFailureInput, scope: Scope | null = neutral): boolean {
    try {
      if (!isEnabled()) return false
      const clean = sanitizeClientFailure(input, props.appVersion)
      if (!clean) return false
      return track(TelemetryEvent.CLIENT_FAILURE, clean, scope) === true
    } catch {
      return false
    }
  }

  // Feedback
  export interface FeedbackProperties extends Record<string, unknown> {
    providerID: string
    modelID: string
    variant?: string
    rating: "up" | "down" | "cleared"
    previousRating?: "up" | "down"
    sessionID?: string
    messageID?: string
    parentMessageID?: string
  }

  export function trackFeedback(props: FeedbackProperties, scope: Scope | null) {
    return track(TelemetryEvent.FEEDBACK_SUBMITTED, props, scope)
  }

  export async function shutdown(timeoutMs?: number): Promise<void> {
    await Client.shutdown(timeoutMs)
  }
}
