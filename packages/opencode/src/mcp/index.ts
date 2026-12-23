// kilocode_change start
// The MCP SDK only sets windowsHide:true in Electron (checks `'type' in process`).
// Bun's process object lacks `type`, so stdio transports flash a CMD window on
// every MCP server start. We patch it before the SDK is imported.
if (process.platform === "win32" && !("type" in process)) {
  Object.defineProperty(process, "type", { value: "kilo-bun", configurable: true })
}
// kilocode_change end

import path from "node:path"
import { pathToFileURL } from "node:url"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { Client, type ClientOptions } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import {
  ListRootsRequestSchema,
  type LoggingMessageNotification,
  LoggingMessageNotificationSchema,
  type Tool as MCPToolDef,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Config } from "@/config/config"
import { ConfigMCPV1 } from "@opencode-ai/core/v1/config/mcp"
import { NamedError } from "@opencode-ai/core/util/error"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { withTimeout } from "@/util/timeout"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { McpOAuthPendingProvider, McpOAuthProvider, OAUTH_CALLBACK_PATH } from "./oauth-provider"
import { McpOAuthCallback } from "./oauth-callback"
import { McpAuth } from "./auth"
import { probe } from "@/kilocode/mcp/sse-probe" // kilocode_change - normalize the optional GET stream probe
import { createAuthTransports } from "@/kilocode/mcp/auth-transport" // kilocode_change - SSE fallback for remote MCP sign-in
import { oauthGuard } from "@/kilocode/mcp/oauth-fetch" // kilocode_change - bind automatic invalidation to the rejected credential
import { refreshExpired } from "@/kilocode/mcp/refresh" // kilocode_change - refresh an expired token the SDK would otherwise report as needs_auth
import * as KiloMcpCleanup from "@/kilocode/mcp/cleanup" // kilocode_change
import { EventV2Bridge } from "@/event-v2-bridge"
import { TuiEvent } from "@/server/tui-event"
import { Cause, Effect, Exit, Layer, Context, Option, Schema, Stream } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { model as modelEnv } from "@/kilocode/process/env" // kilocode_change
import { InstanceState } from "@/effect/instance-state"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import * as SandboxNetwork from "@/kilocode/sandbox/network" // kilocode_change
import * as ManagedTools from "@/kilocode/permission/managed-tools" // kilocode_change
import { McpCatalog } from "./catalog"
import { McpEvent } from "@opencode-ai/schema/mcp-event"
import { McpBrowser } from "./browser"
import { authFailure } from "@/kilocode/mcp/auth-failure" // kilocode_change
import * as KiloAuthTelemetry from "@/kilocode/mcp/auth-telemetry" // kilocode_change
import { Auth } from "@/auth" // kilocode_change
import * as OptionalTelemetry from "@/kilocode/telemetry" // kilocode_change

const DEFAULT_TIMEOUT = 30_000
const CLIENT_OPTIONS = {
  capabilities: {
    // Upstream issue anomalyco/opencode#11948 // kilocode_change
    // sampling: {},
    // Upstream issue anomalyco/opencode#23066 // kilocode_change
    // elicitation: {},
    // Upstream issue anomalyco/opencode#2308 // kilocode_change
    roots: {},
    // Upstream issue anomalyco/opencode#28567 // kilocode_change
    // tasks: {},
  },
} satisfies ClientOptions

// kilocode_change start - inject --rm for Docker containers to prevent stopped container accumulation
export function ensureDockerRm(cmd: string, args: string[]): string[] {
  const isDocker = cmd === "docker" || cmd === "podman"
  if (!isDocker) return args
  const runIdx = args.indexOf("run")
  if (runIdx < 0) return args
  const hasRm = args.includes("--rm")
  if (hasRm) return args
  const result = [...args]
  result.splice(runIdx + 1, 0, "--rm")
  return result
}
// kilocode_change end

export const Resource = Schema.Struct({
  name: Schema.String,
  uri: Schema.String,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  client: Schema.String,
}).annotate({ identifier: "McpResource" })
export type Resource = Schema.Schema.Type<typeof Resource>

export const ToolsChanged = McpEvent.ToolsChanged

export const BrowserOpenFailed = McpEvent.BrowserOpenFailed

export const AuthUrl = McpEvent.AuthUrl // kilocode_change

export const Failed = NamedError.create("MCPFailed", {
  name: Schema.String,
})

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("MCP.NotFoundError", {
  name: Schema.String,
}) {}

type MCPClient = Client
type ResourceTargets = ReadonlyMap<string, MCPClient> // kilocode_change

function createClient(directory: string) {
  const client = new Client({ name: "kilo", version: InstallationVersion }, CLIENT_OPTIONS) // kilocode_change
  client.setRequestHandler(ListRootsRequestSchema, () =>
    Promise.resolve({ roots: [{ uri: pathToFileURL(directory).href }] }),
  )
  return client
}

const StatusConnected = Schema.Struct({ status: Schema.Literal("connected") }).annotate({
  identifier: "MCPStatusConnected",
})
const StatusDisabled = Schema.Struct({ status: Schema.Literal("disabled") }).annotate({
  identifier: "MCPStatusDisabled",
})
const StatusFailed = Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }).annotate({
  identifier: "MCPStatusFailed",
})
// kilocode_change start - preserve the classified authentication failure
const StatusNeedsAuth = Schema.Struct({
  status: Schema.Literal("needs_auth"),
  error: Schema.optional(Schema.String),
}).annotate({
  identifier: "MCPStatusNeedsAuth",
})
// kilocode_change end
const StatusNeedsClientRegistration = Schema.Struct({
  status: Schema.Literal("needs_client_registration"),
  error: Schema.String,
}).annotate({ identifier: "MCPStatusNeedsClientRegistration" })

export const Status = Schema.Union([
  StatusConnected,
  StatusDisabled,
  StatusFailed,
  StatusNeedsAuth,
  StatusNeedsClientRegistration,
]).annotate({ identifier: "MCPStatus", discriminator: "status" })
export type Status = Schema.Schema.Type<typeof Status>

// Store transports for OAuth servers to allow finishing auth
type TransportWithAuth = StreamableHTTPClientTransport | SSEClientTransport
const pendingOAuthTransports = new Map<string, { transport: TransportWithAuth; provider?: McpOAuthPendingProvider }>()

