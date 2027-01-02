import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { resolveManagedPolicyContext, type ManagedPolicyContext } from "../src/managed-policy/context"
import {
  organizationID,
  prepareWorkspace,
  sideEffect,
  startManagedPolicyFixture,
} from "../src/managed-policy/fixture"
import {
  validateManagedPolicyManifest,
  type ManifestCase,
  type ManifestChatCase,
  type ManifestUiCase,
} from "../src/managed-policy/manifest"
import type { FixtureOptions } from "../src/managed-policy/types"
import {
  V2_TOOL_SUPPORT,
  v2CaseSupport,
  v2FixtureOptionsForCase,
  v2ToolNames,
  v2ToolSchema,
} from "../src/managed-policy/v2-compat"

const tokenMarkers = ["$BASE", "$MCP_CATALOG_URL", "$MCP_OTHER_URL", "$WS", "$ROOT"]

type ToolContract = { name: string; direct: boolean; required: string[] }

// Independent of the production compatibility tables: a mapping change must be reflected here and must match v2's
// direct-tool registration mode and required input fields.
const v2Contract: Record<string, ToolContract> = {
  read: { name: "read", direct: true, required: ["path"] },
  edit: { name: "edit", direct: true, required: ["path", "oldString", "newString"] },
  write: { name: "write", direct: true, required: ["path", "content"] },
  apply_patch: { name: "patch", direct: true, required: ["patchText"] },
  bash: { name: "shell", direct: true, required: ["command"] },
  webfetch: { name: "webfetch", direct: true, required: ["url"] },
  websearch: { name: "websearch", direct: true, required: ["query"] },
  glob: { name: "glob", direct: true, required: ["pattern"] },
  grep: { name: "grep", direct: true, required: ["pattern"] },
  task: { name: "subagent", direct: true, required: ["agent", "description", "prompt"] },
  skill: { name: "skill", direct: true, required: ["id"] },
  todowrite: { name: "todowrite", direct: true, required: ["todos"] },
  question: { name: "question", direct: true, required: ["questions"] },
  browser_open: { name: "browser_open", direct: true, required: ["url"] },
  notebook_read: { name: "notebook_read", direct: true, required: ["path"] },
  semantic_search: { name: "semantic_search", direct: true, required: ["query"] },
  execute: { name: "execute", direct: true, required: ["code"] },
  lint_plugin: { name: "lint_plugin", direct: true, required: [] },
  lint_file: { name: "lint_file", direct: true, required: [] },
  lint_plugin_local: { name: "lint_plugin_local", direct: true, required: [] },
  generate_image: { name: "generate_image", direct: false, required: ["prompt"] },
  agent_manager: { name: "agent_manager", direct: false, required: ["action"] },
  kilo_local_recall: { name: "kilo_local_recall", direct: false, required: ["mode"] },
  list_mcp_resources: { name: "kilo_list_mcp_resources", direct: false, required: [] },
  read_mcp_resource: { name: "kilo_read_mcp_resource", direct: false, required: ["server", "uri"] },
  list_mcp_resource_templates: { name: "", direct: false, required: [] },
  lsp: { name: "", direct: false, required: [] },
  notify_user: { name: "", direct: false, required: [] },
  compact: { name: "", direct: false, required: [] },
  repo_overview: { name: "", direct: false, required: [] },
  cron_list: { name: "cron_list", direct: false, required: [] },
  board_read: { name: "board_read", direct: false, required: [] },
  list: { name: "", direct: false, required: [] },
  todoread: { name: "", direct: false, required: [] },
}

function assertNoTokens(value: unknown) {
  const text = JSON.stringify(value)
  for (const marker of tokenMarkers) expect(text).not.toContain(marker)
}

function compilePattern(pattern: { source: string; flags: string }) {
  return new RegExp(pattern.source, pattern.flags)
}

function collectStrings(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value.flatMap((entry) => collectStrings(entry))
  if (value && typeof value === "object") return Object.values(value).flatMap((entry) => collectStrings(entry))
  return []
}

