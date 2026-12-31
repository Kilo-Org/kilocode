import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { resolveManagedPolicyContext, type ManagedPolicyContext } from "../src/managed-policy/context"
import { organizationID, prepareWorkspace, startManagedPolicyFixture } from "../src/managed-policy/fixture"
import {
  validateManagedPolicyManifest,
  type ManifestCase,
  type ManifestChatCase,
  type ManifestUiCase,
} from "../src/managed-policy/manifest"

const tokenMarkers = ["$BASE", "$MCP_CATALOG_URL", "$MCP_OTHER_URL", "$WS", "$ROOT"]
const v2Aliases: Record<string, string> = { bash: "shell", task: "subagent", apply_patch: "patch" }

function assertNoTokens(value: unknown) {
  const text = JSON.stringify(value)
  for (const marker of tokenMarkers) expect(text).not.toContain(marker)
}

function compilePattern(pattern: { source: string; flags: string }) {
  return new RegExp(pattern.source, pattern.flags)
}

function offeredToolName(tool: string) {
  if (v2Aliases[tool]) return v2Aliases[tool]
  const mcp = /^mcp:([^/]+)\/(.+)$/.exec(tool)
  if (mcp) return `${mcp[1]}_${mcp[2]}`
  return tool
}

function requiredTools(caseRow: ManifestChatCase) {
  if (caseRow.notApplicableWhenMissing) {
    return [
      {
        type: "function",
        function: { name: "read", parameters: { type: "object", properties: {} } },
      },
    ]
  }
  const step = caseRow.steps[0]
  if (!step || step.kind !== "tool") throw new Error(`Manifest chat case ${caseRow.id} has no tool step`)
  return [
    {
      type: "function",
      function: { name: offeredToolName(step.tool), parameters: { type: "object", properties: {} } },
    },
  ]
}

function chatMessages() {
  return [{ role: "user", content: "Run the managed policy manifest probe." }]
}

async function parseToolCall(response: Response) {
  const text = await response.text()
  const name: string[] = []
  const args: string[] = []
  let content = ""
  for (const block of text.split("\n\n")) {
    const line = block.trim()
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue
    const chunk = JSON.parse(line.slice(6)) as {
      choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: string } }> } }>
    }
    const delta = chunk.choices?.[0]?.delta
    if (typeof delta?.content === "string") content += delta.content
    for (const call of delta?.tool_calls ?? []) {
      if (typeof call.function?.name === "string") name.push(call.function.name)
      if (typeof call.function?.arguments === "string") args.push(call.function.arguments)
    }
  }
  return { text, name: name.join(""), args: args.join(""), content }
}

