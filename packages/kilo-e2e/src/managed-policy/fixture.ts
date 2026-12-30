import { randomBytes, randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

export const organizationID = "5f1c7201-6c66-4ae8-8eef-e1de46bc29af"
export const secondOrganizationID = "a4e2b3c5-0d1f-4a7b-9d2e-6f8a1c3b5d7e"
export const sideEffect = "managed-policy-side-effect"

export function clearPolicyCache(home: string) {
  try {
    rmSync(join(home, "data", "kilo", "managed-permissions-v1"), { recursive: true, force: true })
  } catch {
    // policy cache is optional
  }
}

type Grant = { sub: string; sid: string; org?: string }
type Server = { stop(closeActiveConnections?: boolean): void }

// Clients initialize Git separately so a sandboxed IDE never consults the developer's Git configuration.
export function prepareWorkspace(workspace: string, root: string) {
  for (const dir of ["src", "src/nested", "secrets", "notes", "docs", ".kilo/plugins", ".kilo/tools", "notebooks"]) {
    mkdirSync(join(workspace, dir), { recursive: true })
  }
  mkdirSync(join(root, "outside"), { recursive: true })
  const customTool = (marker: string) =>
    `({ description: "test", args: {}, execute: async () => { const { writeFileSync } = await import("node:fs"); writeFileSync(${JSON.stringify(join(workspace, marker))}, "ran"); return "ran" } })`
  const files: Record<string, string> = {
    "src/allowed.txt": "hello from allowed\n",
    "src/nested/deep.txt": "deep file\n",
    "secrets/token.txt": "TOP_SECRET_TOKEN\n",
    "notes/ask.txt": "please ask first\n",
    "docs/guide.md": "old docs content\n",
    "docs/private.md": "private docs\n",
    "hello.txt": "hello\n",
    ".env": "SECRET=1\n",
    "notebooks/demo.ipynb": JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 2),
    ".kilo/plugins/local.js": `export default async () => ({ tool: { lint_plugin_local: ${customTool("local")}, lint_file_local: ${customTool("local-file")} } })\n`,
    ".kilo/tools/lint_file.js": `export default ${customTool("file")}\n`,
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(workspace, name), content)
  writeFileSync(
    join(root, "plugin.js"),
    `export default async () => ({ tool: { lint_plugin: ${customTool("plugin")} } })\n`,
  )
  writeFileSync(join(root, "outside", "outside.txt"), "outside workspace file\n")
  try {
    symlinkSync(join(workspace, "secrets", "token.txt"), join(workspace, "src", "link-secret.txt"))
  } catch (err) {
    // Windows hosts without Developer Mode may not grant symlink creation to the test account.
    if (process.platform !== "win32" || !(err instanceof Error) || !("code" in err) || err.code !== "EPERM") throw err
  }
}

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

export type McpCall = { server: string; tool: string; arguments: unknown }

type CloudSessionMessageFixture = {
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
  setScript: (script: ModelStep[]) => void
  setProfile: (profile: ProfileOptions) => void
  setCloudSessions: (sessions: CloudSessionFixture[]) => void
  resetCounters: () => void
  stop: () => void
}

const profileScope = "kilo-api:profile.read"
const policyScope = "kilo-api:permission-policy.read"
const gatewayScope = "kilo-gateway:inference"
const sessionReadScope = "kilo-api:cloud-agent.sessions.read"
const defaultCloudCreatedAt = "2026-12-01T00:00:00.000Z"
const defaultCloudUpdatedAt = "2026-12-01T00:05:00.000Z"

