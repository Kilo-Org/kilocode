import { $ } from "bun"
import { expect, test } from "bun:test"
import { symlink } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { Hooks } from "@kilocode/plugin"
import { Cause, Effect, Exit } from "effect"
import { Global } from "@opencode-ai/core/global"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import * as Managed from "@/kilocode/permission/managed"
import type { PolicyState } from "@/kilocode/permission/managed-context"
import * as Tools from "@/kilocode/permission/managed-tools"
import { builtin } from "@/kilocode/sandbox/network"
import { MCP } from "@/mcp"
import { ToolRegistry } from "@/tool/registry"
import { provideInstance, testInstanceStoreLayer, tmpdir } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import contract from "../../../../kilo-gateway/test/fixtures/permission-policy-v2.json"

const url = "https://mcp.example.com/api/readonly"
const it = testEffect(LayerNode.compile(LayerNode.group([MCP.node, ToolRegistry.node])))

function authorize(request: Managed.Check, deny = false, fixture = "shared-managed") {
  const policy = MemberPolicySchema.parse(contract.responses.find((item) => item.id === fixture)?.data)
  if (!policy.managed) throw new Error("Expected a managed policy")
  const state: PolicyState = {
    policy,
    status: "active",
    organization: policy.organization_id,
    scope: "scope",
    stamp: "stamp",
    unrestricted: false,
    expiresAt: Infinity,
    matchesBearer: () => true,
    locked: false,
  }
  return Effect.runPromise(
    Managed.authorize(request, Effect.succeed(state), () =>
      Effect.succeed(deny ? [[{ permission: "*", pattern: "*", action: "deny" }]] : []),
    ).pipe(
      Effect.catch((err) =>
        Effect.succeed({ reason: err.reason, message: err.message, metadata: Managed.metadata(err) }),
      ),
    ),
  )
}

test("only files verified inside the project qualify for a project exception", async () => {
  await using tmp = await tmpdir()
  const root = path.join(tmp.path, "project")
  const ctx = { directory: path.join(root, "src"), worktree: root }
  const file = path.join(root, ".kilo", "tools", "lint_report.ts")
  const outside = path.join(tmp.path, ".kilo", "tools", "outside.ts")
  await Bun.write(file, "export default {}")
  await Bun.write(outside, "export default {}")
  expect(await Tools.project(ctx, file)).toBe("project")
  expect(await Tools.project(ctx, outside)).toBeUndefined()
  expect(await Tools.project({ ...ctx, worktree: "/" }, file)).toBeUndefined()
  expect(await Tools.project(ctx, file + ".missing")).toBeUndefined()
  const link = path.join(root, ".kilo", "tools", "link.ts")
  await symlink(outside, link)
  expect(await Tools.project(ctx, link)).toBeUndefined()
})

test("local ask and deny rules block unattended calls while allow or no matching rule permits them", () => {
  const input = { permission: "catalog_search", patterns: ["*"] }
  expect(Managed.localAllows(input, [[{ permission: "*", pattern: "*", action: "allow" }]])).toBe(true)
  expect(Managed.localAllows(input, [[{ permission: "catalog_search", pattern: "*", action: "ask" }]])).toBe(false)
  expect(Managed.localAllows(input, [[{ permission: "catalog_search", pattern: "*", action: "deny" }]])).toBe(false)
  expect(
    Managed.localAllows(input, [
      [{ permission: "*", pattern: "*", action: "allow" }],
      [{ permission: "catalog_search", pattern: "*", action: "ask" }],
    ]),
  ).toBe(false)
})