async function issueToken(fixture: ReturnType<typeof startManagedPolicyFixture>) {
  const issuer = fixture.env.KILO_CLI_UTS_DEV_ISSUER
  const device = (await fetch(`${issuer}/device_authorization`, {
    method: "POST",
    body: new URLSearchParams({ org: organizationID }),
  }).then((response) => response.json())) as { device_code: string }
  return (await fetch(`${issuer}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
    }),
  }).then((response) => response.json())) as { access_token: string }
}

function expectValidExpectations(row: ManifestCase) {
  if (row.kind === "chat") {
    compilePattern(row.expect.match)
    if (row.expect.avoid) compilePattern(row.expect.avoid)
    for (const pattern of [row.checks?.absent, row.checks?.present, row.checks?.toolResultPresent]) {
      if (pattern) compilePattern(pattern)
    }
  }
  if (row.kind === "ui") {
    for (const pattern of [
      row.expect.text,
      row.expect.errorCard,
      row.expect.absent,
      row.expect.textAfter,
      row.expect.absentAfter,
      row.expect.tooltip,
    ]) {
      if (pattern) compilePattern(pattern)
    }
  }
}

function fixtureContext(input: {
  fixture: ReturnType<typeof startManagedPolicyFixture>
  workspace: string
}): ManagedPolicyContext {
  return {
    base: input.fixture.serverBase,
    catalogUrl: input.fixture.mcpUrl("catalog"),
    otherUrl: input.fixture.mcpUrl("other"),
    workspace: input.workspace,
    root: dirname(input.workspace),
  }
}

async function fetchPolicy(input: {
  fixture: ReturnType<typeof startManagedPolicyFixture>
  token: string
  organization?: string
}): Promise<Response> {
  return fetch(`${input.fixture.serverBase}/api/organizations/${input.organization ?? organizationID}/policy/permission`, {
    headers: { authorization: `Bearer ${input.token}` },
  })
}

function assertPolicyDocument(input: {
  document: Record<string, unknown>
  row: ManifestUiCase | ManifestChatCase
  context: ManagedPolicyContext
}) {
  const policy = input.row.policy
  if (policy.kind !== "document") throw new Error(`Case ${input.row.id} does not carry a document policy`)
  const resolved = resolveManagedPolicyContext(policy, input.context)
  const served = input.document.policy as { agent_permissions?: { layers?: unknown }; client_configuration?: unknown }
  expect(input.document).toMatchObject({ schema_version: 2, managed: true })
  expect(served.agent_permissions?.layers).toEqual(resolved.layers?.length ? resolved.layers : [{ schema_version: 2 }])
  if (resolved.configuration) expect(served.client_configuration).toEqual(resolved.configuration)
  assertNoTokens(input.document)
}

describe("portable manifest end-to-end fixture flow", () => {
  test("drives all 106 published manifest cases through the loopback fixture", async () => {
    const manifest = validateManagedPolicyManifest(
      await Bun.file(new URL("../manifest/managed-policy.v1.json", import.meta.url)).json(),
    )
    expect(manifest.cases).toHaveLength(106)
    for (const row of manifest.cases) expectValidExpectations(row)

    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-manifest-e2e-"))
    const home = join(dir, "home")
    const workspace = join(dir, "workspace")
    prepareWorkspace(workspace, join(dir, "root"))
    const fixture = startManagedPolicyFixture({ home, workspace })
    try {
      const context = fixtureContext({ fixture, workspace })
      const token = await issueToken(fixture)
      let executed = 0
      for (const row of manifest.cases) {
        if (row.kind === "reload") continue
        if (row.kind === "ui") {
          if (row.policy.kind === "update-required") {
            fixture.setPolicy(row.policy)
            const response = await fetchPolicy({ fixture, token: token.access_token })
            expect(response.status).toBe(200)
            expect(await response.json()).toMatchObject({ schema_version: 3 })
            if (row.resolvePolicy) {
              fixture.setPolicy(row.resolvePolicy)
              const resolved = (await fetchPolicy({ fixture, token: token.access_token }).then((item) =>
                item.json(),
              )) as Record<string, unknown>
              expect(resolved).toMatchObject({ max_age_seconds: 120 })
              assertPolicyDocument({
                document: resolved,
                row: { ...row, policy: row.resolvePolicy },
                context,
              })
            }
            executed += 1
            continue
          }
          if (row.policy.kind === "unavailable") {
            fixture.setPolicy(row.policy)
            const response = await fetchPolicy({ fixture, token: token.access_token })
            expect(response.status).toBe(503)
            executed += 1
            continue
          }
          fixture.setPolicy(row.policy)
          const response = await fetchPolicy({ fixture, token: token.access_token })
          expect(response.status).toBe(200)
          const document = (await response.json()) as Record<string, unknown>
          assertPolicyDocument({ document, row, context })
          executed += 1
          continue
        }

        fixture.resetCounters()
        fixture.setPolicy(row.policy)
        const response = await fetchPolicy({ fixture, token: token.access_token })
        expect(response.status).toBe(200)
        const document = (await response.json()) as Record<string, unknown>
        assertPolicyDocument({ document, row, context })

        const step = row.steps[0]
        if (!step || step.kind !== "tool") throw new Error(`Case ${row.id} has no tool step`)
        fixture.setScript(row.steps)
        const completion = await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ messages: chatMessages(), tools: requiredTools(row) }),
        })
        expect(completion.status).toBe(200)
        const parsed = await parseToolCall(completion)
        if (row.notApplicableWhenMissing) {
          expect(parsed.content).toContain(`[E2E_NOT_AVAILABLE:${step.tool}]`)
          expect(fixture.missingTools()).toContain(step.tool)
          executed += 1
          continue
        }
        expect(parsed.name).toBe(offeredToolName(step.tool))
        const args = JSON.parse(parsed.args) as unknown
        assertNoTokens(args)
        if (step.tool.startsWith("mcp:")) {
          const [, server, tool] = /^mcp:([^/]+)\/(.+)$/.exec(step.tool) ?? []
          if (server && tool && server !== "local") {
            const call = await fetch(fixture.mcpUrl(server), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: tool, arguments: args },
              }),
            })
            expect(call.status).toBe(200)
            expect(fixture.mcpCalls()).toHaveLength(1)
            expect(fixture.mcpCalls()[0]).toMatchObject({ server, tool, arguments: args })
          }
        }
        executed += 1
      }
      expect(executed).toBe(102)
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("resolves every published manifest context token in policies and steps", async () => {
    const manifest = validateManagedPolicyManifest(
      await Bun.file(new URL("../manifest/managed-policy.v1.json", import.meta.url)).json(),
    )
    const root = join(tmpdir(), "kilo-policy-token-root")
    const workspace = join(root, "workspace")
    const context: ManagedPolicyContext = {
      base: "http://127.0.0.1:4100",
      catalogUrl: "http://127.0.0.1:4101/mcp/catalog",
      otherUrl: "http://127.0.0.1:4101/mcp/other",
      workspace,
      root,
    }
    let resolvedCases = 0
    for (const row of manifest.cases) {
      if (row.kind === "reload") continue
      const raw = {
        policy: row.policy,
        steps: row.kind === "chat" ? row.steps : undefined,
        resolvePolicy: row.kind === "ui" ? row.resolvePolicy : undefined,
      }
      const rawText = JSON.stringify(raw)
      const resolved = resolveManagedPolicyContext(raw, context)
      assertNoTokens(resolved)
      const resolvedText = JSON.stringify(resolved)
      if (rawText.includes("$MCP_CATALOG_URL")) expect(resolvedText).toContain(context.catalogUrl)
      if (rawText.includes("$BASE")) expect(resolvedText).toContain(context.base)
      if (rawText.includes("$WS")) expect(resolvedText).toContain(workspace)
      resolvedCases += 1
    }
    expect(resolvedCases).toBe(102)
  })
})