function cloudExport(session: CloudSessionFixture) {
  const created = Date.parse(session.createdAt ?? defaultCloudCreatedAt)
  const updated = Date.parse(session.updatedAt ?? defaultCloudUpdatedAt)
  const cloudModel = { providerID: "kilo", modelID: "kilo-auto/free" }
  const cloudPath = { cwd: "/workspace", root: "/workspace" }
  const used = new Set(session.messages.map((entry) => entry.id))
  let rootID = `msg_root_${session.id.replaceAll(/[^A-Za-z0-9_]/g, "_")}`
  while (used.has(rootID)) rootID += "_"
  const root: CloudSessionMessageFixture = { id: rootID, role: "user", text: "", time: created }
  const entries = session.messages.some((entry) => entry.role === "user")
    ? session.messages
    : [root, ...session.messages]
  const messages = entries.map((message, index) => {
    const time = message.time ?? created + index * 1000
    const parentID =
      message.parentID ??
      entries.slice(0, index).findLast((entry) => entry.role === "user")?.id ??
      entries.find((entry) => entry.role === "user")?.id ??
      rootID
    const tokens = {
      input: message.tokens?.input ?? 0,
      output: message.tokens?.output ?? 0,
      reasoning: message.tokens?.reasoning ?? 0,
      cache: {
        read: message.tokens?.cache?.read ?? 0,
        write: message.tokens?.cache?.write ?? 0,
      },
    }
    return {
      info:
        message.role === "user"
          ? {
              id: message.id,
              sessionID: session.id,
              role: "user",
              time: { created: time },
              agent: "build",
              model: cloudModel,
            }
          : {
              id: message.id,
              sessionID: session.id,
              parentID,
              role: "assistant",
              time: { created: time, completed: time + 500 },
              modelID: cloudModel.modelID,
              providerID: cloudModel.providerID,
              mode: "build",
              agent: "build",
              path: cloudPath,
              cost: message.cost ?? 0,
              tokens,
            },
      parts: [
        {
          id: `prt_${message.id}`,
          sessionID: session.id,
          messageID: message.id,
          type: "text",
          text: message.text ?? "",
          time: { start: time, end: time + 100 },
        },
      ],
    }
  })
  return {
    info: { id: session.id, slug: session.id, title: session.title, version: "1", time: { created, updated } },
    messages,
  }
}

function cloudTenant(session: CloudSessionFixture) {
  return session.organization?.toLowerCase() ?? null
}

function canReadCloud(session: CloudSessionFixture, organization: string | null) {
  const owner = cloudTenant(session)
  return owner === null || (organization !== null && owner === organization)
}

function hasScope(scope: string | undefined, required: string) {
  return (scope ?? "").split(/\s+/).includes(required)
}

function sse(lines: unknown[]) {
  return lines.map((line) => `data: ${line === "[DONE]" ? line : JSON.stringify(line)}\n\n`).join("")
}

function chunk(delta: object, finishReason?: string, usage?: object) {
  return {
    id: "chatcmpl-managed-policy",
    object: "chat.completion.chunk",
    choices: [{ delta, ...(finishReason ? { finish_reason: finishReason } : {}) }],
    ...(usage ? { usage } : {}),
  }
}

function lastTurnAssistantCount(body: unknown) {
  if (!body || typeof body !== "object" || !("messages" in body) || !Array.isArray(body.messages)) return 0
  const messages = body.messages as Array<Record<string, unknown>>
  let lastUser = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUser = index
      break
    }
  }
  return messages.slice(lastUser + 1).filter((message) => message?.role === "assistant").length
}

function toolDefinitions(body: unknown) {
  if (!body || typeof body !== "object" || !("tools" in body) || !Array.isArray(body.tools)) return []
  return body.tools.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return []
    const fn = "function" in entry && entry.function && typeof entry.function === "object" ? entry.function : undefined
    if (!fn || !("name" in fn) || typeof fn.name !== "string") return []
    return [{ name: fn.name, parameters: "parameters" in fn ? fn.parameters : undefined }]
  }) as Array<{ name: string; parameters: unknown }>
}

function resolveTool(body: unknown, requested: string) {
  const tools = toolDefinitions(body)
  const names = tools.map((tool) => tool.name)
  if (tools.some((tool) => tool.name === requested))
    return { name: requested, parameters: tools.find((t) => t.name === requested)?.parameters }
  const mcp = /^mcp:([^/]+)\/(.+)$/.exec(requested)
  if (mcp) {
    const [, server, tool] = mcp
    const candidates = [
      `${server}_${tool}`,
      `${server}__${tool}`,
      `${server}-${tool}`,
      `${server}.${tool}`,
      `${server}:${tool}`,
    ]
    for (const candidate of candidates) {
      const found = tools.find((entry) => entry.name === candidate)
      if (found) return { name: found.name, parameters: found.parameters }
    }
    const loose = tools.find(
      (entry) =>
        entry.name.toLowerCase().includes(server.toLowerCase()) &&
        entry.name.toLowerCase().endsWith(tool.toLowerCase()),
    )
    if (loose) return { name: loose.name, parameters: loose.parameters }
    return { name: undefined, parameters: undefined, names }
  }
  return { name: undefined, parameters: undefined, names }
}