function offeredToolName(tool: string) {
  const names = v2ToolNames(tool)
  if (!names.length) throw new Error(`No v2 tool name for ${tool}`)
  return names[0]!
}

function evaluateExpectations(row: ManifestChatCase) {
  const syntheticSuccess = `Finished ${row.id}.`
  const match = compilePattern(row.expect.match)
  if (row.notApplicableWhenMissing) {
    expect(row.expect.kind).toBe("success")
    expect(row.expect.match.source).toContain("__expected_missing_builtin_tool__")
    expect(match.test(syntheticSuccess)).toBe(false)
    return
  }
  if (row.expect.kind === "success") expect(match.test(syntheticSuccess)).toBe(true)
  else expect(match.test(syntheticSuccess)).toBe(false)
  if (row.expect.avoid) expect(compilePattern(row.expect.avoid).test(syntheticSuccess)).toBe(false)
  if (row.checks?.absent) expect(compilePattern(row.checks.absent).test(syntheticSuccess)).toBe(false)
  if (row.checks?.present) expect(compilePattern(row.checks.present)).toBeInstanceOf(RegExp)
  if (row.checks?.toolResultPresent) expect(compilePattern(row.checks.toolResultPresent)).toBeInstanceOf(RegExp)
}

function expectValidExpectations(row: ManifestCase) {
  if (row.kind === "chat") {
    evaluateExpectations(row)
    return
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

type SchemaNode = {
  type?: string
  properties?: Record<string, SchemaNode>
  required?: string[]
  items?: SchemaNode
}

function validateAgainstSchema(value: unknown, schema: unknown, path = "$") {
  if (!schema || typeof schema !== "object") return
  const node = schema as SchemaNode
  if (node.type === "object") {
    expect(value !== null && typeof value === "object" && !Array.isArray(value)).toBe(true)
    const record = value as Record<string, unknown>
    for (const key of node.required ?? []) expect(key in record).toBe(true)
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      if (key in record) validateAgainstSchema(record[key], child, `${path}.${key}`)
    }
    return
  }
  if (node.type === "array") {
    expect(Array.isArray(value)).toBe(true)
    ;(value as unknown[]).forEach((entry, index) => validateAgainstSchema(entry, node.items, `${path}[${index}]`))
    return
  }
  if (node.type === "string") expect(typeof value).toBe("string")
  if (node.type === "number") expect(typeof value).toBe("number")
  if (node.type === "boolean") expect(typeof value).toBe("boolean")
}

function assertToolContract(row: ManifestChatCase, tool: string) {
  const contract = v2Contract[tool]
  if (!contract) throw new Error(`Missing independent v2 contract for ${tool}`)
  const support = V2_TOOL_SUPPORT[tool]
  expect(support).toBeDefined()
  expect(support?.direct).toBe(contract.direct)
  expect(v2ToolNames(tool)[0] ?? "").toBe(contract.name)
  const schema = v2ToolSchema(tool)
  if (contract.direct) expect(schema).toBeDefined()
  if (schema) expect(schema.required ?? []).toEqual(contract.required)
  if (tool === "question") {
    const questions = (schema?.properties as Record<string, any> | undefined)?.questions
    expect(questions?.items?.required).toEqual(expect.arrayContaining(["question", "header", "options"]))
    expect(questions?.items?.properties?.options?.items?.required).toEqual(
      expect.arrayContaining(["label", "description"]),
    )
  }
  if (tool === "todowrite") {
    const todos = (schema?.properties as Record<string, any> | undefined)?.todos
    expect(todos?.items?.required).toEqual(expect.arrayContaining(["content", "status"]))
  }
  if (contract.direct) return
  if (row.notApplicableWhenMissing) return
  expect(v2CaseSupport(row.id).status).toBe("not_applicable")
  expect(v2CaseSupport(row.id).reason).toBeTruthy()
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
      choices?: Array<{
        delta?: { content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: string } }> }
      }>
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
}) {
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

function offeredToolSchema(tool: string) {
  return v2ToolSchema(tool) ?? { type: "object", properties: {} }
}

function requiredTools(row: ManifestChatCase) {
  if (row.notApplicableWhenMissing) {
    return [
      {
        type: "function",
        function: { name: "read", parameters: v2ToolSchema("read") },
      },
    ]
  }
  const step = row.steps[0]
  if (!step || step.kind !== "tool") throw new Error(`Manifest chat case ${row.id} has no tool step`)
  return [
    {
      type: "function",
      function: { name: offeredToolName(step.tool), parameters: offeredToolSchema(step.tool) },
    },
  ]
}

describe("portable manifest end-to-end fixture flow", () => {
  test("drives the published 106-case manifest through real loopback fixture servers with v2 schemas", async () => {
    const manifest = validateManagedPolicyManifest(
      await Bun.file(new URL("../manifest/managed-policy.v1.json", import.meta.url)).json(),
    )
    expect(manifest.cases).toHaveLength(106)
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-manifest-e2e-"))
    const fixtures = new Map<
      string,
      {
        fixture: ReturnType<typeof startManagedPolicyFixture>
        token: string
        workspace: string
        root: string
      }
    >()
    let fixtureIndex = 0
    const fixtureFor = async (options: FixtureOptions) => {
      const key = JSON.stringify(options)
      const cached = fixtures.get(key)
      if (cached) return cached
      const root = join(dir, `project-${fixtureIndex++}`)
      const workspace = join(root, "workspace")
      prepareWorkspace(workspace, root)
      const fixture = startManagedPolicyFixture({ home: join(dir, `home-${fixtureIndex}`), workspace, options })
      const token = (await issueToken(fixture)).access_token
      const entry = { fixture, token, workspace, root }
      fixtures.set(key, entry)
      return entry
    }
    try {
      let executed = 0
      let notApplicable = 0
      for (const row of manifest.cases) {
        expectValidExpectations(row)
        if (row.kind === "reload") {
          expect(row.group).toBe("RELOAD")
          continue
        }
        if (row.kind === "ui") {
          const entry = await fixtureFor(row.fixture ?? {})
          const context = fixtureContext(entry)
          if (row.policy.kind === "update-required") {
            entry.fixture.setPolicy(row.policy)
            const response = await fetchPolicy({ fixture: entry.fixture, token: entry.token })
            expect(response.status).toBe(200)
            expect(await response.json()).toMatchObject({ schema_version: 3 })
            if (row.resolvePolicy) {
              entry.fixture.setPolicy(row.resolvePolicy)
              const resolved = (await fetchPolicy({ fixture: entry.fixture, token: entry.token }).then((item) =>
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
            entry.fixture.setPolicy(row.policy)
            const response = await fetchPolicy({ fixture: entry.fixture, token: entry.token })
            expect(response.status).toBe(503)
            executed += 1
            continue
          }
          entry.fixture.setPolicy(row.policy)
          const response = await fetchPolicy({ fixture: entry.fixture, token: entry.token })
          expect(response.status).toBe(200)
          const document = (await response.json()) as Record<string, unknown>
          assertPolicyDocument({ document, row, context })
          executed += 1
          continue
        }

        const step = row.steps[0]
        if (!step || step.kind !== "tool") throw new Error(`Case ${row.id} has no tool step`)
        if (!step.tool.startsWith("mcp:")) assertToolContract(row, step.tool)

        const support = v2CaseSupport(row.id)
        expect(support.reason || support.status === "supported").toBeTruthy()
        if (support.status === "not_applicable") {
          expect(support.reason).toBeTruthy()
          notApplicable += 1
          continue
        }
        const options = v2FixtureOptionsForCase(row.id, row.session)
        const entry = await fixtureFor(options)
        const context = fixtureContext(entry)
        entry.fixture.resetCounters()
        entry.fixture.setPolicy(row.policy)
        const response = await fetchPolicy({ fixture: entry.fixture, token: entry.token })
        expect(response.status).toBe(200)
        const document = (await response.json()) as Record<string, unknown>
        assertPolicyDocument({ document, row, context })

        const config = JSON.parse(entry.fixture.env.KILO_CONFIG_CONTENT) as Record<string, any>
        if (options.stdioMcp) expect(config.mcp.local).toBeDefined()
        if (options.mcpCodeMode) expect(config.mcp.catalog.codemode).toBe(true)
        if (options.customTools) {
          expect(Array.isArray(config.plugins)).toBe(true)
          expect(config.plugins).toHaveLength(1)
        }
        entry.fixture.setScript(row.steps)
        const completion = await fetch(`${entry.fixture.serverBase}/api/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${entry.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            messages: [{ role: "user", content: "Run the managed policy manifest probe." }],
            tools: requiredTools(row),
          }),
        })
        expect(completion.status).toBe(200)
        const parsed = await parseToolCall(completion)
        if (row.notApplicableWhenMissing) {
          expect(parsed.content).toContain(`[E2E_NOT_AVAILABLE:${step.tool}]`)
          expect(entry.fixture.missingTools()).toContain(step.tool)
          executed += 1
          continue
        }
        expect(parsed.name).toBe(offeredToolName(step.tool))
        const args = JSON.parse(parsed.args) as Record<string, unknown>
        assertNoTokens(args)

        const mcp = /^mcp:([^/]+)\/(.+)$/.exec(step.tool)
        if (mcp) {
          const server = mcp[1]
          if (!server) throw new Error(`Invalid MCP tool name: ${step.tool}`)
          expect(config.mcp[server]).toBeDefined()
          expect(config.mcp[server].codemode).toBe(false)
        } else {
          const spec = V2_TOOL_SUPPORT[step.tool]
          if (!spec) throw new Error(`No v2 tool mapping for ${step.tool}`)
          validateAgainstSchema(args, offeredToolSchema(step.tool))
          for (const [from, to] of Object.entries(spec.argumentAliases ?? {})) {
            expect(args).not.toHaveProperty(from)
            const explicit = step.args && typeof step.args === "object" ? step.args[from] : undefined
            if (explicit !== undefined) {
              expect(args[to]).toEqual(resolveManagedPolicyContext(explicit, context))
            }
          }
        }
        expect(entry.fixture.mcpCalls()).toHaveLength(0)
        if (row.checks?.sideEffectAbsent) {
          expect(existsSync(join(entry.workspace, sideEffect))).toBe(false)
        }
        if (row.checks?.fileExists) {
          for (const path of row.checks.fileExists) expect(path.startsWith("/") || path.startsWith("..")).toBe(false)
          if (row.group === "CUSTOM") {
            const marker = join(entry.workspace, row.checks.fileExists[0]!)
            const plugin = readFileSync(join(entry.root, "managed-policy-plugin", "index.ts"), "utf8")
            const projectPlugin = readFileSync(join(entry.workspace, ".kilo2", "plugins", "local.ts"), "utf8")
            expect(`${plugin}\n${projectPlugin}`).toContain(JSON.stringify(marker))
          }
        }
        executed += 1
      }
      expect(executed).toBe(83)
      expect(notApplicable).toBe(19)
      expect(executed + notApplicable).toBe(102)
    } finally {
      for (const entry of fixtures.values()) entry.fixture.stop()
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
      const resolvedStrings = collectStrings(resolved)
      if (rawText.includes("$MCP_CATALOG_URL")) {
        expect(resolvedStrings.some((value) => value.includes(context.catalogUrl))).toBe(true)
      }
      if (rawText.includes("$BASE")) {
        expect(resolvedStrings.some((value) => value.includes(context.base))).toBe(true)
      }
      if (rawText.includes("$WS")) {
        expect(resolvedStrings.some((value) => value.includes(workspace))).toBe(true)
      }
      resolvedCases += 1
    }
    expect(resolvedCases).toBe(102)
  })
})