test("protected or disabled project paths fall through to configured plugin origin", async () => {
  const hooks: Hooks[] = []
  const hook: Hooks = {}
  const globalFile = path.join(Global.Path.config, "plugins", `origin-${crypto.randomUUID()}.js`)
  await Bun.write(globalFile, "export default {}")
  await Tools.load(
    hooks,
    {
      source: "file",
      entry: globalFile,
      origin: { spec: pathToFileURL(globalFile).href, source: path.dirname(globalFile), scope: "global" },
    },
    async () => {
      hooks.push(hook)
    },
  )
  const home = path.dirname(Global.Path.config)
  const ctx = { directory: home, worktree: home }
  expect(await Tools.plugin(ctx, hooks, hook)).toBe("plugin")
  const prior = process.env.KILO_DISABLE_PROJECT_CONFIG
  process.env.KILO_DISABLE_PROJECT_CONFIG = "1"
  try {
    expect(await Tools.plugin(ctx, hooks, hook)).toBe("plugin")
  } finally {
    if (prior === undefined) delete process.env.KILO_DISABLE_PROJECT_CONFIG
    else process.env.KILO_DISABLE_PROJECT_CONFIG = prior
  }

  await using tmp = await tmpdir()
  const localHooks: Hooks[] = []
  const localHook: Hooks = {}
  const file = path.join(tmp.path, ".kilo", "plugins", "local.js")
  await Bun.write(file, "export default {}")
  await Tools.load(
    localHooks,
    {
      source: "file",
      entry: file,
      origin: { spec: pathToFileURL(file).href, source: path.join(tmp.path, "kilo.json"), scope: "local" },
    },
    async () => {
      localHooks.push(localHook)
    },
  )
  expect(await Tools.plugin({ directory: tmp.path, worktree: tmp.path }, localHooks, localHook)).toBe("project")
  const flag = process.env.KILO_DISABLE_PROJECT_CONFIG
  process.env.KILO_DISABLE_PROJECT_CONFIG = "1"
  try {
    expect(await Tools.plugin({ directory: tmp.path, worktree: tmp.path }, localHooks, localHook)).toBeUndefined()
  } finally {
    if (flag === undefined) delete process.env.KILO_DISABLE_PROJECT_CONFIG
    else process.env.KILO_DISABLE_PROJECT_CONFIG = flag
  }
})

test("same-name builtins, plugins and files retain independent authority across registry projection", async () => {
  const permission = "lint_report"
  const call = (item: { id: string; execute: object }) => {
    const request = {
      permission,
      patterns: ["*"],
      managedTools: Tools.registered(item),
      metadata: { source: "plugin", managedTools: [{ kind: "custom", key: permission, source: "plugin" }] },
    }
    return authorize(request)
  }
  const plugin = { id: permission, execute: () => "plugin" }
  const project = { id: permission, execute: () => "file" }
  Tools.register(plugin.execute, "plugin")
  Tools.register(project.execute, "project")
  expect(await call({ ...plugin })).toMatchObject({ ask: false, enforced: true })
  expect(await call({ ...project })).toMatchObject({ ask: true, enforced: true })
  expect(await call({ id: permission, execute: () => "unknown" })).toMatchObject({ reason: "denied" })
  expect(await call(builtin({ id: permission, execute: () => "builtin" }))).toMatchObject({ enforced: false })
})

it.live(
  "the linked registry verifies primary checkout file and plugin origins",
  () =>
    Effect.gen(function* () {
      const repo = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir({ git: true })),
        (repo) => Effect.promise(() => repo[Symbol.asyncDispose]()),
      )
      const linked = path.join(repo.path, "linked")
      const dir = path.join(repo.path, "packages", ".kilo")
      yield* Effect.promise(() => $`git worktree add --detach ${linked} HEAD`.cwd(repo.path).quiet())
      const cwd = path.join(linked, "packages", "app")
      const tool = `({ description: 'test', args: {}, execute: async () => 'ran' })`
      yield* Effect.promise(() =>
        Promise.all([
          Bun.write(path.join(cwd, "placeholder"), ""),
          Bun.write(path.join(dir, "tools", "report.js"), `export default ${tool}`),
          Bun.write(path.join(dir, "plugins", "check.js"), `export default async () => ({ tool: { check: ${tool} } })`),
        ]),
      )
      const registry = yield* ToolRegistry.Service
      const tools = yield* registry.all().pipe(provideInstance(cwd), Effect.provide(testInstanceStoreLayer))
      for (const key of ["report", "check"]) {
        const item = tools.find((tool) => tool.id === key)
        if (!item) throw new Error(`Missing primary checkout tool: ${key}`)
        expect(Tools.registered(item)).toEqual([{ kind: "custom", key, source: "project" }])
      }
    }),
  30_000,
)

