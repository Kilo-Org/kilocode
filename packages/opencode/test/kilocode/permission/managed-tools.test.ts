import { expect, test } from "bun:test"
import { symlink } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import * as Managed from "@/kilocode/permission/managed"
import type { PolicyState } from "@/kilocode/permission/managed-context"
import * as Tools from "@/kilocode/permission/managed-tools"
import { builtin } from "@/kilocode/sandbox/network"
import { tmpdir } from "../../fixture/fixture"
import contract from "../../../../kilo-gateway/test/fixtures/permission-policy-v2.json"

const url = "https://mcp.example.com/api/readonly"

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
    ).pipe(Effect.catch((err) => Effect.succeed({ reason: err.reason, message: err.message }))),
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

test("the script runner cannot bypass MCP restrictions while child authorization is unavailable", async () => {
  const item = builtin({ id: "execute", execute: () => "script" })
  const request = { permission: item.id, patterns: ["*"], managedTools: Tools.registered(item) }
  expect(await authorize(request)).toMatchObject({ reason: "update-required" })
  expect(await authorize(request, false, "managed-empty")).toMatchObject({ enforced: false })
})
