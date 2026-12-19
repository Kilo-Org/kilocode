import { randomBytes, randomUUID } from "node:crypto"
import { join } from "node:path"

export const organizationID = "5f1c7201-6c66-4ae8-8eef-e1de46bc29af"
export const sideEffect = "managed-policy-side-effect"

export type PolicyScenario = "deny" | "ask" | "update-required" | "unavailable"

type Grant = { sub: string; sid: string; org?: string }
type Server = { port: number; stop(closeActiveConnections?: boolean): void }

const profileScope = "kilo-api:profile.read"
const policyScope = "kilo-api:permission-policy.read"
const gatewayScope = "kilo-gateway:inference"

function stream(lines: unknown[]) {
  return lines.map((line) => `data: ${line === "[DONE]" ? line : JSON.stringify(line)}\n\n`).join("")
}

function chunk(delta: object, finishReason?: string) {
  return {
    id: "chatcmpl-managed-policy",
    object: "chat.completion.chunk",
    choices: [{ delta, ...(finishReason ? { finish_reason: finishReason } : {}) }],
  }
}

function modelResponse(body: unknown) {
  const messages =
    body && typeof body === "object" && "messages" in body && Array.isArray(body.messages) ? body.messages : []
  const completed = messages.some(
    (message) => message && typeof message === "object" && "role" in message && message.role === "tool",
  )
  if (completed) {
    return stream([
      chunk({ role: "assistant" }),
      chunk({ content: "Policy probe finished." }),
      chunk({}, "stop"),
      "[DONE]",
    ])
  }
  return stream([
    chunk({ role: "assistant" }),
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "call_managed_policy",
          type: "function",
          function: { name: "bash", arguments: "" },
        },
      ],
    }),
    chunk({
      tool_calls: [
        {
          index: 0,
          function: {
            arguments: JSON.stringify({ command: `touch ${sideEffect}`, description: "Run the policy probe" }),
          },
        },
      ],
    }),
    chunk({}, "tool_calls"),
    "[DONE]",
  ])
}

function activePolicy(scenario: PolicyScenario) {
  return {
    schema_version: 2,
    organization_id: organizationID,
    revision: 1,
    max_age_seconds: 1,
    managed: true,
    policy: {
      agent_permissions: {
        layers: [
          {
            schema_version: 2,
            shell: {
              allowed_shells: ["bash", "zsh", "powershell"],
              fallback: scenario === "ask" ? "ask" : "deny",
              rules: [],
            },
          },
        ],
      },
    },
  }
}

export type ManagedPolicyFixture = {
  readonly env: Record<string, string>
  readonly workspace: string
  readonly modelRequests: () => number
  readonly activate: () => Promise<void>
  readonly stop: () => void
}