test("resource selection pins normalized server identities and never transfers approval to another client", async () => {
  const clients = { catalog: {}, "new.server": {} }
  Tools.remote(clients.catalog, url)
  const selected = Tools.resources(clients, ["catalog"])
  const request = { permission: "read", patterns: ["mcp:catalog:*"], managedTools: selected.origins }
  expect(await authorize(request)).toMatchObject({ ask: true })
  expect(await authorize(request, true)).toMatchObject({ reason: "denied" })
  const all = Tools.resources(clients, Object.keys(clients))
  expect(all.origins.map((item) => item.key)).toEqual(["catalog_*", "new_server_*"])
  expect(await authorize({ ...request, managedTools: all.origins })).toMatchObject({ reason: "denied" })
  expect(Tools.connected(clients, selected.targets)).toEqual([["catalog", clients.catalog]])
  clients.catalog = {}
  expect(() => Tools.connected(clients, selected.targets)).toThrow("changed before execution")
  const local = Tools.mcp("catalog_search", clients.catalog)
  const result = await authorize({ permission: local.key, patterns: ["*"], managedTools: [local] })
  expect(result).toMatchObject({ reason: "denied" })
  expect(JSON.stringify(result)).not.toContain(url)
})

test("explains explicit and fallback tool denials without exposing endpoint or rule values", async () => {
  const explicit = await authorize({
    permission: "catalog_private",
    patterns: ["*"],
    managedTools: [{ kind: "mcp", key: "catalog_private", url }],
  })
  expect(explicit).toEqual({
    reason: "denied",
    message: `Tool "catalog_private" is blocked by your organization's policy.`,
    metadata: {
      managedPermission: { reason: "denied", denial: { reason: "rule", subject: "tool" } },
    },
  })

  const fallback = await authorize({
    permission: "lint_report",
    patterns: ["*"],
    managedTools: [{ kind: "custom", key: "lint_report" }],
  })
  expect(fallback).toEqual({
    reason: "denied",
    message: `Tool "lint_report" is blocked by your organization's fallback policy.`,
    metadata: {
      managedPermission: { reason: "denied", denial: { reason: "fallback", subject: "tool" } },
    },
  })
  expect(JSON.stringify([explicit, fallback])).not.toContain(url)
  expect(JSON.stringify([explicit, fallback])).not.toContain("catalog_*")

  const resource = await authorize({
    permission: "read",
    patterns: ["mcp:catalog:file:///private"],
    managedOperation: "read_mcp_resource",
    managedTools: [{ kind: "mcp", key: "catalog_*", url: "https://other.example.com/mcp" }],
  })
  expect(resource).toMatchObject({
    reason: "denied",
    message: `Tool "read_mcp_resource" is blocked by your organization's fallback policy.`,
  })
  expect(JSON.stringify(resource)).not.toContain("catalog_*")
  expect(JSON.stringify(resource)).not.toContain("other.example.com")
})

test("the script runner defers MCP policy to authorized child calls", async () => {
  const item = builtin({ id: "execute", execute: () => "script" })
  const request = { permission: item.id, patterns: ["*"], managedTools: Tools.registered(item) }
  expect(await authorize(request)).toMatchObject({ enforced: false })
  expect(await authorize(request, false, "managed-empty")).toMatchObject({ enforced: false })
})

it.instance("MCP service rejects a replacement client on all three approved resource paths", () =>
  Effect.gen(function* () {
    const mcp = yield* MCP.Service
    const fixture = path.join(import.meta.dir, "../../fixture/mcp-lifecycle-stdio.ts")
    const connect = () => mcp.add("catalog", { type: "local", command: [process.execPath, fixture] })
    yield* connect()
    const selected = Tools.resources(yield* mcp.clients(), ["catalog"])
    const expected = selected.targets.get("catalog")
    yield* connect()
    const replacement = (yield* mcp.clients()).catalog
    expect(replacement).toBeDefined()
    expect(replacement).not.toBe(expected)
    const calls: Effect.Effect<unknown>[] = [
      mcp.resources(undefined, selected.targets),
      mcp.resourceTemplates("catalog", selected.targets),
      mcp.readResource("catalog", "doc:public", expected),
    ]
    for (const call of calls) {
      const result = yield* Effect.exit(call)
      if (Exit.isSuccess(result)) throw new Error("Replacement client inherited a resource authorization")
      expect(Cause.pretty(result.cause)).toContain("MCP resource server changed before execution")
    }
  }),
)
