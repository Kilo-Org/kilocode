import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, normalize } from "node:path"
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

function fixtureLayout(dir: string) {
  const root = join(dir, "project")
  const workspace = join(root, "workspace")
  prepareWorkspace(workspace, root)
  return { home: join(dir, "home"), root, workspace }
}

function fixtureConfig(fixture: ReturnType<typeof startManagedPolicyFixture>): Record<string, any> {
  return JSON.parse(fixture.env.KILO_CONFIG_CONTENT) as Record<string, any>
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
  }).then((response) => response.json())) as {
    access_token: string
    refresh_token: string
    scope: string
  }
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
    .map((line) => JSON.parse(line.slice(6)) as {
      choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: string } }> } }>
    })
  const names: string[] = []
  const args: string[] = []
  let content = ""
  for (const chunk of chunks) {
    const delta = chunk.choices?.[0]?.delta
    if (typeof delta?.content === "string") content += delta.content
    for (const call of delta?.tool_calls ?? []) {
      if (typeof call.function?.name === "string") names.push(call.function.name)
      if (typeof call.function?.arguments === "string") args.push(call.function.arguments)
    }
  }
  return { text, chunks, name: names.join(""), args: args.join(""), content }
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (output: string) => boolean,
  timeoutMs: number,
) {
  const decoder = new TextDecoder()
  let output = ""
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out waiting for stdio output")), timeoutMs)
  })
  try {
    while (!predicate(output)) {
      const next = await Promise.race([reader.read(), timeout])
      if (next.done) break
      output += decoder.decode(next.value)
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
  return output
}

describe("managed policy loopback fixture", () => {
  test("uses boundary home isolation and v2 config for apply-patch, custom tools, and MCP code mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const layout = fixtureLayout(dir)
    const fixture = startManagedPolicyFixture({ home: layout.home, workspace: layout.workspace })
    const patchHome = join(dir, "patch-home")
    const patchWorkspace = join(layout.root, "patch-workspace")
    prepareWorkspace(patchWorkspace, layout.root)
    const patch = startManagedPolicyFixture({
      home: patchHome,
      workspace: patchWorkspace,
      options: { applyPatch: true },
    })
    const custom = startManagedPolicyFixture({
      home: join(dir, "custom-home"),
      workspace: join(layout.root, "custom-workspace"),
      options: { customTools: true },
    })
    const codeMode = startManagedPolicyFixture({
      home: join(dir, "code-home"),
      workspace: join(layout.root, "code-workspace"),
      options: { mcpCodeMode: true },
    })
    try {
      expect(fixture.env.HOME).toBe(layout.home)
      expect(fixture.env.USERPROFILE).toBe(layout.home)
      expect(fixture.env.APPDATA).toBe(join(layout.home, "AppData", "Roaming"))
      expect(fixture.env.LOCALAPPDATA).toBe(join(layout.home, "AppData", "Local"))
      expect(fixture.env.XDG_CONFIG_HOME).toBe(join(layout.home, "config"))
      expect(fixture.env.KILO_TEST_HOME).toBeUndefined()
      expect(fixture.env.KILO_NO_DAEMON).toBeUndefined()
      expect(fixture.env.KILO_DISABLE_PROJECT_CONFIG).toBeUndefined()
      expect(fixture.env.KILO_AGENT_MANAGER_HOST).toBe("1")
      expect(fixture.env.KILO_BROWSER_BROKER_URL).toStartWith("http://127.0.0.1:")
      expect(fixture.env.KILO_NOTEBOOK_BROKER_URL).toBe(fixture.env.KILO_BROWSER_BROKER_URL)
      expect(fixture.env.KILO_FAKE_BROWSER_LOG).toBe(fixture.browserLog)
      expect(fixture.env.KILO_AI_GATEWAY_URL).toBe(`${fixture.serverBase}/api/v1`)
      const browserModeEnv = (fixture.env as Record<string, string | undefined>).KILO_VSCODE_REMOTE
      if (process.platform === "win32") expect(browserModeEnv).toBe("1")
      else expect(browserModeEnv).toBeUndefined()

      const config = fixtureConfig(fixture)
      expect(config.model).toBe("kilo/kilo-auto/free")
      expect(config.experimental).toEqual({ full_codemode: false, image_generate: true })
      expect(config.indexing).toEqual({ enabled: true })
      expect(config.plugin).toBeUndefined()
      expect(config.plugins).toBeUndefined()
      expect(config.mcp.catalog).toEqual({
        type: "remote",
        url: fixture.mcpUrl("catalog"),
        oauth: false,
        codemode: false,
      })
      expect(config.mcp.other.codemode).toBe(false)

      const patchConfig = fixtureConfig(patch)
      expect(patchConfig.model).toBe(applyPatchModel)
      expect(patchConfig.mcp.catalog.codemode).toBe(false)
      expect(existsSync(join(layout.home, "config", "kilo", "kilo.json"))).toBe(false)
      expect(existsSync(join(layout.home, "config", "kilo2", "kilo2.json"))).toBe(false)
      expect(JSON.parse(readFileSync(join(patchHome, "config", "kilo2", "kilo2.json"), "utf8"))).toEqual({
        model: applyPatchModel,
      })

      const customConfig = fixtureConfig(custom)
      expect(customConfig.plugins).toEqual([join(layout.root, "managed-policy-plugin")])
      expect(existsSync(join(layout.root, "managed-policy-plugin", "index.ts"))).toBe(true)

      expect(fixtureConfig(codeMode).mcp.catalog.codemode).toBe(true)
      expect(fixtureConfig(codeMode).mcp.other.codemode).toBe(true)

      expect(managedPolicyModelCatalog().map((model) => model.id)).toEqual(["kilo-auto/free", "kilo-image"])
      expect(managedPolicyModelCatalog(true).map((model) => model.id)).toEqual([
        "kilo-auto/free",
        "gpt-5-codex",
        "kilo-image",
      ])
      expect(managedPolicyModelCatalog(true).find((model) => model.id === "gpt-5-codex")?.opencode?.family).toBe("gpt")
      expect(managedPolicyModelCatalog().find((model) => model.id === "kilo-image")?.architecture).toEqual({
        input_modalities: ["text", "image"],
        output_modalities: ["image"],
      })
      expect(managedPolicyModelCatalog().find((model) => model.id === "kilo-image")?.supported_parameters).toEqual([
        "temperature",
      ])
      expect(fixture.serverBase).toStartWith("http://127.0.0.1:")
      expect(fixture.mcpUrl("catalog")).toStartWith("http://127.0.0.1:")
      expect(fixture.mcpUrl("catalog")).not.toBe(fixture.serverBase)
    } finally {
      codeMode.stop()
      custom.stop()
      patch.stop()
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("starts loopback servers, runs the stdio MCP fixture, and logs browser launches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const layout = fixtureLayout(dir)
    const fixture = startManagedPolicyFixture({
      home: layout.home,
      workspace: layout.workspace,
      options: { stdioMcp: true },
    })
    try {
      const entry = stdioFixture(fixtureConfig(fixture))
      if (!entry) throw new Error("Missing stdio MCP fixture command")
      expect(existsSync(entry)).toBe(true)
      expect(entry.replaceAll("\\", "/")).toEndWith(
        "packages/kilo-e2e/src/managed-policy/fixture/mcp-lifecycle-stdio.ts",
      )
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
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "current_directory", arguments: {} },
          })}\n`,
        )
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: { name: "unknown_tool", arguments: {} },
          })}\n`,
        )
        await child.stdin.flush()
        const reader = child.stdout.getReader()
        const listed = await readUntil(reader, (output) => output.includes('"id":4'), 5000)
        const messages = listed
          .split("\n")
          .filter((line) => line.trim().startsWith("{"))
          .map((line) => JSON.parse(line) as { id?: number; result?: any; error?: { message?: string } })
        const tools = messages.find((message) => message.id === 2)
        const call = messages.find((message) => message.id === 3)
        const unknown = messages.find((message) => message.id === 4)
        expect(tools?.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["current_directory"])
        expect(call?.result.content[0].text).toBe(process.cwd())
        expect(unknown?.error?.message).toContain("Unknown tool")
      } finally {
        child.kill()
      }

      const shim = join(layout.home, "bin", "open")
      if (process.platform === "win32") {
        expect(existsSync(shim)).toBe(true)
        expect(fixture.env.KILO_VSCODE_REMOTE).toBe("1")
      } else {
        const launched = Bun.spawnSync([shim, "--", "https://example.test/open"], {
          env: fixture.env,
          stdout: "ignore",
          stderr: "ignore",
        })
        expect(launched.exitCode).toBe(0)
        expect(readFileSync(fixture.browserLog, "utf8")).toBe("https://example.test/open")
      }
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("prepares an isolated workspace with v2 project plugins and clears cached policy documents", () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-workspace-"))
    const layout = fixtureLayout(dir)
    const { home, root, workspace } = layout
    try {
      expect(readFileSync(join(workspace, "src", "allowed.txt"), "utf8")).toContain("hello from allowed")
      expect(readFileSync(join(root, "outside", "outside.txt"), "utf8")).toContain("outside workspace")
      expect(readFileSync(join(workspace, "docs", "private.md"), "utf8")).toContain("private docs")
      expect(existsSync(join(workspace, ".kilo"))).toBe(false)
      expect(existsSync(join(workspace, ".kilo2", "tools"))).toBe(false)
      const projectPlugin = readFileSync(join(workspace, ".kilo2", "plugins", "local.ts"), "utf8")
      expect(projectPlugin).toContain('Plugin.define({')
      expect(projectPlugin).toContain('name: "lint_file"')
      expect(projectPlugin).toContain('name: "lint_plugin_local"')
      expect(projectPlugin).toContain(JSON.stringify(join(workspace, "file")))
      expect(projectPlugin).not.toContain("args: {}")
      expect(projectPlugin).toContain("options: { codemode: false }")
      expect(projectPlugin).toContain("return { content:")
      expect(projectPlugin).not.toContain("output:")
      const configPlugin = readFileSync(join(root, "managed-policy-plugin", "index.ts"), "utf8")
      expect(configPlugin).toContain('name: "lint_plugin"')
      expect(configPlugin).toContain("options: { codemode: false }")
      expect(configPlugin).toContain("return { content:")
      expect(configPlugin).not.toContain("output:")
      expect(configPlugin).toContain(JSON.stringify(join(workspace, "plugin")))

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
    const layout = fixtureLayout(dir)
    const fixture = startManagedPolicyFixture({ home: layout.home, workspace: layout.workspace })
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

  test("serves model catalogs for anonymous and organization routes plus session-sync checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-catalog-"))
    const layout = fixtureLayout(dir)
    const fixture = startManagedPolicyFixture({
      home: layout.home,
      workspace: layout.workspace,
      options: { multiOrganization: true },
    })
    try {
      const anonymous = await fetch(`${fixture.serverBase}/api/v1/models`)
      expect(anonymous.status).toBe(200)
      expect(((await anonymous.json()) as { data: Array<{ id: string }> }).data.map((model) => model.id)).toEqual([
        "kilo-auto/free",
        "kilo-image",
      ])
      for (const path of [
        `/api/v1/organizations/${organizationID}/models`,
        `/api/organizations/${organizationID}/models`,
      ]) {
        const response = await fetch(`${fixture.serverBase}${path}`)
        expect(response.status).toBe(200)
        expect(((await response.json()) as { data: unknown[] }).data.length).toBe(2)
      }
      const unknown = await fetch(`${fixture.serverBase}/api/v1/organizations/unknown/models`)
      expect(unknown.status).toBe(404)

      const orgToken = await issueToken(fixture, organizationID)
      const bound = await fetch(`${fixture.serverBase}/api/organizations/${organizationID}`, {
        headers: { authorization: `Bearer ${orgToken.access_token}` },
      })
      expect(bound.status).toBe(200)
      expect(await bound.json()).toEqual({
        id: organizationID,
        name: "Managed Policy E2E",
        settings: { localSessionSync: "allow" },
      })
      const wrongBound = await fetch(`${fixture.serverBase}/api/organizations/${secondOrganizationID}`, {
        headers: { authorization: `Bearer ${orgToken.access_token}` },
      })
      expect(wrongBound.status).toBe(403)

      const personal = await issueToken(fixture)
      const input = encodeURIComponent(JSON.stringify({ organizationId: organizationID }))
      const member = await fetch(`${fixture.serverBase}/api/trpc/organizations.withMembers?input=${input}`, {
        headers: { authorization: `Bearer ${personal.access_token}` },
      })
      expect(member.status).toBe(200)
      expect(await member.json()).toEqual({
        result: { data: { id: organizationID, name: "Managed Policy E2E", settings: { localSessionSync: "allow" } } },
      })
      const unknownMember = await fetch(
        `${fixture.serverBase}/api/trpc/organizations.withMembers?input=${encodeURIComponent(JSON.stringify({ organizationId: "missing" }))}`,
        { headers: { authorization: `Bearer ${personal.access_token}` } },
      )
      expect(unknownMember.status).toBe(404)
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("enforces device-code consumption, revocation, and expiry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-tokens-"))
    const layout = fixtureLayout(dir)
    const fixture = startManagedPolicyFixture({ home: layout.home, workspace: layout.workspace })
    try {
      const issuer = fixture.env.KILO_CLI_UTS_DEV_ISSUER
      const device = (await fetch(`${issuer}/device_authorization`, {
        method: "POST",
        body: new URLSearchParams({ org: organizationID }),
      }).then((response) => response.json())) as { device_code: string }
      const form = new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: device.device_code,
      })
      const issued = (await fetch(`${issuer}/token`, { method: "POST", body: form }).then((response) =>
        response.json(),
      )) as { access_token: string; refresh_token: string }
      const replay = await fetch(`${issuer}/token`, { method: "POST", body: form })
      expect(replay.status).toBe(400)
      expect(await replay.json()).toEqual({ error: "invalid_grant" })

      const introspected = (await fetch(`${issuer}/introspect`, {
        method: "POST",
        body: new URLSearchParams({ token: issued.refresh_token }),
      }).then((response) => response.json())) as { active: boolean; exp: number }
      expect(introspected.active).toBe(true)
      expect(introspected.exp).toBeGreaterThan(Math.floor(Date.now() / 1000))

      const revoked = await fetch(`${issuer}/revoke`, {
        method: "POST",
        body: new URLSearchParams({ token: issued.refresh_token }),
      })
      expect(revoked.status).toBe(200)
      const afterRevoke = (await fetch(`${issuer}/introspect`, {
        method: "POST",
        body: new URLSearchParams({ token: issued.refresh_token }),
      }).then((response) => response.json())) as { active: boolean }
      expect(afterRevoke.active).toBe(false)
      const revokedAccess = await fetch(`${fixture.serverBase}/api/profile`, {
        headers: { authorization: `Bearer ${issued.access_token}` },
      })
      expect(revokedAccess.status).toBe(401)

      const second = await issueToken(fixture, organizationID)
      fixture.expireCredentials()
      const expiredRefresh = await fetch(`${issuer}/token`, {
        method: "POST",
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: second.refresh_token }),
      })
      expect(expiredRefresh.status).toBe(400)
      const expiredAccess = await fetch(`${fixture.serverBase}/api/profile`, {
        headers: { authorization: `Bearer ${second.access_token}` },
      })
      expect(expiredAccess.status).toBe(401)
      const expiredIntrospect = (await fetch(`${issuer}/introspect`, {
        method: "POST",
        body: new URLSearchParams({ token: second.refresh_token }),
      }).then((response) => response.json())) as { active: boolean }
      expect(expiredIntrospect.active).toBe(false)

      const expiredDevice = (await fetch(`${issuer}/device_authorization`, {
        method: "POST",
        body: new URLSearchParams({ org: organizationID }),
      }).then((response) => response.json())) as { device_code: string }
      fixture.expireCredentials()
      const expiredDeviceToken = await fetch(`${issuer}/token`, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: expiredDevice.device_code,
        }),
      })
      expect(expiredDeviceToken.status).toBe(400)
      expect(await expiredDeviceToken.json()).toEqual({ error: "expired_token" })

      const authorize = new URL(`${fixture.serverBase}/authorize`)
      authorize.searchParams.set("redirect_uri", `${fixture.serverBase}/callback`)
      authorize.searchParams.set("state", "s")
      authorize.searchParams.set("org", organizationID)
      const callback = new URL(fixture.authorizeBrowser(authorize.href, "approve"))
      const code = callback.searchParams.get("code")
      if (!code) throw new Error("Missing authorization code")
      const exchangeForm = new URLSearchParams({ grant_type: "authorization_code", code })
      const exchanged = await fetch(`${issuer}/token`, { method: "POST", body: exchangeForm })
      expect(exchanged.status).toBe(200)
      const replayCode = await fetch(`${issuer}/token`, { method: "POST", body: exchangeForm })
      expect(replayCode.status).toBe(400)

      const expiring = new URL(fixture.authorizeBrowser(authorize.href, "approve"))
      const expiringCode = expiring.searchParams.get("code")
      if (!expiringCode) throw new Error("Missing authorization code")
      fixture.expireCredentials()
      const expiredCode = await fetch(`${issuer}/token`, {
        method: "POST",
        body: new URLSearchParams({ grant_type: "authorization_code", code: expiringCode }),
      })
      expect(expiredCode.status).toBe(400)
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("scripts chat completions with v2 argument translation, models, MCP, and org switch tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-chat-"))
    const layout = fixtureLayout(dir)
    const fixture = startManagedPolicyFixture({
      home: layout.home,
      workspace: layout.workspace,
      options: { multiOrganization: true, applyPatch: true },
    })
    try {
      const token = await issueToken(fixture, organizationID)
      const models = (await fetch(`${fixture.serverBase}/api/v1/models`, {
        headers: { authorization: `Bearer ${token.access_token}` },
      }).then((response) => response.json())) as { data: Array<{ id: string }> }
      expect(models.data.map((model) => model.id)).toEqual(["kilo-auto/free", "gpt-5-codex", "kilo-image"])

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
        {
          type: "function",
          function: {
            name: "read",
            parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          },
        },
        {
          type: "function",
          function: {
            name: "subagent",
            parameters: {
              type: "object",
              properties: { agent: { type: "string" }, description: { type: "string" }, prompt: { type: "string" } },
              required: ["agent", "description", "prompt"],
            },
          },
        },
        {
          type: "function",
          function: {
            name: "skill",
            parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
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
      expect(firstTurn.name).toBe("shell")
      expect(JSON.parse(firstTurn.args)).toMatchObject({ command: "echo hi", description: "probe" })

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
      expect(secondTurn.content).toContain("Finished BIN-01-neutral.")
      expect(fixture.modelRequests()).toBe(2)

      fixture.setScript([{ kind: "tool", tool: "read", args: { filePath: "$WS/src/allowed.txt" } }])
      const read = await chatBody(
        await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ messages: [{ role: "user", content: "go" }], tools }),
        }),
      )
      expect(read.name).toBe("read")
      expect(normalize((JSON.parse(read.args) as { path: string }).path)).toBe(
        normalize(join(layout.workspace, "src", "allowed.txt")),
      )

      fixture.setScript([{ kind: "tool", tool: "task", args: "auto" }])
      const task = await chatBody(
        await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ messages: [{ role: "user", content: "go" }], tools }),
        }),
      )
      expect(task.name).toBe("subagent")
      expect(JSON.parse(task.args)).toMatchObject({
        agent: "general",
        description: "managed policy probe",
        prompt: "Run the managed policy probe.",
      })

      fixture.setScript([{ kind: "tool", tool: "skill", args: { name: "kilo-config" } }])
      const skill = await chatBody(
        await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ messages: [{ role: "user", content: "go" }], tools }),
        }),
      )
      expect(skill.name).toBe("skill")
      expect(JSON.parse(skill.args)).toEqual({ id: "kilo-config" })

      fixture.setScript([{ kind: "tool", tool: "missing_tool", args: "auto" }])
      const missing = await chatBody(
        await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ messages: [{ role: "user", content: "go" }], tools }),
        }),
      )
      expect(missing.content).toContain("[E2E_NOT_AVAILABLE:missing_tool]")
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

      const parseError = await fetch(fixture.mcpUrl("catalog"), { method: "POST", body: "{not-json" })
      expect(parseError.status).toBe(400)
      expect(await parseError.json()).toMatchObject({ error: { code: -32700 } })
      const invalidRequest = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "abc" }),
      })
      expect(invalidRequest.status).toBe(200)
      expect(await invalidRequest.json()).toMatchObject({ id: "abc", error: { code: -32600 } })
      const batch = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([]),
      })
      expect(await batch.json()).toMatchObject({ id: null, error: { code: -32600 } })
      const wrongVersion = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "1.0", id: "v", method: "tools/list" }),
      })
      expect(await wrongVersion.json()).toMatchObject({ id: "v", error: { code: -32600 } })
      const notification = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      })
      expect(notification.status).toBe(202)
      const malformedNotification = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "notifications/unknown" }),
      })
      expect(malformedNotification.status).toBe(200)
      expect(await malformedNotification.json()).toMatchObject({ id: 9, error: { code: -32601 } })
      const unknownTool = await fetch(fixture.mcpUrl("catalog"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: { name: "unknown", arguments: {} },
        }),
      })
      expect(await unknownTool.json()).toMatchObject({ id: 10, error: { code: -32602 } })
      expect(fixture.mcpCalls()).toHaveLength(1)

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

  test("serves scoped Cloud session fixture endpoints with organization filtering", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-cloud-"))
    const layout = fixtureLayout(dir)
    const fixture = startManagedPolicyFixture({
      home: layout.home,
      workspace: layout.workspace,
      options: { multiOrganization: true },
    })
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
          messages: [
            { id: "msg_1", role: "user", text: "hello" },
            { id: "msg_2", role: "assistant", text: "hi", parentID: "msg_1" },
          ],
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
      const listedJson = (await listed.json()) as {
        result: { data: { json: { cliSessions: Array<Record<string, unknown>>; nextCursor: null } } }
      }
      expect(listedJson.result.data.json.nextCursor).toBeNull()
      expect(listedJson.result.data.json.cliSessions.map((row) => row.session_id)).toEqual([
        "ses_org",
        "ses_personal",
      ])
      expect(listedJson.result.data.json.cliSessions[0]).toMatchObject({
        title: "Org history",
        version: 1,
      })
      expect(listedJson.result.data.json.cliSessions[0]).toHaveProperty("created_at")
      expect(listedJson.result.data.json.cliSessions[0]).toHaveProperty("updated_at")

      const secondToken = await issueToken(fixture, secondOrganizationID)
      const secondScoped = await scopedRefresh(
        fixture.env.KILO_CLI_UTS_DEV_ISSUER,
        secondToken.refresh_token,
        "kilo-api:permission-policy.read kilo-api:cloud-agent.sessions.read",
      )
      const secondList = await fetch(`${fixture.serverBase}/api/trpc/cliSessionsV2.list?input=${input}`, {
        headers: { authorization: `Bearer ${secondScoped.access_token}` },
      })
      const secondJson = (await secondList.json()) as {
        result: { data: { json: { cliSessions: Array<Record<string, unknown>> } } }
      }
      expect(secondJson.result.data.json.cliSessions.map((row) => row.session_id)).toEqual(["ses_personal"])

      const messageInput = encodeURIComponent(
        JSON.stringify({ json: { session_id: "ses_org", organization_id: organizationID } }),
      )
      const messages = await fetch(
        `${fixture.serverBase}/api/trpc/cliSessionsV2.getSessionMessages?input=${messageInput}`,
        { headers: { authorization: `Bearer ${scoped.access_token}` } },
      )
      expect(messages.status).toBe(200)
      const messageJson = (await messages.json()) as {
        result: { data: { json: { info: { id: string }; messages: Array<{ info: { role: string } }> } } }
      }
      expect(messageJson.result.data.json.info.id).toBe("ses_org")
      expect(messageJson.result.data.json.messages.some((row) => row.info.role === "assistant")).toBe(true)
      expect(fixture.cloudCalls().map((call) => call.status)).toEqual([200, 200, 200])
      expect(fixture.cloudExports()[0]?.payload).toMatchObject({ info: { id: "ses_org" } })

      const unscoped = await fetch(`${fixture.serverBase}/api/trpc/cliSessionsV2.list?input=${input}`, {
        headers: { authorization: `Bearer ${token.access_token}` },
      })
      expect(unscoped.status).toBe(403)

      const profile = (await fetch(`${fixture.serverBase}/api/profile`, {
        headers: { authorization: `Bearer ${token.access_token}` },
      }).then((response) => response.json())) as { user: { id: string }; organizations: unknown[] }
      expect(profile.user.id).toBe("managed-policy-member")
      expect(profile.organizations).toHaveLength(2)
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