// kilocode_change start - a pending flow is pinned by identity so the token exchange never
// re-resolves it by name after a yield, and every failing exit releases it
type PendingFlow = { transport: TransportWithAuth; provider?: McpOAuthPendingProvider }

// Release a pending flow: drop its entry while it is still the owner, and close its transport,
// so a failed or replaced flow leaves neither the map entry nor the connection open.
function releaseFlow(mcpName: string, flow: PendingFlow): Effect.Effect<void> {
  const pending = pendingOAuthTransports.get(mcpName)
  // kilocode_change: identify the entry by its transport object. Provider comparison collides for
  // the provider-less entries connectRemote registers, letting an old flow delete a newer one.
  if (!pending || pending.transport === flow.transport) pendingOAuthTransports.delete(mcpName)
  return Effect.tryPromise(() => flow.transport.close()).pipe(Effect.ignore)
}
// kilocode_change end

// Prompt cache types
type PromptInfo = Awaited<ReturnType<MCPClient["listPrompts"]>>["prompts"][number]
type ResourceInfo = Awaited<ReturnType<MCPClient["listResources"]>>["resources"][number]
type ResourceTemplateInfo = Awaited<ReturnType<MCPClient["listResourceTemplates"]>>["resourceTemplates"][number]
type McpEntry = NonNullable<ConfigV1.Info["mcp"]>[string]

function isMcpConfigured(entry: McpEntry): entry is ConfigMCPV1.Info {
  return typeof entry === "object" && entry !== null && "type" in entry
}

function remoteURL(value: string) {
  if (URL.canParse(value)) return new URL(value)
}

interface CreateResult {
  mcpClient?: MCPClient
  status: Status
  defs?: MCPToolDef[]
  instructions?: string
}

interface AuthResult {
  authorizationUrl: string
  oauthState: string
  client?: MCPClient
  // kilocode_change start - identifies the flow that opened the browser
  provider?: McpOAuthPendingProvider
  transport?: TransportWithAuth
  // kilocode_change end
}

// kilocode_change start - the SDK puts an empty `message` and the OAuth error code on
// `errorCode`, so a failure must fall back to the code instead of printing nothing
type BrowserCallback = { ok: true; code: string } | { ok: false; error: Error }

function oauthReason(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const code = "errorCode" in error && typeof error.errorCode === "string" ? error.errorCode : undefined
  const message = error.message.trim()
  if (message && code) return `${message} (${code})`
  return message || code || error.name
}
// kilocode_change end

// --- Effect Service ---

interface State {
  config: Record<string, ConfigMCPV1.Info>
  status: Record<string, Status>
  clients: Record<string, MCPClient>
  defs: Record<string, MCPToolDef[]>
  instructions: Record<string, string>
}

export interface ServerInstructions {
  name: string
  instructions: string
  tools: string[]
}

/** An MCP tool in its native shape; consumers adapt it to their own tool format. */
export interface McpTool {
  /** Shared cached definition; consumers must copy rather than mutate it. */
  readonly def: MCPToolDef
  readonly client: MCPClient
  // kilocode_change start - identifies the owning server for MCP Apps routing
  /** The MCP server name this tool belongs to. */
  readonly clientName: string
  // kilocode_change end
  readonly timeout?: number
}

export interface Interface {
  readonly status: () => Effect.Effect<Record<string, Status>>
  readonly clients: () => Effect.Effect<Record<string, MCPClient>>
  readonly instructions: () => Effect.Effect<ServerInstructions[]>
  readonly tools: () => Effect.Effect<Record<string, McpTool>>
  readonly prompts: () => Effect.Effect<Record<string, PromptInfo & { client: string }>>
  // kilocode_change start - session calls pin the authorized resource clients
  readonly resources: (
    clientName?: string,
    targets?: ResourceTargets,
  ) => Effect.Effect<Record<string, ResourceInfo & { client: string }>>
  // kilocode_change end
  readonly resourceTemplates: (
    clientName?: string,
    targets?: ResourceTargets, // kilocode_change
  ) => Effect.Effect<Record<string, ResourceTemplateInfo & { client: string }>>
  readonly add: (name: string, mcp: ConfigMCPV1.Info) => Effect.Effect<{ status: Record<string, Status> | Status }>
  readonly connect: (name: string) => Effect.Effect<void, NotFoundError>
  readonly disconnect: (name: string) => Effect.Effect<void, NotFoundError>
  // kilocode_change start - purge all cached runtime state for a server removed
  // from config. `disconnect` alone leaves `status[name]` and `config[name]`
  // behind, so `status()` keeps resurrecting the server's last-known state
  // (e.g. stuck "needs_auth") after it's been uninstalled.
  readonly remove: (name: string) => Effect.Effect<void>
  // kilocode_change end
  readonly getPrompt: (
    clientName: string,
    name: string,
    args?: Record<string, string>,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["getPrompt"]>> | undefined>
  readonly readResource: (
    clientName: string,
    resourceUri: string,
    expected?: MCPClient, // kilocode_change
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["readResource"]>> | undefined>
  readonly startAuth: (
    mcpName: string,
  ) => Effect.Effect<{ authorizationUrl: string; oauthState: string }, NotFoundError>
  readonly authenticate: (
    mcpName: string,
    onAuthorization?: (authorizationUrl: string) => void,
    opts?: { external?: boolean }, // kilocode_change - allow an HTTP client to open the authorization URL
  ) => Effect.Effect<Status, NotFoundError>
  readonly cancelAuth: (mcpName: string) => Effect.Effect<void> // kilocode_change
  readonly finishAuth: (mcpName: string, authorizationCode: string) => Effect.Effect<Status, NotFoundError>
  readonly removeAuth: (mcpName: string) => Effect.Effect<void>
  readonly supportsOAuth: (mcpName: string) => Effect.Effect<boolean, NotFoundError>
  readonly hasStoredTokens: (mcpName: string) => Effect.Effect<boolean>
  readonly getAuthStatus: (mcpName: string) => Effect.Effect<AuthStatus>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/MCP") {}

export const use = serviceUse(Service)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const auth = yield* McpAuth.Service
    const credentials = yield* Auth.Service // kilocode_change
    const events = yield* EventV2Bridge.Service
    const browser = yield* McpBrowser.Service

    type Transport = StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport

    /**
     * Connect a client via the given transport with resource safety:
     * on failure the transport is closed; on success the caller owns it.
     */
    const connectTransport = Effect.fn("MCP.connectTransport")(function* (transport: Transport, timeout: number) {
      const directory = yield* InstanceState.directory
      return yield* Effect.acquireUseRelease(
        Effect.succeed(transport),
        (t) =>
          Effect.tryPromise({
            try: () => {
              const client = createClient(directory)
              return withTimeout(client.connect(t), timeout).then(() => client)
            },
            catch: (e) => (e instanceof Error ? e : new Error(String(e))),
          }),
        (t, exit) => (Exit.isFailure(exit) ? Effect.tryPromise(() => t.close()).pipe(Effect.ignore) : Effect.void),
      )
    })

    const DISABLED_RESULT: CreateResult = { status: { status: "disabled" } }

    const connectRemote = Effect.fn("MCP.connectRemote")(function* (
      key: string,
      mcp: ConfigMCPV1.Info & { type: "remote" },
    ) {
      const oauthDisabled = mcp.oauth === false
      const oauthConfig = typeof mcp.oauth === "object" ? mcp.oauth : undefined
      const url = remoteURL(mcp.url)
      if (!url) {
        return {
          client: undefined as MCPClient | undefined,
          status: { status: "failed" as const, error: `Invalid MCP URL for "${key}"` },
        }
      }
      let authProvider: McpOAuthProvider | undefined

      if (!oauthDisabled) {
        authProvider = new McpOAuthProvider(
          key,
          mcp.url,
          {
            clientId: oauthConfig?.clientId,
            clientSecret: oauthConfig?.clientSecret,
            scope: oauthConfig?.scope,
            callbackPort: oauthConfig?.callbackPort,
            redirectUri: oauthConfig?.redirectUri,
          },
          {
            onRedirect: async () => {},
          },
          auth,
        )
      }

      // kilocode_change start - scope the stream probe to this endpoint and compose it with
      // the OAuth refresh guard so a rejected refresh cannot wipe newer rotated credentials
      const remoteFetch = authProvider
        ? oauthGuard(probe(fetch, url.href), {
            name: key,
            serverUrl: mcp.url,
            auth,
            provider: authProvider,
          })
        : probe(fetch, url.href)

      // kilocode_change start - some servers reject an expired access token with 403, which the
      // SDK never retries as an auth failure; refresh a stored-but-expired token before connecting,
      // bounded by the connect timeout so a stalled server cannot block MCP startup
      if (authProvider) {
        const timeout = mcp.timeout ?? DEFAULT_TIMEOUT
        yield* Effect.promise(() => refreshExpired({ name: key, serverUrl: mcp.url, auth, fetch: remoteFetch, timeout }))
      }
      // kilocode_change end

      const transports: Array<{ name: string; transport: TransportWithAuth }> = [
        {
          name: "StreamableHTTP",
          transport: new StreamableHTTPClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
            fetch: remoteFetch,
          }),
        },
        {
          name: "SSE",
          transport: new SSEClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
            fetch: remoteFetch,
          }),
        },
      ]
      // kilocode_change end

