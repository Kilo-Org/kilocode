import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { Effect, Layer, Schema, Stream } from "effect"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Environment } from "@opencode/core/environment/index"
import { FileAccess } from "@opencode/core/file-access"
import { FileMutation } from "@opencode/core/file-mutation"
import { FileWrite } from "@opencode/core/file-write"
import { Flag } from "@opencode/core/flag"
import { Formatter } from "@opencode/core/formatter"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { PermissionSaved } from "@opencode/core/permission/saved"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionInstructions } from "@opencode/core/session/instructions"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTable } from "@opencode/core/session/sql"
import { Skill } from "@opencode/core/skill"
import { Tool } from "@opencode/core/tool"
import { EditTool } from "@opencode/core/tool/plugin/edit"
import { PatchTool } from "@opencode/core/tool/plugin/patch"
import { ReadTool } from "@opencode/core/tool/plugin/read"
import { WriteTool } from "@opencode/core/tool/plugin/write"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { transformEnvironmentFiles } from "../../core/test/fixture/environment"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { location } from "../../core/test/fixture/location"
import { tmpdirScoped, withTempDir } from "../../core/test/fixture/tmpdir"
import { testEffect } from "../../core/test/lib/effect"
import { executeTool, registerToolPlugin, toolIdentity } from "../../core/test/lib/tool"
import { stampCustomTool } from "@opencode/core/kilocode/tool/provenance"
import { ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import { KiloOrganizationPolicyPlugin } from "../src/gateway/organization-policy"

const it = testEffect(Layer.empty)

const orgID = "11111111-1111-4111-8111-111111111111"
const sessionID = Session.ID.make("ses_policy_tools")
const agent = Agent.ID.make("build")

type PolicyLayer = {
  readonly schema_version: 2
  readonly unrestricted_mode?: "allow" | "deny"
  readonly tools?: Record<string, unknown>
  readonly mcp_tools?: Record<string, unknown>
  readonly custom_tools?: Record<string, unknown>
}

type PolicyConfiguration = {
  readonly disable_auto_approve?: true
  readonly disable_telemetry?: true
}

const policyDocument = (layers: readonly PolicyLayer[], configuration?: PolicyConfiguration) => ({
  schema_version: 2,
  organization_id: orgID,
  revision: 1,
  max_age_seconds: 300,
  managed: true,
  policy: {
    agent_permissions: { layers },
    ...(configuration ? { client_configuration: configuration } : {}),
  },
})

const toolLayer = (directory: string) => {
  const config = Config.testLayer()
  return Layer.mergeAll(
    AppNodeBuilder.build(
      LayerNode.group([
        Database.node,
        Bus.node,
        SessionStore.node,
        PermissionSaved.node,
        Agent.node,
        PluginHooks.node,
        Permission.node,
        Tool.node,
        FileAccess.node,
        FileMutation.node,
        FileWrite.node,
        Skill.node,
        SessionInstructions.node,
        InstructionDiscovery.node,
        Flag.node,
        Formatter.node,
        Environment.node,
        Location.node,
        Config.node,
      ]),
      [
        Location.node.replace(
          Layer.succeed(
            Location.Service,
            Location.Service.of(location({ directory: AbsolutePath.make(directory) })),
          ),
        ),
        Config.node.replace(config),
        Global.node.replace(tempGlobalLayer),
        Environment.node.replace(transformEnvironmentFiles()),
        Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
        Skill.node.replace(Layer.mock(Skill.Service, { get: () => Effect.succeed(undefined) })),
        SessionInstructions.node.replace(
          Layer.mock(SessionInstructions.Service, { discover: () => Effect.void }),
        ),
      ],
    ),
    config,
    Layer.succeed(Flag.Overrides, undefined),
  )
}

function installManagedPolicy(layers: readonly PolicyLayer[], directory: string, configuration?: PolicyConfiguration) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => Response.json(policyDocument(layers, configuration), { headers: { etag: '"policy-1"' } }),
      }),
    ),
    (server) =>
      Effect.gen(function* () {
        const hooks = yield* PluginHooks.Service
        const unexpected = () => {
          throw new Error("Unexpected managed account operation")
        }
        const account: ManagedAccountController = {
          gatewayBase: () => `${server.url.origin}/api/v1`,
          status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
          authorize: unexpected,
          reconnect: unexpected,
          profile: unexpected,
          balance: unexpected,
          logout: unexpected,
          authorizeGateway: unexpected,
          organization: async () => orgID,
          policyToken: async () => ({
            access: "policy-read-token",
            expiresAt: Date.now() + 60_000,
            origin: server.url.origin,
            organization: orgID,
            accountVersion: "v-org",
          }),
        }
        const ctx = {
          location: { directory },
          provider: { transform: () => Effect.void, reload: () => Effect.void },
          permission: {
            hook: (_name: "evaluate", fn: (event: never) => Effect.Effect<void>) =>
              hooks.register("permission", "evaluate", fn as never),
          },
          session: { hook: () => Effect.void },
          event: { subscribe: () => Stream.never },
        }
        yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
          Effect.provideService(ManagedAccount, account),
        )
      }),
    (server) => Effect.sync(() => server.stop(true)),
  )
}