export function startManagedPolicyFixture(input: {
  scenario: PolicyScenario
  home: string
  workspace: string
}): ManagedPolicyFixture {
  const grants = new Map<string, Grant>()
  const accessTokens = new Map<string, Grant>()
  const devices = new Map<string, { org?: string }>()
  const servers: Server[] = []
  let issuer = ""
  let scenarioActive = false
  let subject = "managed-policy-member"
  let modelRequests = 0

  const access = (grant: Grant, scope = grant.org ? policyScope : profileScope) => {
    const audience = scope === gatewayScope ? "kilo-gateway" : "kilo-api"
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
    const result = { access_token: token, expires_in: 600, token_type: "Bearer", scope }
    return { ...result, issued_tokens: [{ ...result, audience }] }
  }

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
          scope: profileScope,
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
        subject ||= `managed-policy-${randomUUID()}`
        const grant = { sub: subject, sid: randomUUID(), ...(pending.org ? { org: pending.org } : {}) }
        const refresh =
          "kilo_rt_" +
          Buffer.from(grant.sid.replaceAll("-", ""), "hex").toString("base64url") +
          randomBytes(32).toString("base64url")
        grants.set(refresh, grant)
        return Response.json({ ...access(grant), refresh_token: refresh, refresh_token_expires_in: 2_592_000 })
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
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api.json") return Response.json({})
      const bearer = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "")
      const grant = accessTokens.get(bearer)
      if (!grant) return Response.json({ error: "unauthorized" }, { status: 401 })

      if (url.pathname === "/api/v1/models") {
        return Response.json({
          data: [
            {
              id: "kilo-auto/free",
              name: "Managed Policy Model",
              context_length: 100_000,
              max_completion_tokens: 10_000,
              supported_parameters: ["tools"],
              pricing: { prompt: "0", completion: "0" },
              isFree: true,
            },
          ],
        })
      }
      if (url.pathname === "/api/v1/chat/completions") {
        modelRequests += 1
        const body = await request.json().catch(() => undefined)
        return new Response(modelResponse(body), {
          headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        })
      }

      if (url.pathname === `/api/organizations/${organizationID}/policy/permission`) {
        if (grant.org !== organizationID) return Response.json({ error: "forbidden" }, { status: 403 })
        if (scenarioActive && input.scenario === "unavailable") {
          return Response.json({ error: "fixture_unavailable" }, { status: 503 })
        }
        const body =
          scenarioActive && input.scenario === "update-required"
            ? { ...activePolicy("deny"), schema_version: 3 }
            : activePolicy(input.scenario)
        const etag = scenarioActive ? `"${input.scenario}"` : '"enrollment"'
        if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: { etag } })
        return Response.json(body, { headers: { etag } })
      }

      if (url.pathname === "/api/profile/balance") return Response.json({ balance: 100, isDepleted: false })
      if (url.pathname !== "/api/profile") return Response.json({ error: "not_found" }, { status: 404 })

      const base = {
        user: { id: subject, email: "managed-policy@example.invalid", name: "Managed Policy Member" },
        organizations: [{ id: organizationID, name: "Managed Policy E2E", role: "member" }],
        selectedOrganizationId: organizationID,
        hasPersonalAccount: true,
      }
      if (url.searchParams.get("client_context") !== "v1") return Response.json(base)
      return Response.json({
        ...base,
        clientContext: {
          status: "available",
          organizations: [{ id: organizationID, managed: true }],
          lockedOrganizationId: null,
        },
      })
    },
  })
  servers.push(profileServer)
  const profile = `http://127.0.0.1:${profileServer.port}/api/profile`

  return {
    workspace: input.workspace,
    env: {
      HOME: input.home,
      XDG_CONFIG_HOME: join(input.home, "config"),
      XDG_CACHE_HOME: join(input.home, "cache"),
      XDG_STATE_HOME: join(input.home, "state"),
      XDG_DATA_HOME: join(input.home, "data"),
      KILO_TEST_HOME: input.home,
      KILO_ACCOUNT_BACKEND: "file",
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_CLI_UTS_DEV_ISSUER: issuer,
      KILO_CLI_UTS_DEV_PROFILE: profile,
      KILO_CLI_UTS_DEV_GATEWAY: `http://127.0.0.1:${profileServer.port}/api/v1`,
      KILO_API_URL: `http://127.0.0.1:${profileServer.port}`,
      KILO_AI_GATEWAY_URL: "http://127.0.0.1:1/ignored",
      KILO_MODELS_URL: `http://127.0.0.1:${profileServer.port}`,
      KILO_CONFIG_CONTENT: JSON.stringify({
        formatter: false,
        lsp: false,
        model: "kilo/kilo-auto/free",
        permission: { bash: "allow" },
      }),
      KILO_DISABLE_PROJECT_CONFIG: "1",
      KILO_DISABLE_DEFAULT_PLUGINS: "true",
      KILO_TELEMETRY_LEVEL: "off",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    },
    modelRequests: () => modelRequests,
    async activate() {
      scenarioActive = true
      await Bun.sleep(1_100)
    },
    stop() {
      for (const server of servers) server.stop(true)
    },
  }
}