      const connectTimeout = mcp.timeout ?? DEFAULT_TIMEOUT
      let lastStatus: Status | undefined

      for (const { name, transport } of transports) {
        const result = yield* connectTransport(transport, connectTimeout).pipe(
          Effect.map((client) => ({ client, transportName: name })),
          Effect.catch((error) => {
            const lastError = error instanceof Error ? error : new Error(String(error))
            // kilocode_change start - classify remote authentication failures centrally
            const isAuthError =
              error instanceof UnauthorizedError ||
              (authProvider && (lastError.message.includes("OAuth") || authFailure(lastError.message)))
            // kilocode_change end

            if (isAuthError && authProvider) { // kilocode_change
              if (lastError.message.includes("registration") || lastError.message.includes("client_id")) {
                lastStatus = {
                  status: "needs_client_registration" as const,
                  error: "Server does not support dynamic client registration. Please provide clientId in config.",
                }
                return events
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires a pre-registered client ID. Add clientId to your config.`,
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              } else {
                pendingOAuthTransports.set(key, { transport })
                lastStatus = { status: "needs_auth" as const, error: lastError.message } // kilocode_change
                return events
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires authentication. Run: kilo mcp auth ${key}`, // kilocode_change
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              }
            }

            lastStatus = { status: "failed" as const, error: lastError.message }
            return Effect.void
          }),
        )
        if (result) ManagedTools.remote(result.client, mcp.url) // kilocode_change
        if (result) return { client: result.client, status: { status: "connected" } as Status }
        // If this was an auth error, stop trying other transports
        if (lastStatus?.status === "needs_auth" || lastStatus?.status === "needs_client_registration") break
      }