const localRules = (...rules: Permission.Ruleset): Permission.Ruleset => [...rules]

const affect = (
  action: string,
  resource: string,
  effect: "allow" | "ask" | "deny",
): Permission.Ruleset[number] => ({ action, resource, effect }) as Permission.Ruleset[number]

const prepareSession = (directory: string, rules: Permission.Ruleset = []) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make(directory), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id: sessionID,
        project_id: Project.ID.global,
        slug: "policy-tools",
        directory,
        title: "policy tools",
        version: "test",
        agent,
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    const agents = yield* Agent.Service
    yield* agents.transform((editor) =>
      editor.update(agent, (value) => {
        value.permissions = [...rules]
      }),
    )
  })

const registerFileTools = () =>
  Effect.gen(function* () {
    yield* registerToolPlugin(ReadTool.Plugin)
    yield* registerToolPlugin(WriteTool.Plugin)
    yield* registerToolPlugin(EditTool.Plugin)
    yield* registerToolPlugin(PatchTool.Plugin)
    return yield* Tool.Service
  })

let callCounter = 0
const call = (name: "read" | "write" | "edit" | "patch", input: Record<string, unknown>) => ({
  sessionID,
  ...toolIdentity,
  agent,
  call: { type: "tool-call" as const, id: `call-${name}-${++callCounter}`, name, input },
})

const seed = (directory: string, files: Record<string, string>) =>
  Effect.promise(async () => {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(directory, file)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, content)
    }
  })

const readFile = (file: string) => Effect.promise(() => fs.readFile(file, "utf8"))
const fileExists = (file: string) =>
  Effect.promise(() =>
    fs.stat(file).then(
      () => true,
      () => false,
    ),
  )

const seeded = <R>(
  files: Record<string, string>,
  rules: Permission.Ruleset,
  layers: readonly PolicyLayer[],
  body: (directory: string, registry: Tool.Interface) => Effect.Effect<void, unknown, R>,
  configuration?: PolicyConfiguration,
) =>
  withTempDir((tmp) =>
    seed(tmp.path, files).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          yield* prepareSession(tmp.path, rules)
          yield* installManagedPolicy(layers, tmp.path, configuration)
          const registry = yield* registerFileTools()
          yield* body(tmp.path, registry)
        }).pipe(Effect.provide(toolLayer(tmp.path))),
      ),
    ),
  )

const customTool = (name: string, onExecute: () => void) => ({
  name,
  description: name,
  input: Schema.Struct({}),
  output: Schema.String,
  execute: () =>
    Effect.sync(() => {
      onExecute()
      return { output: name }
    }),
})

let customCallCounter = 0
const customCall = (name: string) => ({
  sessionID,
  ...toolIdentity,
  agent,
  call: { type: "tool-call" as const, id: `call-${name}-${++customCallCounter}`, name, input: {} },
})

const allowReadEdit = localRules(
  affect("read", "*", "allow"),
  affect("edit", "*", "allow"),
)

const blockedByOrg = { status: "error", error: { message: "Blocked by your organization's policy" } }

