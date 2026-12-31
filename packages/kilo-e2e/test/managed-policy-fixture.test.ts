import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildManagedPolicyManifest } from "../src/managed-policy/manifest"
import {
  applyPatchModel,
  clearPolicyCache,
  managedPolicyModelCatalog,
  organizationID,
  prepareWorkspace,
  secondOrganizationID,
  startManagedPolicyFixture,
} from "../src/managed-policy/fixture"

function stdioFixture(config: unknown): string | undefined {
  if (!config || typeof config !== "object" || !("mcp" in config)) return undefined
  const mcp = config.mcp
  if (!mcp || typeof mcp !== "object" || !("local" in mcp)) return undefined
  const local = mcp.local
  if (!local || typeof local !== "object" || !("command" in local) || !Array.isArray(local.command)) return undefined
  return typeof local.command[1] === "string" ? local.command[1] : undefined
}

async function issueToken(fixture: ReturnType<typeof startManagedPolicyFixture>, org?: string) {
  const issuer = fixture.env.KILO_CLI_UTS_DEV_ISSUER
  const device = (await fetch(`${issuer}/device_authorization`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(org ? { org } : {}),
  }).then((response) => response.json())) as { device_code: string }
  return (await fetch(`${issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
    }),
  }).then((response) => response.json())) as { access_token: string; refresh_token: string; scope: string }
}

async function scopedRefresh(issuer: string, refreshToken: string, scope: string) {
  return (await fetch(`${issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, scope }),
  }).then((response) => response.json())) as { access_token: string; scope: string }
}