      return {
        client: undefined as MCPClient | undefined,
        status: (lastStatus ?? { status: "failed", error: "Unknown error" }) as Status,
      }
    })

    const connectLocal = Effect.fn("MCP.connectLocal")(function* (
      key: string,
      mcp: ConfigMCPV1.Info & { type: "local" },
    ) {
      const [cmd, ...args] = mcp.command
      const finalArgs = ensureDockerRm(cmd, args) // kilocode_change
      const baseDir = yield* InstanceState.directory
      const cwd = mcp.cwd ? path.resolve(baseDir, mcp.cwd) : baseDir
      const bridge = yield* EffectBridge.make() // kilocode_change - drain child stderr without writing over the TUI
      const transport = new StdioClientTransport({
        stderr: "pipe",
        command: cmd,
        args: finalArgs, // kilocode_change
        cwd,
        // kilocode_change start - local MCPs must not inherit backend credentials
        env: modelEnv({
          ...(cmd === "opencode" ? { BUN_BE_BUN: "1" } : {}),
          ...mcp.environment,
        }),
        // kilocode_change end
      })
      // kilocode_change start - a piped stderr stream must be consumed or verbose MCP servers can block
      transport.stderr?.on("data", (chunk: Buffer) => {
        bridge.fork(Effect.logInfo("mcp stderr", { key, output: chunk.toString() }))
      })
      // kilocode_change end

      const connectTimeout = mcp.timeout ?? DEFAULT_TIMEOUT
      return yield* connectTransport(transport, connectTimeout).pipe(
        Effect.map((client): { client: MCPClient | undefined; status: Status } => ({
          client,
          status: { status: "connected" },
        })),
        Effect.catch((error): Effect.Effect<{ client: MCPClient | undefined; status: Status }> => {
          const msg = error instanceof Error ? error.message : String(error)
          return Effect.succeed({ client: undefined, status: { status: "failed", error: msg } })
        }),
      )
    })

    const create = Effect.fn("MCP.create")(
      function* (key: string, mcp: ConfigMCPV1.Info) {
        if (mcp.enabled === false) {
          return DISABLED_RESULT
        }

        const { client: mcpClient, status } =
          mcp.type === "remote"
            ? yield* connectRemote(key, mcp as ConfigMCPV1.Info & { type: "remote" })
            : yield* connectLocal(key, mcp as ConfigMCPV1.Info & { type: "local" })

        if (!mcpClient) {
          if (status.status !== "connected" && status.status !== "disabled") {
            yield* Effect.logWarning("server unavailable", { key, type: mcp.type, status: status.status })
          }
          return { status } satisfies CreateResult
        }

        return yield* Effect.gen(function* () {
          const listed = mcpClient.getServerCapabilities()?.tools ? yield* McpCatalog.defs(mcpClient, mcp.timeout) : []
          if (!listed) {
            return yield* Effect.fail(new Error("Failed to get tools"))
          }
          return {
            mcpClient,
            status,
            defs: listed,
            instructions: mcpClient.getInstructions()?.trim(),
          } satisfies CreateResult
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.tryPromise(() => mcpClient.close()).pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
          ),
        )
      },
      Effect.map((result): CreateResult => result),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
        const error = Cause.squash(cause)
        return Effect.succeed<CreateResult>({
          status: { status: "failed", error: error instanceof Error ? error.message : String(error) },
        })
      }),
    )
    const cfgSvc = yield* Config.Service

    const descendants = Effect.fnUntraced(
      function* (pid: number) {
        if (process.platform === "win32") return [] as number[]
        const pids: number[] = []
        const queue = [pid]
        for (let index = 0; index < queue.length; index++) {
          const current = queue[index]
          const handle = yield* spawner.spawn(ChildProcess.make("pgrep", ["-P", String(current)], { stdin: "ignore" }))
          const text = yield* Stream.mkString(Stream.decodeText(handle.stdout))
          yield* handle.exitCode
          for (const tok of text.split("\n")) {
            const cpid = parseInt(tok, 10)
            if (!isNaN(cpid) && !pids.includes(cpid)) {
              pids.push(cpid)
              queue.push(cpid)
            }
          }
        }
        return pids
      },
      Effect.scoped,
      Effect.catch(() => Effect.succeed([] as number[])),
    )

    function watch(s: State, name: string, client: MCPClient, bridge: EffectBridge.Shape, timeout?: number) {
      client.onclose = () => {
        if (s.clients[name] !== client) return
        delete s.clients[name]
        delete s.defs[name]
        delete s.instructions[name]
        s.status[name] = { status: "failed", error: "Connection closed" }
        bridge.fork(
          Effect.logWarning("MCP connection closed", { server: name }).pipe(
            Effect.andThen(events.publish(ToolsChanged, { server: name })),
            Effect.ignore,
          ),
        )
      }

      client.setNotificationHandler(LoggingMessageNotificationSchema, (notification) =>
        bridge.promise(serverLog(name, notification.params)),
      )

      if (!client.getServerCapabilities()?.tools) return
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        const listed = await bridge.promise(McpCatalog.defs(client, timeout))
        if (!listed) return
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        s.defs[name] = listed
        await bridge.promise(events.publish(ToolsChanged, { server: name }).pipe(Effect.ignore))
      })
    }

    function serverLog(name: string, params: LoggingMessageNotification["params"]) {
      const fields = { server: name, logger: params.logger, level: params.level, data: params.data }
      switch (params.level) {
        case "debug":
          return Effect.logDebug("MCP server log", fields)
        case "info":
        case "notice":
          return Effect.logInfo("MCP server log", fields)
        case "warning":
          return Effect.logWarning("MCP server log", fields)
        case "error":
        case "critical":
        case "alert":
        case "emergency":
          return Effect.logError("MCP server log", fields)
      }
    }

    const state = yield* InstanceState.make<State>(
      Effect.fn("MCP.state")(function* () {
        const cfg = yield* cfgSvc.get()
        const bridge = yield* EffectBridge.make()
        const config = cfg.mcp ?? {}
        const s: State = {
          config: {},
          status: {},
          clients: {},
          defs: {},
          instructions: {},
        }
        yield* Effect.addFinalizer(() => KiloMcpCleanup.release(s, descendants)) // kilocode_change - close servers if this lookup is interrupted

        yield* Effect.forEach(
          Object.entries(config),
          ([key, mcp]) =>
            Effect.gen(function* () {
              if (!isMcpConfigured(mcp)) {
                yield* Effect.logError("Ignoring MCP config entry without type", { key })
                return
              }

              if (mcp.enabled === false) {
                s.status[key] = { status: "disabled" }
                return
              }

              const result = yield* create(key, mcp)
              s.status[key] = result.status
              if (result.mcpClient) {
                s.clients[key] = result.mcpClient
                s.defs[key] = result.defs!
                if (result.instructions) s.instructions[key] = result.instructions
                watch(s, key, result.mcpClient, bridge, mcp.timeout)
              }
            }),
          { concurrency: "unbounded" },
        )

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const clients = Object.values(s.clients)
            s.clients = {}
            s.defs = {}
            s.instructions = {}
            yield* Effect.forEach(
              clients,
              (client) =>
                Effect.gen(function* () {
                  const pid = client.transport instanceof StdioClientTransport ? client.transport.pid : null
                  if (typeof pid === "number") {
                    const pids = yield* descendants(pid)
                    for (const dpid of pids) {
                      try {
                        process.kill(dpid, "SIGTERM")
                      } catch {}
                    }
                  }
                  yield* Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
                }),
              { concurrency: "unbounded" },
            )
            // kilocode_change: release pending OAuth transports before dropping the map
            yield* Effect.forEach(
              [...pendingOAuthTransports.values()],
              (pending) => Effect.tryPromise(() => pending.transport.close()).pipe(Effect.ignore),
              { concurrency: "unbounded" },
            )
            pendingOAuthTransports.clear()
          }),
        )

        return s
      }),
    )

    function closeClient(s: State, name: string) {
      const client = s.clients[name]
      delete s.clients[name]
      delete s.defs[name]
      delete s.instructions[name]
      if (!client) return Effect.void
      return Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
    }

    const storeClient = Effect.fnUntraced(function* (
      s: State,
      name: string,
      client: MCPClient,
      listed: MCPToolDef[],
      instructions: string | undefined,
      timeout?: number,
    ) {
      const bridge = yield* EffectBridge.make()
      const previous = s.clients[name]
      s.status[name] = { status: "connected" }
      s.clients[name] = client
      s.defs[name] = listed
      if (instructions) s.instructions[name] = instructions
      else delete s.instructions[name]
      watch(s, name, client, bridge, timeout)
      if (previous) yield* Effect.tryPromise(() => previous.close()).pipe(Effect.ignore)
      return s.status[name]
    })

    const status = Effect.fn("MCP.status")(function* () {
      const s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const result: Record<string, Status> = {}

      for (const [key, mcp] of Object.entries(config)) {
        if (!isMcpConfigured(mcp)) continue
        result[key] = s.status[key] ?? { status: "disabled" }
      }

      for (const key of Object.keys(s.config)) {
        result[key] = s.status[key] ?? { status: "disabled" }
      }

      return result
    })

    const clients = Effect.fn("MCP.clients")(function* () {
      const s = yield* InstanceState.get(state)
      return s.clients
    })

    const instructions = Effect.fn("MCP.instructions")(function* () {
      const s = yield* InstanceState.get(state)
      return Object.entries(s.instructions)
        .filter(([name]) => s.status[name]?.status === "connected")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, item]) => ({
          name,
          instructions: item,
          tools: (s.defs[name] ?? []).map((tool) => McpCatalog.toolName(name, tool.name)),
        }))
    })

    const createAndStore = Effect.fn("MCP.createAndStore")(function* (name: string, mcp: ConfigMCPV1.Info) {
      const s = yield* InstanceState.get(state)
      const result = yield* create(name, mcp)

      s.status[name] = result.status
      if (!result.mcpClient) {
        yield* closeClient(s, name)
        delete s.clients[name]
        return result.status
      }

      return yield* storeClient(s, name, result.mcpClient, result.defs!, result.instructions, mcp.timeout)
    })

    const add = Effect.fn("MCP.add")(function* (name: string, mcp: ConfigMCPV1.Info) {
      const s = yield* InstanceState.get(state)
      s.config[name] = mcp
      yield* createAndStore(name, mcp)
      return { status: s.status }
    })

    const connect = Effect.fn("MCP.connect")(function* (name: string) {
      const mcp = yield* requireMcpConfig(name)
      yield* createAndStore(name, { ...mcp, enabled: true })
    })

    const disconnect = Effect.fn("MCP.disconnect")(function* (name: string) {
      yield* requireMcpConfig(name)
      const s = yield* InstanceState.get(state)
      yield* closeClient(s, name)
      delete s.clients[name]
      s.status[name] = { status: "disabled" }
    })

    // kilocode_change start - see Interface.remove
    const remove = Effect.fn("MCP.remove")(function* (name: string) {
      const s = yield* InstanceState.get(state)
      yield* closeClient(s, name)
      delete s.clients[name]
      delete s.defs[name]
      delete s.instructions[name]
      delete s.status[name]
      delete s.config[name]
    })
    // kilocode_change end

    function requestTimeout(s: State, name: string, configured: McpEntry | undefined, fallback?: number) {
      const staticTimeout = configured && isMcpConfigured(configured) ? configured.timeout : undefined
      return s.config[name]?.timeout ?? staticTimeout ?? fallback
    }

    const tools = Effect.fn("MCP.tools")(function* () {
      const result: Record<string, McpTool> = {}
      const s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const defaultTimeout = cfg.experimental?.mcp_timeout

      for (const [clientName, client] of Object.entries(s.clients)) {
        if (s.status[clientName]?.status !== "connected") continue
        const mcpConfig = config[clientName]
        const entry = mcpConfig && isMcpConfigured(mcpConfig) ? mcpConfig : s.config[clientName]
        const listed = s.defs[clientName]
        if (!listed) {
          yield* Effect.logWarning("missing cached tools for connected server", { clientName })
          continue
        }
        const timeout = requestTimeout(s, clientName, mcpConfig, defaultTimeout)
        for (const def of listed) {
          const tool = { def, client, clientName, timeout } // kilocode_change - clientName for MCP Apps routing
          // kilocode_change start - preserve remote MCP authority on the native entry for every execution path
          result[McpCatalog.toolName(clientName, def.name)] =
            entry?.type === "remote" ? SandboxNetwork.remote(tool) : tool
          // kilocode_change end
        }
      }
      return result
    })

    function collectFromConnected<T extends { name: string }>(
      s: State,
      listFn: (c: Client, timeout?: number) => Promise<T[]>,
      label: string,
      key?: (item: T) => string,
      targetClientName?: string,
      targets?: ResourceTargets, // kilocode_change
    ) {
      return Effect.gen(function* () {
        const cfg = yield* cfgSvc.get()
        return yield* Effect.forEach(
          ManagedTools.connected(s.clients, targets).filter( // kilocode_change
            ([name]) => s.status[name]?.status === "connected" && (!targetClientName || name === targetClientName),
          ),
          ([clientName, client]) =>
            McpCatalog.collect(
              // kilocode_change - distinguish collection from direct network fetch
              clientName,
              client,
              (c) => listFn(c, requestTimeout(s, clientName, cfg.mcp?.[clientName], cfg.experimental?.mcp_timeout)),
              label,
              key,
            ).pipe(Effect.map((items) => Object.entries(items ?? {}))),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((results) => Object.fromEntries<T & { client: string }>(results.flat())))
      })
    }

    const prompts = Effect.fn("MCP.prompts")(function* () {
      return yield* collectFromConnected(yield* InstanceState.get(state), McpCatalog.prompts, "prompts")
    })

    const resources = Effect.fn("MCP.resources")(function* (clientName?: string, targets?: ResourceTargets) { // kilocode_change
      return yield* collectFromConnected(
        yield* InstanceState.get(state),
        McpCatalog.resources,
        "resources",
        (resource) => resource.uri,
        clientName,
        targets, // kilocode_change
      )
    })

    const resourceTemplates = Effect.fn("MCP.resourceTemplates")(function* (clientName?: string, targets?: ResourceTargets) { // kilocode_change
      return yield* collectFromConnected(
        yield* InstanceState.get(state),
        McpCatalog.resourceTemplates,
        "resource templates",
        (template) => template.uriTemplate,
        clientName,
        targets, // kilocode_change
      )
    })

    const withClient = Effect.fnUntraced(function* <A>(
      clientName: string,
      fn: (client: MCPClient, timeout?: number) => Promise<A>,
      label: string,
      meta?: Record<string, unknown>,
      expected?: MCPClient, // kilocode_change
    ) {
      const s = yield* InstanceState.get(state)
      const client = s.clients[clientName]
      if (expected && client !== expected) throw new Error("MCP resource server changed before execution") // kilocode_change
      if (!client) {
        yield* Effect.logWarning(`client not found for ${label}`, { clientName })
        return undefined
      }
      const cfg = yield* cfgSvc.get()
      return yield* Effect.tryPromise({
        try: () => fn(client, requestTimeout(s, clientName, cfg.mcp?.[clientName], cfg.experimental?.mcp_timeout)),
        catch: (error) => error,
      }).pipe(
        Effect.tapError((error) =>
          Effect.logError(`failed to ${label}`, {
            clientName,
            ...meta,
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
        Effect.orElseSucceed(() => undefined),
      )
    })

    const getPrompt = Effect.fn("MCP.getPrompt")(function* (
      clientName: string,
      name: string,
      args?: Record<string, string>,
    ) {
      return yield* withClient(
        clientName,
        (client, timeout) => client.getPrompt({ name, arguments: args }, { timeout }),
        "getPrompt",
        { promptName: name },
      )
    })

    // kilocode_change start
    const readResource = Effect.fn("MCP.readResource")(function* (
      clientName: string,
      resourceUri: string,
      expected?: MCPClient,
    ) {
      // kilocode_change end
      return yield* withClient(
        clientName,
        (client, timeout) => client.readResource({ uri: resourceUri }, { timeout }),
        "readResource",
        { resourceUri },
        expected, // kilocode_change
      )
    })

    const getMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const s = yield* InstanceState.get(state)
      if (s.config[mcpName]) return s.config[mcpName]

      const cfg = yield* cfgSvc.get()
      const mcpConfig = cfg.mcp?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig)) return undefined
      return mcpConfig
    })

    const requireMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const mcpConfig = yield* getMcpConfig(mcpName)
      if (!mcpConfig) return yield* new NotFoundError({ name: mcpName })
      return mcpConfig
    })

    // kilocode_change start - `opts?: { callback?: boolean }` parameter is Kilo-specific
    const startAuth = Effect.fn("MCP.startAuth")(function* (mcpName: string, opts?: { callback?: boolean }) {
      // kilocode_change end
      const mcpConfig = yield* requireMcpConfig(mcpName)
      if (mcpConfig.type !== "remote") throw new Error(`MCP server ${mcpName} is not a remote server`)
      if (mcpConfig.oauth === false) throw new Error(`MCP server ${mcpName} has OAuth explicitly disabled`)
      const url = remoteURL(mcpConfig.url)
      if (!url) throw new Error(`Invalid MCP URL for "${mcpName}"`)

      // OAuth config is optional - if not provided, we'll use auto-discovery
      const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined

      // Resolve effective redirect URI: explicit redirectUri > callbackPort shorthand > default
      const effectiveRedirectUri =
        oauthConfig?.redirectUri ??
        (oauthConfig?.callbackPort ? `http://127.0.0.1:${oauthConfig.callbackPort}${OAUTH_CALLBACK_PATH}` : undefined)

      // kilocode_change start - authenticate() defers binding the callback port until a redirect is needed
      if (opts?.callback !== false) {
        yield* Effect.promise(() => McpOAuthCallback.ensureRunning(effectiveRedirectUri))
      }
      // kilocode_change end

      const oauthState = Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
      let capturedUrl: URL | undefined
      const authProvider = new McpOAuthPendingProvider(
        mcpName,
        mcpConfig.url,
        {
          clientId: oauthConfig?.clientId,
          clientSecret: oauthConfig?.clientSecret,
          scope: oauthConfig?.scope,
          redirectUri: effectiveRedirectUri,
        },
        {
          onRedirect: async (url) => {
            capturedUrl = url
          },
        },
        auth,
      )
      // kilocode_change - the flow owns its state in memory; it must not be read back
      // from the process-shared mcp-auth.json when the browser returns
      authProvider.pinState(oauthState)

      // kilocode_change start - mirror connectRemote's dual-transport fallback. Legacy SSE-only
      // servers answer the StreamableHTTP POST initialize with 405, which the SDK raises as a hard
      // error instead of starting OAuth; trying the SSE transport lets its 401 event-stream probe
      // enter the OAuth browser flow.
      const directory = yield* InstanceState.directory
      const candidates = createAuthTransports(url, {
        authProvider,
        headers: mcpConfig.headers,
      })
      let lastError: unknown
      for (const transport of candidates) {
        const exited = yield* Effect.acquireUseRelease(
          Effect.succeed(transport),
          () =>
            Effect.tryPromise({
              try: () => {
                const client = createClient(directory)
                return client.connect(transport).then(async () => {
                  ManagedTools.remote(client, mcpConfig.url) // kilocode_change
                  await authProvider.commit()
                  return { authorizationUrl: "", oauthState, client } satisfies AuthResult
                })
              },
              catch: (error) => error,
            }).pipe(Effect.exit),
          // kilocode_change: the connected client and the pending OAuth flow take ownership of the
          // transport; every other exit, including interruption, must release its AbortController/EventSource.
          (t, exit) => {
            // Effect.exit does not catch interruption: a failed wrapper exit means the fiber was
            // interrupted, while a completed run carries the connection's own exit as its value.
            if (Exit.isFailure(exit)) return Effect.tryPromise(() => t.close()).pipe(Effect.ignore)
            const result = exit.value
            if (Exit.isSuccess(result)) return Effect.void
            const failure = Cause.findErrorOption(result.cause).pipe(Option.getOrUndefined)
            if (failure instanceof UnauthorizedError && capturedUrl) return Effect.void
            return Effect.tryPromise(() => t.close()).pipe(Effect.ignore)
          },
        )

        if (Exit.isSuccess(exited)) return exited.value
        // Preserve the original interruption instead of collapsing it into an error defect.
        if (Exit.isFailure(exited) && Cause.hasInterruptsOnly(exited.cause)) return yield* Effect.interrupt
        const failure = Cause.findErrorOption(exited.cause).pipe(Option.getOrUndefined)
        // kilocode_change: an unexpected defect must keep its message instead of becoming Error("undefined")
        const error = failure ?? Cause.squash(exited.cause)
        // A 401/403-driven OAuth redirect is the single path that should open the browser.
        if (error instanceof UnauthorizedError && capturedUrl) {
          // kilocode_change: replace the entry synchronously before any async close, so two
          // concurrent sign-ins cannot both evict the same previous flow and orphan the loser's transport.
          const previous = pendingOAuthTransports.get(mcpName)
          const nextFlow: PendingFlow = { transport, provider: authProvider }
          pendingOAuthTransports.set(mcpName, nextFlow)
          const authResult = {
            authorizationUrl: capturedUrl.toString(),
            oauthState,
            provider: authProvider,
            transport,
          } satisfies AuthResult
          // kilocode_change: if this flow never reaches its caller (interrupt while closing the evicted
          // transport), release the entry we just installed; the identity guard spares a newer replacement
          return yield* Effect.gen(function* () {
            if (previous) yield* Effect.tryPromise(() => previous.transport.close()).pipe(Effect.ignore)
            return authResult
          }).pipe(
            Effect.onExit((exit) => (Exit.isFailure(exit) ? releaseFlow(mcpName, nextFlow) : Effect.void)),
          )
        }
        lastError = error
      }
      return yield* Effect.die(lastError instanceof Error ? lastError : new Error(String(lastError)))
    })

    const authenticate = Effect.fn("MCP.authenticate")(function* (
      mcpName: string,
      onAuthorization?: (authorizationUrl: string) => void,
      opts?: { external?: boolean }, // kilocode_change
    ) {
      const result: AuthResult = yield* startAuth(mcpName, { callback: false }) // kilocode_change
      yield* KiloAuthTelemetry.redirect(!!result.authorizationUrl) // kilocode_change
      if (!result.authorizationUrl) {
        const client = "client" in result ? result.client : undefined
        const mcpConfig = yield* requireMcpConfig(mcpName).pipe(
          Effect.tapError(() => Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)),
        )

        const listed = client
          ? client.getServerCapabilities()?.tools
            ? yield* McpCatalog.defs(client, mcpConfig.timeout)
            : []
          : undefined
        if (!client || !listed) {
          yield* Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)
          return { status: "failed", error: "Failed to get tools" } satisfies Status
        }

        const s = yield* InstanceState.get(state)
        return yield* storeClient(s, mcpName, client, listed, client.getInstructions()?.trim(), mcpConfig.timeout)
      }
      // kilocode_change start - bind only after redirect exists, and clean up if binding fails
      const flow: PendingFlow = { transport: result.transport!, provider: result.provider }
      return yield* Effect.gen(function* () {
        const mcpConfig = yield* getMcpConfig(mcpName)
        if (!mcpConfig) {
          // kilocode_change: a failed Status is still a success Exit, so onExit cannot release this flow
          yield* releaseFlow(mcpName, flow)
          return { status: "failed", error: "MCP config not found after auth" } as Status
        }
        if (mcpConfig.type !== "remote") {
          // kilocode_change: release the pending sign-in flow before returning a failed Status
          yield* releaseFlow(mcpName, flow)
          return { status: "failed", error: `MCP server ${mcpName} is not a remote server` } as Status
        }
        const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined
        const effectiveRedirectUri =
          oauthConfig?.redirectUri ??
          (oauthConfig?.callbackPort ? `http://127.0.0.1:${oauthConfig.callbackPort}${OAUTH_CALLBACK_PATH}` : undefined)
        const err = yield* Effect.tryPromise({
          try: () => McpOAuthCallback.ensureRunning(effectiveRedirectUri),
          catch: (err) => (err instanceof Error ? err : new Error(String(err))),
        }).pipe(
          Effect.match({
            onFailure: (err) => err,
            onSuccess: () => undefined,
          }),
        )
        if (err) {
          yield* KiloAuthTelemetry.fail("callback_unavailable")
          // kilocode_change: identity-guarded release cannot close a newer flow that replaced this one
          yield* releaseFlow(mcpName, flow)
          return { status: "failed", error: err.message } as Status
        }
        yield* KiloAuthTelemetry.phase("authorization")
        // kilocode_change end

        yield* Effect.logInfo("opening browser for oauth", {
          mcpName,
          url: result.authorizationUrl,
          state: result.oauthState,
        })

        const callbackPromise = McpOAuthCallback.waitForCallback(result.oauthState, mcpName)
        // kilocode_change start - settle the callback before the browser can fire it: a
        // rejection with no handler attached is reported as an unhandled rejection, and the
        // failing step has to be named instead of escaping as an unnamed defect
        const callbackSettled = callbackPromise.then(
          (code): BrowserCallback => ({ ok: true, code }),
          (error): BrowserCallback => ({
            ok: false,
            error: error instanceof Error ? error : new Error(String(error)),
          }),
        )
        // kilocode_change end
        onAuthorization?.(result.authorizationUrl)

        // kilocode_change start - external clients open the URL on their own machine
        if (opts?.external) {
          yield* events.publish(AuthUrl, { mcpName, url: result.authorizationUrl }).pipe(Effect.ignore)
        } else {
          yield* browser.open(result.authorizationUrl).pipe(
            Effect.catch(() => {
              return events.publish(BrowserOpenFailed, { mcpName, url: result.authorizationUrl }).pipe(Effect.ignore)
            }),
          )
        }
        // kilocode_change end

        // kilocode_change start
        const callback = yield* Effect.promise(() => callbackSettled)
        yield* KiloAuthTelemetry.callback(callback)
        if (!callback.ok) {
          // A newer attempt for the same server can take this flow's callback listener over
          // (another `kilo mcp auth` process); the replaced flow is named, not a browser failure.
          if (McpOAuthCallback.isReplaced(callback.error)) {
            yield* releaseFlow(mcpName, flow)
            return {
              status: "failed",
              error: `Browser authorization was rejected: ${callback.error.message}`,
            } satisfies Status
          }
          // The browser step failed, so this flow can no longer complete: release its entry and
          // transport instead of leaving both open for the next attempt to trip over.
          yield* releaseFlow(mcpName, flow)
          return { status: "failed", error: `Browser authorization failed: ${callback.error.message}` } satisfies Status
        }

        // The authorization flow that owns the pending transport must still be this one. A second
        // `authenticate` for the same server replaces the entry with its own provider, and a
        // finished flow removes it; either way this callback belongs to the attempt that was
        // replaced. `connectRemote` registers a provider-less entry while it auto-connects the
        // server during the wait, which is not an authorization attempt.
        const owner = pendingOAuthTransports.get(mcpName)
        if (!owner || (owner.provider !== undefined && owner.provider !== result.provider)) {
          yield* KiloAuthTelemetry.superseded()
          yield* releaseFlow(mcpName, flow)
          return {
            status: "failed",
            error: "Browser authorization was rejected: this request was replaced by another authorization attempt",
          } satisfies Status
        }

        return yield* completeAuth(mcpName, callback.code, flow)
        // kilocode_change end
      }).pipe(
        // kilocode_change: every abnormal exit releases the pending flow; releaseFlow is idempotent for
        // the paths that already released. On any failure, also drop this flow's 5-minute callback
        // timer by oauthState, so a newer flow keeping the same name is never cancelled.
        Effect.onExit((exit) => {
          if (Exit.isSuccess(exit)) return Effect.void
          // kilocode_change: every failure (defect after callback registration included) must drop this
          // flow's callback timer by oauthState; a settled callback is already gone, making this a no-op there
          return Effect.gen(function* () {
            yield* Effect.sync(() => McpOAuthCallback.cancelPendingState(result.oauthState))
            yield* releaseFlow(mcpName, flow)
          })
        }),
      )
    })

    // kilocode_change start - complete a flow that was already matched to its owner, so the
    // token exchange cannot be redirected onto another attempt that replaced the entry
    const completeAuth = Effect.fnUntraced(function* (mcpName: string, authorizationCode: string, flow: PendingFlow) {
      const failure = yield* Effect.tryPromise({
        try: () => flow.transport.finishAuth(authorizationCode),
        catch: (error) => error,
      }).pipe(
        Effect.match({
          onFailure: (error) => error,
          onSuccess: () => undefined,
        }),
      )

      if (failure) {
        yield* KiloAuthTelemetry.exchange(failure)
        yield* releaseFlow(mcpName, flow)
        return { status: "failed", error: `Token exchange failed: ${oauthReason(failure)}` } satisfies Status
      }

      yield* KiloAuthTelemetry.phase("credential_store")
      yield* Effect.promise(() => flow.provider?.commit() ?? Promise.resolve())
      yield* KiloAuthTelemetry.persisted(flow.provider)
      // kilocode_change: the code is exchanged; close the transport that carried the sign-in
      // instead of dropping it with the map entry.
      yield* releaseFlow(mcpName, flow)

      const mcpConfig = yield* requireMcpConfig(mcpName)

      return yield* createAndStore(mcpName, { ...mcpConfig, enabled: true })
    })

    const finishAuth = Effect.fn("MCP.finishAuth")(function* (mcpName: string, authorizationCode: string) {
      yield* requireMcpConfig(mcpName)
      const pending = pendingOAuthTransports.get(mcpName)
      if (!pending) throw new Error(`No pending OAuth flow for MCP server: ${mcpName}`)

      return yield* completeAuth(mcpName, authorizationCode, pending)
    })
    // kilocode_change end

    const removeAuth = Effect.fn("MCP.removeAuth")(function* (mcpName: string) {
      yield* auth.remove(mcpName)
      // kilocode_change: resolve the owner after the storage write so a flow starting during the await
      // is torn down as one consistent unit instead of mixing a stale snapshot with name-scoped deletion
      const pending = pendingOAuthTransports.get(mcpName)
      McpOAuthCallback.cancelPending(mcpName)
      if (pending) yield* releaseFlow(mcpName, pending)
    })

    // kilocode_change start - cancel an in-flight flow without deleting stored credentials
    const cancelAuth = Effect.fn("MCP.cancelAuth")(function* (mcpName: string) {
      const pending = pendingOAuthTransports.get(mcpName)
      McpOAuthCallback.cancelPending(mcpName)
      if (pending) yield* releaseFlow(mcpName, pending)
    })
    // kilocode_change end

    const supportsOAuth = Effect.fn("MCP.supportsOAuth")(function* (mcpName: string) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      return mcpConfig.type === "remote" && mcpConfig.oauth !== false
    })

    const hasStoredTokens = Effect.fn("MCP.hasStoredTokens")(function* (mcpName: string) {
      const entry = yield* auth.get(mcpName)
      return !!entry?.tokens
    })

    const getAuthStatus = Effect.fn("MCP.getAuthStatus")(function* (mcpName: string) {
      const runtimeConfig = (yield* InstanceState.has(state))
        ? (yield* InstanceState.get(state)).config[mcpName]
        : undefined
      const mcpConfig = runtimeConfig ?? (yield* cfgSvc.get()).mcp?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig) || mcpConfig.type !== "remote") return "not_authenticated"
      const entry = yield* auth.getForUrl(mcpName, mcpConfig.url)
      if (!entry?.tokens) return "not_authenticated"
      if (entry.tokens.expiresAt && entry.tokens.expiresAt < Date.now() / 1000) return "expired"
      return "authenticated"
    })

    return Service.of({
      status,
      clients,
      instructions,
      tools,
      prompts,
      resources,
      resourceTemplates,
      add,
      connect,
      disconnect,
      remove, // kilocode_change
      getPrompt,
      readResource,
      startAuth,
      // kilocode_change start - scoped sign-in outcome telemetry
      authenticate: KiloAuthTelemetry.observe(authenticate, getMcpConfig, () =>
        OptionalTelemetry.account(credentials, cfgSvc),
      ),
      // kilocode_change end
      finishAuth,
      removeAuth,
      cancelAuth, // kilocode_change
      supportsOAuth,
      hasStoredTokens,
      getAuthStatus,
    })
  }),
)

export type AuthStatus = "authenticated" | "expired" | "not_authenticated"

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [CrossSpawnSpawner.node, McpAuth.node, EventV2Bridge.node, Config.node, McpBrowser.node, Auth.node], // kilocode_change
})

export * as MCP from "."