describe("organization policy built-in tool enforcement", () => {
  it.live("enforces read path rules, leaves absent tools working, and never exposes denied content", () =>
    seeded(
      { "allowed.txt": "public\n", "secret.txt": "classified\n" },
      allowReadEdit,
      [
        {
          schema_version: 2,
          tools: {
            read: {
              rules: [
                { pattern: "secret.txt", action: "deny" },
                { pattern: "allowed.txt", action: "allow" },
              ],
              fallback: "deny",
            },
          },
        },
      ],
      (directory, registry) =>
        Effect.gen(function* () {
          expect(
            yield* executeTool(registry, call("read", { path: "allowed.txt" })),
          ).toMatchObject({ status: "completed", output: { type: "text", content: "public\n" } })
          expect(yield* executeTool(registry, call("read", { path: "secret.txt" }))).toMatchObject(blockedByOrg)
          expect(yield* executeTool(registry, call("write", { path: "absent.txt", content: "ok\n" }))).toMatchObject({
            status: "completed",
          })
          expect(yield* readFile(path.join(directory, "absent.txt"))).toBe("ok\n")
        }),
    ),
  )

  it.live("keeps folded write and apply_patch policy keys inert while edit governs all file mutations", () =>
    seeded({}, allowReadEdit, [{ schema_version: 2, tools: { write: "deny", apply_patch: "deny" } }], (directory, registry) =>
      Effect.gen(function* () {
        expect(yield* executeTool(registry, call("write", { path: "created.txt", content: "one\n" }))).toMatchObject({
          status: "completed",
        })
        expect(
          yield* executeTool(registry, call("edit", { path: "created.txt", oldString: "one", newString: "two" })),
        ).toMatchObject({ status: "completed" })
        expect(
          yield* executeTool(
            registry,
            call("patch", { patchText: "*** Begin Patch\n*** Update File: created.txt\n@@\n-two\n+three\n*** End Patch" }),
          ),
        ).toMatchObject({ status: "completed" })
        expect(yield* readFile(path.join(directory, "created.txt"))).toBe("three\n")
      }),
    ),
  )

  it.live("blocks write, edit, and multi-path patch on a denied path without changing any file", () =>
    seeded(
      { "allowed.txt": "allowed\n", "blocked.txt": "blocked\n" },
      allowReadEdit,
      [
        {
          schema_version: 2,
          tools: { edit: { rules: [{ pattern: "blocked*.txt", action: "deny" }], fallback: "allow" } },
        },
      ],
      (directory, registry) =>
        Effect.gen(function* () {
          const patch = [
            "*** Begin Patch",
            "*** Update File: allowed.txt",
            "@@",
            "-allowed",
            "+patched",
            "*** Update File: blocked.txt",
            "@@",
            "-blocked",
            "+changed",
            "*** End Patch",
          ].join("\n")
          expect(yield* executeTool(registry, call("patch", { patchText: patch }))).toMatchObject(blockedByOrg)
          expect(yield* readFile(path.join(directory, "allowed.txt"))).toBe("allowed\n")
          expect(yield* readFile(path.join(directory, "blocked.txt"))).toBe("blocked\n")
          expect(yield* executeTool(registry, call("write", { path: "blocked-new.txt", content: "x" }))).toMatchObject(
            blockedByOrg,
          )
          expect(yield* fileExists(path.join(directory, "blocked-new.txt"))).toBe(false)
          expect(
            yield* executeTool(registry, call("edit", { path: "blocked.txt", oldString: "blocked", newString: "x" })),
          ).toMatchObject(blockedByOrg)
          expect(yield* readFile(path.join(directory, "blocked.txt"))).toBe("blocked\n")
          expect(
            yield* executeTool(registry, call("write", { path: "allowed-new.txt", content: "new\n" })),
          ).toMatchObject({ status: "completed" })
          expect(yield* readFile(path.join(directory, "allowed-new.txt"))).toBe("new\n")
        }),
    ),
  )

  it.live("applies rule order within a layer and strictest decisions across default, group, and OS layers", () =>
    seeded(
      {},
      allowReadEdit,
      [
        {
          schema_version: 2,
          tools: {
            edit: {
              rules: [
                { pattern: "src/**", action: "deny" },
                { pattern: "src/notes.txt", action: "allow" },
              ],
              fallback: "allow",
            },
          },
        },
        {
          schema_version: 2,
          tools: {
            edit: {
              rules: [{ pattern: "src/private/**", action: "deny" }],
              fallback: "allow",
            },
          },
        },
        {
          schema_version: 2,
          tools: {
            edit: {
              rules: [{ pattern: "src/private/override.txt", action: "allow" }],
              fallback: "allow",
            },
          },
        },
      ],
      (directory, registry) =>
        Effect.gen(function* () {
          expect(
            yield* executeTool(registry, call("write", { path: "src/notes.txt", content: "notes\n" })),
          ).toMatchObject({ status: "completed" })
          expect(yield* readFile(path.join(directory, "src/notes.txt"))).toBe("notes\n")
          expect(
            yield* executeTool(registry, call("write", { path: "src/private/override.txt", content: "no\n" })),
          ).toMatchObject(blockedByOrg)
          expect(yield* fileExists(path.join(directory, "src/private/override.txt"))).toBe(false)
          expect(
            yield* executeTool(registry, call("write", { path: "other.txt", content: "other\n" })),
          ).toMatchObject({ status: "completed" })
        }),
    ),
  )

  it.live("applies rule order reversal within a layer", () =>
    seeded(
      {},
      allowReadEdit,
      [
        {
          schema_version: 2,
          tools: {
            edit: {
              rules: [
                { pattern: "docs/**", action: "allow" },
                { pattern: "docs/**", action: "deny" },
              ],
              fallback: "allow",
            },
          },
        },
      ],
      (directory, registry) =>
        Effect.gen(function* () {
          expect(yield* executeTool(registry, call("write", { path: "docs/a.txt", content: "no\n" }))).toMatchObject(
            blockedByOrg,
          )
          expect(yield* fileExists(path.join(directory, "docs/a.txt"))).toBe(false)
        }),
    ),
  )

  it.live("blocks external directory reads and writes under a policy deny without touching the external file", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const outside = yield* tmpdirScoped("kilo-policy-external-")
        const external = path.join(outside.path, "outside.txt")
        yield* seed(outside.path, { "outside.txt": "outside\n" })
        yield* prepareSession(tmp.path, allowReadEdit)
        yield* installManagedPolicy([{ schema_version: 2, tools: { external_directory: "deny" } }], tmp.path)
        const registry = yield* registerFileTools()
        expect(yield* executeTool(registry, call("read", { path: external }))).toMatchObject(blockedByOrg)
        expect(
          JSON.stringify(yield* executeTool(registry, call("read", { path: external }))),
        ).not.toContain("outside")
        expect(
          yield* executeTool(registry, call("write", { path: external, content: "changed\n" })),
        ).toMatchObject(blockedByOrg)
        expect(yield* readFile(external)).toBe("outside\n")
        expect(yield* executeTool(registry, call("write", { path: "inside.txt", content: "inside\n" }))).toMatchObject({
          status: "completed",
        })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("maps delegated subagent calls to the task policy key", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("subagent", "*", "allow")])
        yield* installManagedPolicy([{ schema_version: 2, tools: { subagent: "deny" } }], tmp.path)
        const permission = yield* Permission.Service
        expect(
          yield* permission.ask({
            sessionID,
            agent,
            action: "subagent",
            resources: ["general"],
          }),
        ).toMatchObject({ effect: "allow" })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("blocks delegated subagent calls when task is denied", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("subagent", "*", "allow")])
        yield* installManagedPolicy([{ schema_version: 2, tools: { task: "deny" } }], tmp.path)
        const permission = yield* Permission.Service
        const denied = yield* permission
          .assert({ sessionID, agent, action: "subagent", resources: ["general"] })
          .pipe(Effect.flip)
        expect(denied).toBeInstanceOf(Permission.BlockedError)
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("applies local allow, ask, and deny conflicts with managed allow, ask, deny, and absent decisions", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [
          affect("read", "*", "ask"),
          affect("grep", "*", "allow"),
          affect("glob", "*", "allow"),
          affect("webfetch", "*", "deny"),
          affect("websearch", "*", "allow"),
          affect("edit", "*", "allow"),
          affect("external_directory", "*", "allow"),
        ])
        yield* installManagedPolicy(
          [
            {
              schema_version: 2,
              tools: {
                read: "allow",
                grep: "ask",
                glob: "deny",
                webfetch: "allow",
                edit: "ask",
                external_directory: "ask",
              },
            },
          ],
          tmp.path,
        )
        const permission = yield* Permission.Service
        const ask = (action: string) =>
          permission.ask({ sessionID, agent, action, resources: ["src/file.ts"] })
        const block = (action: string) =>
          permission.assert({ sessionID, agent, action, resources: ["src/file.ts"] }).pipe(Effect.flip)
        // Organization allow never loosens a local ask.
        expect(yield* ask("read")).toMatchObject({ effect: "ask" })
        // Organization ask tightens a local allow.
        expect(yield* ask("grep")).toMatchObject({ effect: "ask" })
        expect(yield* ask("edit")).toMatchObject({ effect: "ask" })
        expect(yield* ask("external_directory")).toMatchObject({ effect: "ask" })
        // Organization deny wins over local allow.
        expect(yield* block("glob")).toBeInstanceOf(Permission.BlockedError)
        // Local deny wins over organization allow.
        expect(yield* block("webfetch")).toBeInstanceOf(Permission.BlockedError)
        // Absent organization tools leave the local allow in place.
        expect(yield* ask("websearch")).toMatchObject({ effect: "allow" })
        // Unattended automation cannot settle a managed ask even when unattended rules would allow it.
        const unattended = yield* permission
          .assert({ sessionID, agent, action: "grep", resources: ["src/file.ts"] })
          .pipe(Effect.provideService(Permission.Unattended, [affect("grep", "*", "allow")]), Effect.flip)
        expect(unattended).toBeInstanceOf(Permission.BlockedError)
        expect(unattended).toMatchObject({ reason: "Blocked by your organization's policy" })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("keeps an independently configured local allow for an absent tool when auto approval is disabled", () =>
    seeded(
      { "allowed.txt": "public\n" },
      allowReadEdit,
      [{ schema_version: 2, tools: { edit: "allow" } }],
      (_directory, registry) =>
        Effect.gen(function* () {
          expect(yield* executeTool(registry, call("read", { path: "allowed.txt" }))).toMatchObject({
            status: "completed",
          })
        }),
      { disable_auto_approve: true },
    ),
  )

  it.live("does not let a remembered saved approval bypass disabled automatic approval", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path)
        const saved = yield* PermissionSaved.Service
        yield* saved.add({ projectID: Project.ID.global, action: "read", resources: ["*"] })
        yield* installManagedPolicy([{ schema_version: 2, tools: {} }], tmp.path, {
          disable_auto_approve: true,
        })
        const permission = yield* Permission.Service
        expect(
          yield* permission.ask({ sessionID, agent, action: "read", resources: ["src/file.ts"] }),
        ).toMatchObject({ effect: "ask" })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("keeps explicit local pattern allows while unrestricted mode is denied", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("read", "*", "allow")])
        yield* installManagedPolicy([{ schema_version: 2, unrestricted_mode: "deny", tools: {} }], tmp.path)
        const permission = yield* Permission.Service
        expect(
          yield* permission.ask({ sessionID, agent, action: "read", resources: ["src/file.ts"] }),
        ).toMatchObject({ effect: "allow" })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("enforces custom_tools by trusted plugin or project source and never runs a denied handler", () =>
    seeded(
      { "allowed.txt": "public\n" },
      localRules(
        affect("read", "*", "allow"),
        affect("lint_*", "*", "allow"),
      ),
      [
        {
          schema_version: 2,
          tools: { read: "allow" },
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_*", action: "allow", source: "plugin" },
              { pattern: "lint_special", action: "allow", source: "project" },
            ],
          },
        },
      ],
      (_directory, registry) =>
        Effect.gen(function* () {
          const calls = { plugin: 0, project: 0, special: 0 }
          yield* registry.transform((editor) => {
            editor.add(stampCustomTool(customTool("lint_report", () => calls.plugin++), "plugin"))
            editor.add(stampCustomTool(customTool("lint_project", () => calls.project++), "project"))
            editor.add(stampCustomTool(customTool("lint_special", () => calls.special++), "project"))
          })
          expect(yield* executeTool(registry, call("read", { path: "allowed.txt" }))).toMatchObject({
            status: "completed",
          })
          expect(yield* executeTool(registry, customCall("lint_report"))).toMatchObject({ status: "completed" })
          expect(calls.plugin).toBe(1)
          expect(yield* executeTool(registry, customCall("lint_project"))).toMatchObject(blockedByOrg)
          expect(calls.project).toBe(0)
          expect(yield* executeTool(registry, customCall("lint_special"))).toMatchObject({ status: "completed" })
          expect(calls.special).toBe(1)
        }),
    ),
  )

  it.live("classifies a custom tool named like a built-in by provenance, not its name", () =>
    seeded(
      {},
      allowReadEdit,
      [
        {
          schema_version: 2,
          custom_tools: {
            fallback: "allow",
            rules: [{ pattern: "read", action: "deny", source: "project" }],
          },
        },
      ],
      (_directory, registry) =>
        Effect.gen(function* () {
          let calls = 0
          yield* registry.transform((editor) => {
            editor.add(stampCustomTool(customTool("read", () => calls++), "project"))
          })
          expect(yield* executeTool(registry, customCall("read"))).toMatchObject(blockedByOrg)
          expect(calls).toBe(0)
        }),
    ),
  )

  it.live("asserts a custom tool's grouped permission while keeping its tool name as the origin key", () =>
    seeded(
      {},
      localRules(affect("edit", "*", "allow"), affect("custom_write", "*", "allow")),
      [
        {
          schema_version: 2,
          tools: { edit: "deny" },
          custom_tools: { fallback: "allow", rules: [] },
        },
      ],
      (_directory, registry) =>
        Effect.gen(function* () {
          let calls = 0
          yield* registry.transform((editor) => {
            editor.add(
              stampCustomTool(
                { ...customTool("custom_write", () => calls++), options: { permission: "edit" as const } },
                "plugin",
              ),
            )
          })
          expect(yield* executeTool(registry, customCall("custom_write"))).toMatchObject(blockedByOrg)
          expect(calls).toBe(0)
        }),
    ),
  )

  it.live("enforces mcp_tools and custom_tools only from trusted call-site provenance", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(
          tmp.path,
          localRules(affect("docs_search", "*", "allow"), affect("lint_report", "*", "allow")),
        )
        yield* installManagedPolicy(
          [
            {
              schema_version: 2,
              mcp_tools: {
                fallback: "deny",
                rules: [
                  { pattern: "docs_*", action: "allow", server: { url: "https://mcp.example.com/api/*" } },
                  { pattern: "docs_delete", action: "ask" },
                ],
              },
              custom_tools: {
                fallback: "deny",
                rules: [{ pattern: "lint_*", action: "allow", source: "plugin" }],
              },
            },
          ],
          tmp.path,
        )
        const permission = yield* Permission.Service
        const ask = (action: string, origins: unknown[]) =>
          permission.ask({
            sessionID,
            agent,
            action,
            resources: ["*"],
            metadata: { origins },
          })
        const url = "https://mcp.example.com/api/readonly"
        expect(yield* ask("docs_search", [{ kind: "mcp", key: "docs_search", url }])).toMatchObject({ effect: "allow" })
        // A URL mismatch falls to the rule without server and matches nothing → deny fallback.
        expect(
          yield* ask("docs_search", [{ kind: "mcp", key: "docs_search", url: "https://other.example.com/api/x" }]),
        ).toMatchObject({ effect: "deny" })
        // A name-only origin (no URL) cannot satisfy the url-constrained allow.
        expect(yield* ask("docs_search", [{ kind: "mcp", key: "docs_search" }])).toMatchObject({ effect: "deny" })
        // A deny without a URL constraint applies regardless of endpoint.
        expect(yield* ask("docs_delete", [{ kind: "mcp", key: "docs_delete", url }])).toMatchObject({ effect: "ask" })
        // Without trusted provenance the call is not an MCP tool, so MCP rules do not apply.
        expect(yield* ask("docs_search", [])).toMatchObject({ effect: "allow" })
        // A non-MCP name that matches an MCP rule still gets nothing without provenance.
        expect(yield* ask("catalog_search", [{ kind: "mcp", key: "docs_delete" }])).toMatchObject({ effect: "ask" })
        // Custom source restriction: plugin source allowed, project source denied.
        expect(yield* ask("lint_report", [{ kind: "custom", key: "lint_report", source: "plugin" }])).toMatchObject({
          effect: "allow",
        })
        expect(yield* ask("lint_report", [{ kind: "custom", key: "lint_report", source: "project" }])).toMatchObject({
          effect: "deny",
        })
        // Missing source cannot satisfy the source-constrained allow and falls to the deny fallback.
        expect(yield* ask("lint_report", [{ kind: "custom", key: "lint_report" }])).toMatchObject({ effect: "deny" })
        expect(yield* ask("lint_report", [])).toMatchObject({ effect: "allow" })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )
})