async function chatBody(response: Response) {
  const text = await response.text()
  const chunks = text
    .split("\n\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>)
  return { text, chunks }
}

describe("managed policy loopback fixture", () => {
  test("uses boundary home isolation and a GPT-family model for apply-patch sessions", () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const home = join(dir, "home")
    const patchHome = join(dir, "patch-home")
    const fixture = startManagedPolicyFixture({ home, workspace: join(dir, "workspace") })
    const patch = startManagedPolicyFixture({
      home: patchHome,
      workspace: join(dir, "patch-workspace"),
      options: { applyPatch: true },
    })
    try {
      expect(fixture.env.HOME).toBe(home)
      expect(fixture.env.USERPROFILE).toBe(home)
      expect(fixture.env.APPDATA).toBe(join(home, "AppData", "Roaming"))
      expect(fixture.env.LOCALAPPDATA).toBe(join(home, "AppData", "Local"))
      expect(fixture.env.XDG_CONFIG_HOME).toBe(join(home, "config"))
      expect(fixture.env.KILO_TEST_HOME).toBeUndefined()
      expect(fixture.env.KILO_NO_DAEMON).toBeUndefined()
      expect(fixture.env.KILO_AI_GATEWAY_URL).toBe(`${fixture.serverBase}/api/v1`)
      expect(JSON.parse(fixture.env.KILO_CONFIG_CONTENT).model).toBe("kilo/kilo-auto/free")
      expect(JSON.parse(patch.env.KILO_CONFIG_CONTENT).model).toBe(applyPatchModel)
      expect(managedPolicyModelCatalog().map((model) => model.id)).toEqual(["kilo-auto/free"])
      expect(managedPolicyModelCatalog(true).map((model) => model.id)).toEqual(["kilo-auto/free", "gpt-5-codex"])
      expect(managedPolicyModelCatalog(true).find((model) => model.id === "gpt-5-codex")?.opencode?.family).toBe("gpt")
      expect(existsSync(join(home, "config", "kilo", "kilo.json"))).toBe(false)
      expect(existsSync(join(home, "config", "kilo2", "kilo2.json"))).toBe(false)
      expect(JSON.parse(readFileSync(join(patchHome, "config", "kilo2", "kilo2.json"), "utf8"))).toEqual({
        model: applyPatchModel,
      })
      expect(new Set([fixture.serverBase, fixture.mcpUrl("catalog")]).size).toBe(2)
      expect(fixture.serverBase).toStartWith("http://127.0.0.1:")
    } finally {
      patch.stop()
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("starts loopback servers and resolves the package-local stdio MCP fixture", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const fixture = startManagedPolicyFixture({
      home: join(dir, "home"),
      workspace: join(dir, "workspace"),
      options: { stdioMcp: true },
    })
    try {
      const entry = stdioFixture(JSON.parse(fixture.env.KILO_CONFIG_CONTENT))
      if (!entry) throw new Error("Missing stdio MCP fixture command")
      expect(existsSync(entry)).toBe(true)
      expect(entry.replaceAll("\\", "/")).toEndWith("packages/kilo-e2e/src/managed-policy/fixture/mcp-lifecycle-stdio.ts")
      const response = await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: "Bearer invalid", "content-type": "application/json" },
        body: JSON.stringify({ messages: [] }),
      })
      expect(response.status).toBe(401)
      expect(fixture.modelRequests()).toBe(1)

      const child = Bun.spawn([process.execPath, entry], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: fixture.env,
      })
      try {
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              capabilities: {},
              clientInfo: { name: "managed-policy-probe", version: "1.0.0" },
            },
          })}\n`,
        )
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`)
        await child.stdin.flush()
        const reader = child.stdout.getReader()
        const decoder = new TextDecoder()
        let output = ""
        const deadline = Date.now() + 5000
        while (!output.includes('"id":2') && Date.now() < deadline) {
          const next = await reader.read()
          if (next.done) break
          output += decoder.decode(next.value)
        }
        expect(output).toContain("mcp-lifecycle-stdio")
        expect(output).toContain("current_directory")
      } finally {
        child.kill()
      }
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("prepares an isolated workspace and clears cached policy documents", () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-workspace-"))
    const home = join(dir, "home")
    const workspace = join(dir, "workspace")
    const root = join(dir, "root")
    try {
      prepareWorkspace(workspace, root)
      expect(readFileSync(join(workspace, "src", "allowed.txt"), "utf8")).toContain("hello from allowed")
      expect(readFileSync(join(root, "outside", "outside.txt"), "utf8")).toContain("outside workspace")
      expect(readFileSync(join(workspace, "docs", "private.md"), "utf8")).toContain("private docs")
      expect(existsSync(join(workspace, ".kilo", "plugins", "local.js"))).toBe(true)
      for (const app of ["kilo", "kilo2"]) {
        for (const name of ["managed-permissions-v1", "managed-permissions"]) {
          const cache = join(home, "data", app, name)
          mkdirSync(cache, { recursive: true })
          writeFileSync(join(cache, "policy.json"), "{}")
        }
      }
      clearPolicyCache(home)
      for (const app of ["kilo", "kilo2"]) {
        expect(existsSync(join(home, "data", app, "managed-permissions-v1"))).toBe(false)
        expect(existsSync(join(home, "data", app, "managed-permissions"))).toBe(false)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("serves authenticated policy documents, ETag revalidation, and policy modes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-server-"))
    const fixture = startManagedPolicyFixture({ home: join(dir, "home"), workspace: join(dir, "workspace") })
    try {
      const token = await issueToken(fixture, organizationID)
      const url = `${fixture.serverBase}/api/organizations/${organizationID}/policy/permission`
      const unauthorized = await fetch(url)
      expect(unauthorized.status).toBe(401)
      const first = await fetch(url, { headers: { authorization: `Bearer ${token.access_token}` } })
      expect(first.status).toBe(200)
      expect(first.headers.get("etag")).toBe('"rev-1"')
      const document = (await first.json()) as Record<string, unknown>
      expect(document).toMatchObject({ schema_version: 2, managed: true, revision: 1, max_age_seconds: 300 })
      expect(fixture.policyFetches()).toEqual([1])
      const revalidated = await fetch(url, {
        headers: { authorization: `Bearer ${token.access_token}`, "if-none-match": '"rev-1"' },
      })
      expect(revalidated.status).toBe(304)

      const wrongOrg = await fetch(
        `${fixture.serverBase}/api/organizations/${secondOrganizationID}/policy/permission`,
        { headers: { authorization: `Bearer ${token.access_token}` } },
      )
      expect(wrongOrg.status).toBe(403)

      const mcpCase = buildManagedPolicyManifest().cases.find((row) => row.id === "MCP-13-url-allow")
      if (!mcpCase || mcpCase.kind !== "chat") throw new Error("Missing MCP-13-url-allow")
      fixture.setPolicy(mcpCase.policy)
      const resolved = await fetch(url, { headers: { authorization: `Bearer ${token.access_token}` } })
      const resolvedText = await resolved.text()
      expect(resolvedText).toContain(fixture.mcpUrl("catalog"))
      expect(resolvedText).not.toContain("$MCP_CATALOG_URL")

      fixture.setPolicy({ kind: "update-required" })
      const update = (await fetch(url, { headers: { authorization: `Bearer ${token.access_token}` } }).then((response) =>
        response.json(),
      )) as Record<string, unknown>
      expect(update.schema_version).toBe(3)

      fixture.setPolicy({ kind: "disabled", maxAgeSeconds: 7 })
      const disabled = (await fetch(url, { headers: { authorization: `Bearer ${token.access_token}` } }).then((response) =>
        response.json(),
      )) as Record<string, unknown>
      expect(disabled).toMatchObject({ schema_version: 1, managed: false, policy: {}, max_age_seconds: 7 })

      fixture.setPolicy({ kind: "unavailable" })
      const unavailable = await fetch(url, { headers: { authorization: `Bearer ${token.access_token}` } })
      expect(unavailable.status).toBe(503)
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("scripts chat completions, models, MCP tools, and organization switch tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-chat-"))
    const fixture = startManagedPolicyFixture({
      home: join(dir, "home"),
      workspace: join(dir, "workspace"),
      options: { multiOrganization: true, applyPatch: true },
    })
    try {
      const token = await issueToken(fixture, organizationID)
      const models = (await fetch(`${fixture.serverBase}/api/v1/models`, {
        headers: { authorization: `Bearer ${token.access_token}` },
      }).then((response) => response.json())) as { data: Array<{ id: string }> }
      expect(models.data.map((model) => model.id)).toEqual(["kilo-auto/free", "gpt-5-codex"])

      const tools = [
        {
          type: "function",
          function: {
            name: "shell",
            parameters: {
              type: "object",
              properties: { command: { type: "string" }, description: { type: "string" } },
              required: ["command", "description"],
            },
          },
        },
      ]
      fixture.setScript([
        { kind: "tool", tool: "bash", args: { command: "echo hi", description: "probe" } },
        { kind: "text", text: "Finished BIN-01-neutral.", usage: { input: 10, output: 2 } },
      ])
      const call = await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "go" }], tools }),
      })
      expect(call.status).toBe(200)
      const firstTurn = await chatBody(call)
      const toolChunk = firstTurn.chunks.find((chunk) => {
        const choices = chunk.choices as Array<{ delta?: { tool_calls?: unknown } }> | undefined
        return Array.isArray(choices?.[0]?.delta?.tool_calls)
      })
      expect(toolChunk).toBeDefined()
      expect(firstTurn.text).toContain('"name":"shell"')
      expect(firstTurn.text).toContain("echo hi")

      const second = await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
        body: JSON.stringify({
          messages: [
            { role: "user", content: "go" },
            { role: "assistant", content: null, tool_calls: [] },
            { role: "tool", content: "done" },
          ],
          tools,
        }),
      })
      const secondTurn = await chatBody(second)
      expect(secondTurn.text).toContain("Finished BIN-01-neutral.")
      expect(fixture.modelRequests()).toBe(2)

      fixture.setScript([{ kind: "tool", tool: "missing_tool", args: "auto" }])
      const missing = await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "go" }], tools }),
      })
      expect((await chatBody(missing)).text).toContain("[E2E_NOT_AVAILABLE:missing_tool]")
      expect(fixture.missingTools()).toEqual(["missing_tool"])

      const listed = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
      const listedJson = (await listed.json()) as { result: { tools: Array<{ name: string }> } }
      expect(listedJson.result.tools.map((tool) => tool.name)).toEqual(["search", "private", "review"])
      const mcpCall = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "search", arguments: { query: "policy" } },
        }),
      })
      expect(mcpCall.status).toBe(200)
      expect(fixture.mcpCalls()).toEqual([{ server: "catalog", tool: "search", arguments: { query: "policy" } }])

      const authorize = new URL(`${fixture.serverBase}/authorize`)
      authorize.searchParams.set("redirect_uri", `${fixture.serverBase}/callback`)
      authorize.searchParams.set("state", "state-1")
      authorize.searchParams.set("org", secondOrganizationID)
      const approved = new URL(fixture.authorizeBrowser(authorize.href, "approve"))
      expect(approved.searchParams.get("iss")).toBe(fixture.env.KILO_CLI_UTS_DEV_ISSUER)
      expect(approved.searchParams.get("state")).toBe("state-1")
      const code = approved.searchParams.get("code")
      if (!code) throw new Error("Missing authorization code")
      const exchanged = (await fetch(`${fixture.env.KILO_CLI_UTS_DEV_ISSUER}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code }),
      }).then((response) => response.json())) as { access_token: string; scope: string }
      expect(exchanged.scope).toBe("kilo-api:permission-policy.read")
      const denied = new URL(fixture.authorizeBrowser(authorize.href, "deny"))
      expect(denied.searchParams.get("error")).toBe("access_denied")
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("serves scoped Cloud session fixture endpoints", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-cloud-"))
    const fixture = startManagedPolicyFixture({ home: join(dir, "home"), workspace: join(dir, "workspace") })
    try {
      const token = await issueToken(fixture, organizationID)
      const scoped = await scopedRefresh(
        fixture.env.KILO_CLI_UTS_DEV_ISSUER,
        token.refresh_token,
        "kilo-api:permission-policy.read kilo-api:cloud-agent.sessions.read",
      )
      fixture.setCloudSessions([
        {
          id: "ses_org",
          organization: organizationID,
          title: "Org history",
          messages: [{ id: "msg_1", role: "user", text: "hello" }],
        },
        {
          id: "ses_personal",
          organization: null,
          title: "Personal history",
          messages: [],
        },
      ])
      const input = encodeURIComponent(
        JSON.stringify({ json: { organization_id: organizationID, limit: 10 }, meta: { values: [] } }),
      )
      const listed = await fetch(`${fixture.serverBase}/api/trpc/cliSessionsV2.list?input=${input}`, {
        headers: { authorization: `Bearer ${scoped.access_token}` },
      })
      expect(listed.status).toBe(200)
      expect((await listed.text()).length).toBeGreaterThan(0)
      const messageInput = encodeURIComponent(
        JSON.stringify({ json: { session_id: "ses_org", organization_id: organizationID } }),
      )
      const messages = await fetch(`${fixture.serverBase}/api/trpc/cliSessionsV2.getSessionMessages?input=${messageInput}`, {
        headers: { authorization: `Bearer ${scoped.access_token}` },
      })
      expect(messages.status).toBe(200)
      expect(fixture.cloudCalls().map((call) => call.status)).toEqual([200, 200])
      expect(fixture.cloudExports()[0]?.payload).toMatchObject({ info: { id: "ses_org" } })

      const unscoped = await fetch(`${fixture.serverBase}/api/trpc/cliSessionsV2.list?input=${input}`, {
        headers: { authorization: `Bearer ${token.access_token}` },
      })
      expect(unscoped.status).toBe(403)

      const profile = (await fetch(`${fixture.serverBase}/api/profile`, {
        headers: { authorization: `Bearer ${token.access_token}` },
      }).then((response) => response.json())) as { user: { id: string }; organizations: unknown[] }
      expect(profile.user.id).toBe("managed-policy-member")
      expect(profile.organizations).toHaveLength(1)
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