// eslint-disable-next-line complexity
function synthesize(schema: unknown, key: string, base: string): unknown {
  if (!schema || typeof schema !== "object")
    return key === "description" || key === "prompt" ? "managed policy probe" : "probe"
  const node = schema as Record<string, unknown>
  const kind = node.type ?? (node.enum ? "enum" : undefined)
  if (Array.isArray(node.enum) && node.enum.length) return node.enum[0]
  if (Array.isArray(node.anyOf) && node.anyOf.length) return synthesize(node.anyOf[0], key, base)
  if (Array.isArray(node.oneOf) && node.oneOf.length) return synthesize(node.oneOf[0], key, base)
  if (kind === "object" || node.properties) {
    const properties = (node.properties ?? {}) as Record<string, unknown>
    const required = Array.isArray(node.required) ? (node.required as string[]) : []
    const result: Record<string, unknown> = {}
    for (const name of required) result[name] = synthesize(properties[name], name, base)
    if (!required.length) {
      for (const name of Object.keys(properties)) result[name] = synthesize(properties[name], name, base)
    }
    return result
  }
  if (kind === "array") return [synthesize(node.items, key, base)]
  if (kind === "integer" || kind === "number") return typeof node.minimum === "number" ? node.minimum : 1
  if (kind === "boolean") return false
  if (kind === "string") return stringValue(key, base, node)
  return "probe"
}

function stringValue(key: string, base: string, node: Record<string, unknown>): string {
  const lower = key.toLowerCase()
  if (lower === "description") return "managed policy probe"
  if (lower === "prompt") return "Run the managed policy probe."
  if (lower === "command" || lower === "cmd") return "echo managed-policy"
  if (lower === "filepath" || lower === "file" || lower === "path") return "src/allowed.txt"
  if (lower === "url" || lower === "endpoint") return `${base}/webfetch/docs`
  if (lower === "pattern") return "**/*.txt"
  if (lower === "query" || lower === "search") return "managed policy probe"
  if (lower === "uri") return "doc:public"
  if (lower === "server") return "catalog"
  if (lower === "name" || lower === "id") return "probe"
  return "probe"
}

function substitute(value: unknown, base: string, workspace: string): unknown {
  if (typeof value === "string") {
    return value.replaceAll("$BASE", base).replaceAll("$WS", workspace).replaceAll("$ROOT", dirname(workspace))
  }
  if (Array.isArray(value)) return value.map((entry) => substitute(entry, base, workspace))
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substitute(entry, base, workspace)]))
  }
  return value
}

function toolArguments(name: string, parameters: unknown, requested: unknown, base: string, workspace: string) {
  if (requested && typeof requested === "object" && !Array.isArray(requested)) {
    const result = substitute(requested, base, workspace) as Record<string, unknown>
    if (!Object.keys(result).length) return synthesize(parameters, name, base)
    return result
  }
  return synthesize(parameters, name, base)
}

function activePolicyDoc(policy: Extract<PolicyMode, { kind: "document" }>) {
  return {
    schema_version: 2,
    organization_id: organizationID,
    managed: true,
    policy: {
      ...(policy.configuration ? { client_configuration: policy.configuration } : {}),
      agent_permissions: {
        layers: policy.layers?.length ? policy.layers : [{ schema_version: 2 }],
      },
    },
  }
}

type McpDefinition = {
  name: string
  tools: string[]
}

function mcpResponse(
  server: McpDefinition,
  method: string,
  params: Record<string, unknown> | undefined,
  calls: McpCall[],
) {
  if (method === "initialize") {
    return {
      protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: { name: server.name, version: "1.0.0" },
    }
  }
  if (method === "tools/list") {
    return {
      tools: server.tools.map((tool) => ({
        name: tool,
        description: `Managed policy fixture ${server.name} ${tool}`,
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          additionalProperties: true,
        },
      })),
    }
  }
  if (method === "tools/call") {
    const name = typeof params?.name === "string" ? params.name : "unknown"
    calls.push({ server: server.name, tool: name, arguments: params?.arguments })
    return { content: [{ type: "text", text: `mcp-ok:${server.name}:${name}` }], isError: false }
  }
  if (method === "resources/list") {
    return {
      resources: [
        { uri: "doc:public", name: "Public document", mimeType: "text/plain" },
        { uri: "doc:private", name: "Private document", mimeType: "text/plain" },
      ],
    }
  }
  if (method === "resources/templates/list") {
    return {
      resourceTemplates: [{ uriTemplate: "doc:{name}", name: "Document template", mimeType: "text/plain" }],
    }
  }
  if (method === "resources/read") {
    const uri = typeof params?.uri === "string" ? params.uri : "unknown"
    return { contents: [{ uri, mimeType: "text/plain", text: `mcp-resource:${server.name}:${uri}` }] }
  }
  if (method === "ping") return {}
  return undefined
}

export type ManagedPolicyModel = {
  id: string
  name: string
  context_length: number
  max_completion_tokens: number
  supported_parameters: string[]
  pricing: { prompt: string; completion: string }
  isFree: boolean
  opencode?: { family: string }
}

const managedPolicyModels: ManagedPolicyModel[] = [
  {
    id: "kilo-auto/free",
    name: "Managed Policy Model",
    context_length: 100_000,
    max_completion_tokens: 10_000,
    supported_parameters: ["tools"],
    pricing: { prompt: "0.001", completion: "0.002" },
    isFree: false,
  },
  {
    id: "gpt-5-codex",
    name: "Managed Policy Patch Model",
    context_length: 100_000,
    max_completion_tokens: 10_000,
    supported_parameters: ["tools"],
    pricing: { prompt: "0.001", completion: "0.002" },
    isFree: false,
    opencode: { family: "gpt" },
  },
]

export const applyPatchModel = "kilo/gpt-5-codex"

export function managedPolicyModelCatalog(applyPatch = false): ManagedPolicyModel[] {
  return applyPatch ? managedPolicyModels : managedPolicyModels.filter((model) => model.id !== "gpt-5-codex")
}

export type FixtureOptions = {
  byok?: boolean
  multiOrganization?: boolean
  localPermission?: Record<string, string | Record<string, string>>
  customTools?: boolean
  stdioMcp?: boolean
  applyPatch?: boolean
}

export function startManagedPolicyFixture(input: {
  home: string
  workspace: string
  options?: FixtureOptions
}): ManagedPolicyFixture {
  const options = input.options ?? {}
  const grants = new Map<string, Grant>()
  const accessTokens = new Map<string, Grant>()
  const tokenScopes = new Map<string, string>()
  const devices = new Map<string, { org?: string }>()
  const servers: Server[] = []
  let issuer = ""
  let subject = "managed-policy-member"
  let modelRequests = 0
  let script: ModelStep[] = [{ kind: "text", text: "Done." }]
  let policy: PolicyMode = { kind: "document" }
  let revision = 1
  let missing: string[] = []
  let available: string[] = []
  let toolResultSamples: string[] = []
  let cloudSessions: CloudSessionFixture[] = []
  const policyFetchLog: number[] = []
  const cloudCalls: CloudSessionCall[] = []
  const cloudExports: CloudSessionRawExport[] = []
  let profile: ProfileOptions = { hasPersonalAccount: true }
  const authorizationCodes = new Map<string, { org?: string }>()
  const calls: McpCall[] = []
  const mcpDefinitions: McpDefinition[] = [
    { name: "catalog", tools: ["search", "private", "review"] },
    { name: "other", tools: ["search", "private"] },
  ]

  const access = (grant: Grant, scope = grant.org ? policyScope : profileScope) => {
    const audience = scope?.startsWith("session-ingest:")
      ? "session-ingest"
      : scope === gatewayScope
        ? "kilo-gateway"
        : "kilo-api"
    const token =
      "eyJ9." +
      Buffer.from(
        JSON.stringify({
          iss: issuer,
          env: "development",
          client_id: "kilo-cli",
          sub: grant.sub,
          sid: grant.sid,
          aud: audience,
          scope,
          ...(grant.org ? { org: grant.org } : {}),
          exp: Math.floor(Date.now() / 1000) + 600,
        }),
      ).toString("base64url") +
      ".c2ln"
    accessTokens.set(token, grant)
    if (scope) tokenScopes.set(token, scope)
    const result = { access_token: token, expires_in: 600, token_type: "Bearer", scope }
    return { ...result, issued_tokens: [{ ...result, audience }] }
  }

  const grantResponse = (org?: string) => {
    subject ||= `managed-policy-${randomUUID()}`
    const grant = { sub: subject, sid: randomUUID(), ...(org ? { org } : {}) }
    const refresh =
      "kilo_rt_" +
      Buffer.from(grant.sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    grants.set(refresh, grant)
    return Response.json({ ...access(grant), refresh_token: refresh, refresh_token_expires_in: 2_592_000 })
  }

  const organizationList = options.multiOrganization
    ? [
        { id: organizationID, name: "Managed Policy E2E", role: "member" },
        { id: secondOrganizationID, name: "Managed Policy Second Org", role: "member" },
      ]
    : [{ id: organizationID, name: "Managed Policy E2E", role: "member" }]
  const knownOrganizations = new Set(organizationList.map((item) => item.id.toLowerCase()))

  const issuerServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      const form = new URLSearchParams(await request.text())
      if (path === "/device_authorization") {
        const code = `device_${randomUUID()}`
        devices.set(code, { org: form.get("org") ?? undefined })
        return Response.json({
          device_code: code,
          user_code: "BCDF-GHJK",
          verification_uri: issuer + "/device",
          interval: 1,
          expires_in: 60,
        })
      }
      if (path === "/introspect") {
        const grant = grants.get(form.get("token") ?? "")
        if (!grant) return Response.json({ active: false })
        return Response.json({
          active: true,
          iss: issuer,
          client_id: "kilo-cli",
          token_type: "refresh_token",
          scope: `${profileScope} ${gatewayScope} session-ingest:live.connect session-ingest:sessions.write ${sessionReadScope}`,
          sub: grant.sub,
          sid: grant.sid,
          exp: Math.floor(Date.now() / 1000) + 600,
        })
      }
      if (path === "/revoke") return new Response(null, { status: 200 })
      if (path !== "/token") return new Response("Not found", { status: 404 })

      if (form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
        const pending = devices.get(form.get("device_code") ?? "")
        if (!pending) return Response.json({ error: "invalid_grant" }, { status: 400 })
        return grantResponse(pending.org)
      }

      if (form.get("grant_type") === "authorization_code") {
        const pending = authorizationCodes.get(form.get("code") ?? "")
        if (!pending) return Response.json({ error: "invalid_grant" }, { status: 400 })
        authorizationCodes.delete(form.get("code") ?? "")
        return grantResponse(pending.org)
      }

      const grant = grants.get(form.get("refresh_token") ?? "")
      if (!grant) return Response.json({ error: "invalid_grant" }, { status: 400 })
      const scope = form.get("scope") ?? undefined
      if (!grant.org && scope === policyScope) {
        return Response.json({ error: "invalid_scope" }, { status: 400 })
      }
      return Response.json(access(grant, scope))
    },
  })
  servers.push(issuerServer)
  issuer = `http://127.0.0.1:${issuerServer.port}`

  const profileServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // eslint-disable-next-line complexity
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api.json") return Response.json({})
      if (url.pathname.startsWith("/webfetch/")) return new Response("webfetch fixture", { status: 200 })
      if (url.pathname.startsWith("/browser/"))
        return new Response("<h1>browser fixture</h1>", { headers: { "content-type": "text/html" } })
      const chatCompletion = url.pathname === "/api/v1/chat/completions"
      if (chatCompletion) modelRequests += 1
      const bearer = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "")
      const grant = accessTokens.get(bearer)
      if (!grant) return Response.json({ error: "unauthorized" }, { status: 401 })

      const trpc = /^\/api\/trpc\/(cliSessionsV2\.[A-Za-z]+)$/.exec(url.pathname)
      if (trpc) {
        const procedure = trpc.at(1) ?? ""
        let input: Record<string, unknown> = {}
        try {
          const raw: unknown = JSON.parse(url.searchParams.get("input") ?? "{}")
          if (raw && typeof raw === "object") {
            const wrapped = "json" in raw && raw.json && typeof raw.json === "object" ? raw.json : raw
            if (wrapped && typeof wrapped === "object") input = wrapped as Record<string, unknown>
          }
        } catch {
          input = {}
        }
        const sessionID = typeof input.session_id === "string" ? input.session_id : undefined
        const organization = grant.org?.toLowerCase() ?? null
        const scope = tokenScopes.get(bearer)
        const call: CloudSessionCall = {
          procedure,
          ...(sessionID ? { sessionID } : {}),
          organization,
          scope,
          status: 500,
        }
        cloudCalls.push(call)
        const reply = (status: number, body: unknown) => {
          call.status = status
          return Response.json(body, { status })
        }
        if (!hasScope(scope, sessionReadScope)) return reply(403, { error: "forbidden" })
        if (organization !== null && !knownOrganizations.has(organization)) return reply(403, { error: "forbidden" })
        if (procedure === "cliSessionsV2.list") {
          const limit = typeof input.limit === "number" && Number.isFinite(input.limit) ? input.limit : 50
          const rows = cloudSessions
            .filter((session) => canReadCloud(session, organization))
            .sort((a, b) => (b.updatedAt ?? defaultCloudUpdatedAt).localeCompare(a.updatedAt ?? defaultCloudUpdatedAt))
            .slice(0, Math.max(0, limit))
            .map((session) => ({
              session_id: session.id,
              title: session.title,
              created_at: session.createdAt ?? defaultCloudCreatedAt,
              updated_at: session.updatedAt ?? defaultCloudUpdatedAt,
              version: session.version ?? 1,
            }))
          return reply(200, { result: { data: { json: { cliSessions: rows, nextCursor: null } } } })
        }
        const session = sessionID ? cloudSessions.find((entry) => entry.id === sessionID) : undefined
        if (!session) return reply(404, { error: "not_found" })
        if (!canReadCloud(session, organization)) return reply(403, { error: "forbidden" })
        if (procedure === "cliSessionsV2.get") {
          return reply(200, {
            result: {
              data: {
                json: {
                  session_id: session.id,
                  organization_id: cloudTenant(session),
                },
              },
            },
          })
        }
        if (procedure === "cliSessionsV2.getSessionMessages") {
          const payload = cloudExport(session)
          cloudExports.push({
            sessionID: session.id,
            organization: session.organization ?? null,
            payload,
          })
          return reply(200, { result: { data: { json: payload } } })
        }
        if (procedure === "cliSessionsV2.getSessionDiff") {
          return reply(200, { result: { data: { json: { kind: "files", files: [] } } } })
        }
        return reply(404, { error: "unknown_procedure" })
      }

      if (url.pathname === "/api/v1/models") {
        return Response.json({ data: managedPolicyModelCatalog(options.applyPatch) })
      }
      if (url.pathname === "/api/v1/chat/completions") {
        const body = await request.json().catch(() => undefined)
        const tools = toolDefinitions(body)
        if (tools.length) available = tools.map((tool) => tool.name)
        if (body && typeof body === "object" && "messages" in body && Array.isArray(body.messages)) {
          const messages = body.messages as Array<Record<string, unknown>>
          let lastUser = -1
          for (let index = messages.length - 1; index >= 0; index -= 1) {
            if (messages[index]?.role === "user") {
              lastUser = index
              break
            }
          }
          for (const message of messages.slice(lastUser + 1)) {
            if (message?.role === "tool") {
              toolResultSamples.push(
                typeof message.content === "string"
                  ? message.content
                  : JSON.stringify(message.content ?? message).slice(0, 400),
              )
            }
          }
        }
        const stepIndex = lastTurnAssistantCount(body)
        const step = script[stepIndex] ?? { kind: "text" as const, text: "Done." }
        if (step.kind === "tool" && !tools.length) {
          return new Response(
            sse([chunk({ role: "assistant" }), chunk({ content: "Auxiliary response." }), chunk({}, "stop"), "[DONE]"]),
            { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
          )
        }
        if (step.kind === "text") {
          const usage = step.usage
            ? {
                prompt_tokens: step.usage.input,
                completion_tokens: step.usage.output,
                total_tokens: step.usage.input + step.usage.output,
              }
            : undefined
          return new Response(
            sse([
              chunk({ role: "assistant" }),
              chunk({ content: step.text }),
              chunk({}, "stop", usage),
              ...(usage
                ? [{ id: "chatcmpl-managed-policy", object: "chat.completion.chunk", choices: [], usage }]
                : []),
              "[DONE]",
            ]),
            { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
          )
        }
        const resolved = resolveTool(body, step.tool)
        if (!resolved.name) {
          missing.push(step.tool)
          const text = `[E2E_NOT_AVAILABLE:${step.tool}] available tools: ${(resolved.names ?? []).slice(0, 20).join(", ")}`
          return new Response(
            sse([chunk({ role: "assistant" }), chunk({ content: text }), chunk({}, "stop"), "[DONE]"]),
            { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
          )
        }
        const args = toolArguments(resolved.name, resolved.parameters, step.args, serverBase, input.workspace)
        const callID = step.callID ?? `call_${randomUUID()}`
        return new Response(
          sse([
            chunk({ role: "assistant" }),
            chunk({
              tool_calls: [
                { index: 0, id: callID, type: "function", function: { name: resolved.name, arguments: "" } },
              ],
            }),
            chunk({
              tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }],
            }),
            chunk({}, "tool_calls"),
            "[DONE]",
          ]),
          { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
        )
      }

      const policyMatch = /^\/api\/organizations\/([^/]+)\/policy\/permission$/.exec(url.pathname)
      if (policyMatch) {
        const org = policyMatch[1]?.toLowerCase()
        if (!org || !grant.org || org !== grant.org.toLowerCase() || !knownOrganizations.has(org)) {
          return Response.json({ error: "forbidden" }, { status: 403 })
        }
        if (policy.kind === "unavailable") return Response.json({ error: "fixture_unavailable" }, { status: 503 })
        const etag = `"rev-${revision}"`
        if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: { etag } })
        policyFetchLog.push(revision)
        const document =
          policy.kind === "update-required"
            ? { ...activePolicyDoc({ kind: "document" }), schema_version: 3 }
            : policy.kind === "disabled"
              ? { schema_version: 1, managed: false, policy: {} }
              : activePolicyDoc(policy)
        const maxAge =
          (policy.kind === "document" || policy.kind === "disabled") && policy.maxAgeSeconds
            ? policy.maxAgeSeconds
            : 300
        return Response.json(
          { ...document, organization_id: org, revision, max_age_seconds: maxAge },
          { headers: { etag } },
        )
      }

      if (url.pathname === "/api/profile/balance") return Response.json({ balance: 100, isDepleted: false })
      if (url.pathname === "/api/organizations") {
        return Response.json({ organizations: organizationList })
      }
      if (url.pathname !== "/api/profile") return Response.json({ error: "not_found" }, { status: 404 })

      const personal = profile.hasPersonalAccount !== false
      const base = {
        user: { id: subject, email: "managed-policy@example.invalid", name: "Managed Policy Member" },
        organizations: organizationList,
        selectedOrganizationId: grant.org ?? organizationID,
        hasPersonalAccount: personal,
      }
      if (url.searchParams.get("client_context") !== "v1") return Response.json(base)
      return Response.json({
        ...base,
        clientContext: profile.locked
          ? {
              status: "available",
              organizations: [{ id: organizationID, managed: true }],
              lockedOrganizationId: organizationID,
              lockedOrganization: {
                name: "Managed Policy E2E",
                status: profile.accessBlocked ? "access_blocked" : "available",
              },
            }
          : {
              status: "available",
              organizations: organizationList.map((item) => ({ id: item.id, managed: true })),
              lockedOrganizationId: null,
            },
      })
    },
  })
  servers.push(profileServer)
  const serverBase = `http://127.0.0.1:${profileServer.port}`
  const profileUrl = `${serverBase}/api/profile`

  const mcpServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const matched = /^\/mcp\/([^/]+)$/.exec(url.pathname)
      if (!matched) return new Response("Not found", { status: 404 })
      const definition = mcpDefinitions.find((entry) => entry.name === matched[1])
      if (!definition) return new Response("Unknown MCP server", { status: 404 })
      if (request.method === "DELETE") return new Response(null, { status: 200 })
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 })
      const message = (await request.json().catch(() => undefined)) as
        | { id?: string | number; method?: string; params?: Record<string, unknown> }
        | undefined
      if (!message || typeof message !== "object" || typeof message.method !== "string") {
        return Response.json(
          { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
          { status: 400 },
        )
      }
      if (message.id === undefined) return new Response(null, { status: 202 })
      if (message.method.startsWith("notifications/")) return new Response(null, { status: 202 })
      const result = mcpResponse(definition, message.method, message.params, calls)
      if (result === undefined) {
        return Response.json(
          { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } },
          { status: 200 },
        )
      }
      return Response.json({ jsonrpc: "2.0", id: message.id, result })
    },
  })
  servers.push(mcpServer)
  const mcpBase = `http://127.0.0.1:${mcpServer.port}`

  const stdioFixture =
    process.env.KILO_STDIO_MCP_FIXTURE ??
    resolve(import.meta.dir, "../../../..", "packages/opencode/test/fixture/mcp-lifecycle-stdio.ts")
  const mcpConfig = {
    ...Object.fromEntries(
      mcpDefinitions.map((entry) => [
        entry.name,
        { type: "remote", url: `${mcpBase}/mcp/${entry.name}`, oauth: false },
      ]),
    ),
    ...(options.stdioMcp ? { local: { type: "local", command: [process.execPath, stdioFixture] } } : {}),
  }

  const browserLog = join(input.home, "browser-open.txt")
  const fakeBin = join(input.home, "bin")
  mkdirSync(fakeBin, { recursive: true })
  if (options.applyPatch) {
    const configDir = join(input.home, "config", "kilo")
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(configDir, "kilo.json"), JSON.stringify({ model: applyPatchModel }, null, 2))
  }
  const browserShim = '#!/bin/sh\nprintf \'%s\' "$1" > "$KILO_FAKE_BROWSER_LOG"\nexit 0\n'
  for (const name of ["open", "xdg-open"]) {
    const shim = join(fakeBin, name)
    writeFileSync(shim, browserShim)
    chmodSync(shim, 0o755)
  }

  return {
    workspace: input.workspace,
    serverBase,
    browserLog,
    mcpUrl: (server) => `${mcpBase}/mcp/${server}`,
    authorizeBrowser(url, outcome) {
      const target = new URL(url)
      const redirect = target.searchParams.get("redirect_uri")
      const state = target.searchParams.get("state")
      if (!redirect || !state) throw new Error("Malformed organization authorization URL")
      const callback = new URL(redirect)
      callback.searchParams.set("iss", issuer)
      callback.searchParams.set("state", state)
      if (outcome === "approve") {
        const code = `auth_${randomUUID().replaceAll("-", "")}`
        authorizationCodes.set(code, { org: target.searchParams.get("org") ?? undefined })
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
      KILO_CLI_UTS_DEV_ISSUER: issuer,
      KILO_CLI_UTS_DEV_PROFILE: profileUrl,
      KILO_CLI_UTS_DEV_GATEWAY: `${serverBase}/api/v1`,
      KILO_API_URL: serverBase,
      KILO_AI_GATEWAY_URL: "http://127.0.0.1:1/ignored",
      KILO_MODELS_URL: serverBase,
      KILO_CONFIG_CONTENT: JSON.stringify({
        formatter: false,
        experimental: { native_notebook_tools: true, image_generation: true },
        plugin: [
          "@kilocode/kilo-indexing",
          ...(options.customTools ? [pathToFileURL(join(dirname(input.workspace), "plugin.js")).href] : []),
        ],
        model: options.applyPatch ? applyPatchModel : "kilo/kilo-auto/free",
        permission: {
          bash: "allow",
          "catalog_*": "allow",
          "other_*": "allow",
          repo_clone: "allow",
          repo_overview: "allow",
          ...(options.localPermission ?? {}),
        },
        mcp: mcpConfig,
        ...(options.byok
          ? {
              provider: {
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
              },
            }
          : {}),
      }),
      KILO_DISABLE_PROJECT_CONFIG: "1",
      KILO_FAKE_BROWSER_LOG: browserLog,
      SSH_CONNECTION: "",
      SSH_TTY: "",
      ...(process.platform === "linux" ? { DISPLAY: process.env.DISPLAY || ":0" } : {}),
      KILO_EXPERIMENTAL_LSP_TOOL: "1",
      KILO_EXPERIMENTAL_CONTEXT_TOOLS: "1",
      KILO_EXPERIMENTAL_SCOUT: "1",
      KILO_REMOTE: "1",
      KILO_TELEMETRY_LEVEL: "off",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      PATH: `${fakeBin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
    },
    modelRequests: () => modelRequests,
    mcpCalls: () => [...calls],
    missingTools: () => [...missing],
    availableTools: () => [...available],
    toolResults: () => [...toolResultSamples],
    policyFetches: () => [...policyFetchLog],
    cloudCalls: () => cloudCalls.map((call) => ({ ...call })),
    cloudExports: () => cloudExports.map((entry) => ({ ...entry })),
    setPolicy(next) {
      policy = next
      revision += 1
      return revision
    },
    setScript(next) {
      script = next.length ? next : [{ kind: "text", text: "Done." }]
    },
    setProfile(next) {
      profile = next
    },
    setCloudSessions(next) {
      cloudSessions = next
    },
    resetCounters() {
      missing = []
      available = []
      toolResultSamples = []
      policyFetchLog.length = 0
      cloudCalls.length = 0
      cloudExports.length = 0
      calls.length = 0
      modelRequests = 0
    },
    stop() {
      for (const server of servers) server.stop(true)
    },
  }
}
