import fs from "fs/promises"
import path from "path"
import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Layer, Option, Stream } from "effect"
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
import { ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import { KiloOrganizationPolicyPlugin, organizationPolicyKey } from "../src/gateway/organization-policy"

const it = testEffect(Layer.empty)

const orgID = "11111111-1111-4111-8111-111111111111"
const sessionID = Session.ID.make("ses_policy_tools")
const agent = Agent.ID.make("build")

type PolicyLayer = {
  readonly schema_version: 2
  readonly unrestricted_mode?: "allow" | "deny"
  readonly tools?: Record<string, unknown>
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
          Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) }))),
        ),
        Config.node.replace(config),
        Global.node.replace(tempGlobalLayer),
        Environment.node.replace(transformEnvironmentFiles()),
        Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
        Skill.node.replace(Layer.mock(Skill.Service, { get: () => Effect.succeed(undefined) })),
        SessionInstructions.node.replace(Layer.mock(SessionInstructions.Service, { discover: () => Effect.void })),
      ],
    ),
    config,
    Layer.succeed(Flag.Overrides, undefined),
  )
}

interface ManagedPolicyState {
  revision: number
  layers: readonly PolicyLayer[]
  configuration?: PolicyConfiguration
  etag: string
  fetches: number
  lastIfNoneMatch: string | null
  fail?: boolean
  notModified?: boolean
}

function installManagedPolicyState(state: ManagedPolicyState, directory: string) {
  return Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: (request) => {
            state.fetches++
            state.lastIfNoneMatch = request.headers.get("if-none-match")
            if (state.fail) return new Response("policy unavailable", { status: 503 })
            if (state.notModified && request.headers.get("if-none-match") === state.etag)
              return new Response(null, { status: 304, headers: { etag: state.etag } })
            const document = { ...policyDocument(state.layers, state.configuration), revision: state.revision }
            return Response.json(document, { headers: { etag: state.etag } })
          },
        }),
      ),
      (server) => Effect.sync(() => server.stop(true)),
    )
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
    yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(Effect.provideService(ManagedAccount, account))
  })
}

function installManagedPolicy(layers: readonly PolicyLayer[], directory: string, configuration?: PolicyConfiguration) {
  return installManagedPolicyState(
    { revision: 1, layers, configuration, etag: '"policy-1"', fetches: 0, lastIfNoneMatch: null },
    directory,
  )
}

const localRules = (...rules: Permission.Ruleset): Permission.Ruleset => [...rules]

const affect = (action: string, resource: string, effect: "allow" | "ask" | "deny"): Permission.Ruleset[number] =>
  ({ action, resource, effect }) as Permission.Ruleset[number]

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

const seeded = (
  files: Record<string, string>,
  rules: Permission.Ruleset,
  layers: readonly PolicyLayer[],
  body: (directory: string, registry: Tool.Interface) => Effect.Effect<void, unknown, never>,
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

const allowReadEdit = localRules(affect("read", "*", "allow"), affect("edit", "*", "allow"))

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
          expect(yield* executeTool(registry, call("read", { path: "allowed.txt" }))).toMatchObject({
            status: "completed",
            output: { type: "text", content: "public\n" },
          })
          expect(yield* executeTool(registry, call("read", { path: "secret.txt" }))).toMatchObject(blockedByOrg)
          expect(yield* executeTool(registry, call("write", { path: "absent.txt", content: "ok\n" }))).toMatchObject({
            status: "completed",
          })
          expect(yield* readFile(path.join(directory, "absent.txt"))).toBe("ok\n")
        }),
    ),
  )

  it.live("keeps folded write and apply_patch policy keys inert while edit governs all file mutations", () =>
    seeded(
      {},
      allowReadEdit,
      [{ schema_version: 2, tools: { write: "deny", apply_patch: "deny" } }],
      (directory, registry) =>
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
              call("patch", {
                patchText: "*** Begin Patch\n*** Update File: created.txt\n@@\n-two\n+three\n*** End Patch",
              }),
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
          expect(yield* executeTool(registry, call("write", { path: "other.txt", content: "other\n" }))).toMatchObject({
            status: "completed",
          })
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
        expect(JSON.stringify(yield* executeTool(registry, call("read", { path: external })))).not.toContain("outside")
        expect(yield* executeTool(registry, call("write", { path: external, content: "changed\n" }))).toMatchObject(
          blockedByOrg,
        )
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
        const ask = (action: string) => permission.ask({ sessionID, agent, action, resources: ["src/file.ts"] })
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
        expect(unattended).toMatchObject({
          reason: "Permission grep needs approval, and nobody is present to give it",
          code: "approval-required",
        })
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
        expect(yield* permission.ask({ sessionID, agent, action: "read", resources: ["src/file.ts"] })).toMatchObject({
          effect: "ask",
        })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("keeps explicit local pattern allows while unrestricted mode is denied", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("read", "*", "allow")])
        yield* installManagedPolicy([{ schema_version: 2, unrestricted_mode: "deny", tools: {} }], tmp.path)
        const permission = yield* Permission.Service
        expect(yield* permission.ask({ sessionID, agent, action: "read", resources: ["src/file.ts"] })).toMatchObject({
          effect: "allow",
        })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )
})

describe("organization policy approval provenance and revalidation", () => {
  it.live("exposes coarse approval provenance and one-time capabilities on live, listed, and replayed requests", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path)
        const state: ManagedPolicyState = {
          revision: 4,
          layers: [
            {
              schema_version: 2,
              tools: {
                grep: {
                  rules: [
                    { pattern: "public/*", action: "allow" },
                    { pattern: "src/secret-match.ts", action: "ask" },
                  ],
                  fallback: "ask",
                },
              },
            },
          ],
          etag: '"policy-r4"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const bus = yield* Bus.Service
        const asked = yield* Deferred.make<Permission.Request>()
        const unsubscribe = yield* bus.listen((event) =>
          event.type === Permission.Event.Asked.type
            ? Deferred.succeed(asked, event.data as Permission.Request).pipe(Effect.asVoid)
            : Effect.void,
        )
        yield* Effect.addFinalizer(() => unsubscribe)
        const fiber = yield* permission
          .assert({
            id: Permission.ID.create("per_org_ask"),
            sessionID,
            agent,
            action: "grep",
            resources: ["src/secret-match.ts"],
            save: ["src/*"],
          })
          .pipe(Effect.forkScoped)
        const live = yield* Deferred.await(asked)
        const expectedApproval = {
          cause: "organization-policy" as const,
          revision: 4,
          capabilities: { human: true, once: true as const, always: false, revalidate: true },
        }
        expect(live.approval).toEqual(expectedApproval)
        expect(live.message).toBe("Your organization requires a one-time approval for this action.")
        expect(live.save).toBeUndefined()
        expect(live.metadata).toBeUndefined()
        // Replay/refetch returns the same coarse provenance and never exposes policy contents or allowed patterns.
        const listed = yield* permission.list()
        expect(listed).toHaveLength(1)
        expect(listed[0]).toMatchObject({ id: live.id, approval: expectedApproval, message: live.message })
        expect(yield* permission.get(live.id)).toMatchObject({ approval: expectedApproval, message: live.message })
        const serialized = JSON.stringify(listed[0])
        expect(serialized).not.toContain(orgID)
        expect(serialized).not.toContain("scope")
        expect(serialized).not.toContain("public/*")
        expect(serialized).not.toContain("agent_permissions")
        // Automation cannot settle a human-only ask, and the request stays actionable.
        const automated = yield* permission.reply({ requestID: live.id, reply: "once" }).pipe(Effect.flip)
        expect(automated).toMatchObject({ _tag: "Permission.ReplyRefusedError", reason: "interactive-required" })
        expect(yield* permission.get(live.id)).toBeDefined()
        // A one-time ask also refuses "always" without resolving or saving a rule.
        const always = yield* permission
          .reply({ requestID: live.id, reply: "always", interactive: true })
          .pipe(Effect.flip)
        expect(always).toMatchObject({ _tag: "Permission.ReplyRefusedError", reason: "one-time-only" })
        expect(yield* permission.get(live.id)).toBeDefined()
        const saved = yield* PermissionSaved.Service
        expect(yield* saved.list({ projectID: Project.ID.global })).toEqual([])
        const fetchesBeforeReply = state.fetches
        yield* permission.reply({ requestID: live.id, reply: "once", interactive: true })
        yield* Fiber.join(fiber)
        expect(state.fetches).toBeGreaterThan(fetchesBeforeReply)
        expect(yield* permission.list()).toEqual([])
        // A reused approval cannot execute again.
        const reused = yield* permission
          .reply({ requestID: live.id, reply: "once", interactive: true })
          .pipe(Effect.flip)
        expect(reused).toMatchObject({ _tag: "Permission.NotFoundError" })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("refuses a stale approval after a revision change and does not execute the tool", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, allowReadEdit)
        const state: ManagedPolicyState = {
          revision: 1,
          layers: [{ schema_version: 2, tools: { edit: "ask" } }],
          etag: '"policy-r1"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const registry = yield* registerFileTools()
        const request = yield* Deferred.make<Permission.Request>()
        const bus = yield* Bus.Service
        const unsubscribe = yield* bus.listen((event) =>
          event.type === Permission.Event.Asked.type
            ? Deferred.succeed(request, event.data as Permission.Request).pipe(Effect.asVoid)
            : Effect.void,
        )
        yield* Effect.addFinalizer(() => unsubscribe)
        const fiber = yield* executeTool(
          registry,
          call("write", { path: "never.txt", content: "should not exist\n" }),
        ).pipe(Effect.forkScoped)
        const pending = yield* Deferred.await(request)
        expect(pending.approval).toMatchObject({ cause: "organization-policy", revision: 1 })
        const fetchesBefore = state.fetches
        // Publish a new revision that allows the action: the old approval is still stale and cannot execute.
        state.revision = 2
        state.etag = '"policy-r2"'
        state.layers = [{ schema_version: 2, tools: { edit: "allow" } }]
        const permission = yield* Permission.Service
        const replied: string[] = []
        const stopReplies = yield* bus.listen((event) =>
          event.type === Permission.Event.Replied.type
            ? Effect.sync(() => {
                replied.push((event.data as { reply: string }).reply)
              })
            : Effect.void,
        )
        yield* Effect.addFinalizer(() => stopReplies)
        yield* permission.reply({ requestID: pending.id, reply: "once", interactive: true })
        expect(yield* Fiber.join(fiber)).toMatchObject({
          status: "error",
          error: {
            message:
              "Organization permission policy changed before execution. Retry the operation for a new authorization.",
          },
        })
        // A failed revalidation publishes a rejection, never a committed approval event.
        expect(replied).not.toContain("once")
        expect(replied.at(-1)).toBe("reject")
        expect(state.fetches).toBeGreaterThan(fetchesBefore)
        expect(state.lastIfNoneMatch).toBe('"policy-r1"')
        expect(yield* fileExists(path.join(tmp.path, "never.txt"))).toBe(false)
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("denies a pending request when the refreshed policy now denies it, without disclosing patterns", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path)
        const state: ManagedPolicyState = {
          revision: 1,
          layers: [{ schema_version: 2, tools: { webfetch: "ask" } }],
          etag: '"policy-r1"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const id = Permission.ID.create("per_org_deny")
        const fiber = yield* permission
          .assert({
            id,
            sessionID,
            agent,
            action: "webfetch",
            resources: ["example.test"],
          })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && !(yield* permission.get(id)); attempt++) yield* Effect.sleep(5)
        state.revision = 2
        state.etag = '"policy-r2"'
        state.layers = [{ schema_version: 2, tools: { webfetch: "deny" } }]
        yield* permission.reply({ requestID: id, reply: "once", interactive: true })
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isFailure(exit)).toBe(true)
        const error = Option.getOrUndefined(Exit.findErrorOption(exit))
        expect(error).toMatchObject({
          _tag: "Permission.BlockedError",
          reason: "Blocked by your organization's policy",
          code: "organization-policy",
        })
        expect(JSON.stringify(error)).not.toContain(orgID)
        expect(JSON.stringify(error)).not.toContain('"*"')
        expect(yield* permission.list()).toEqual([])
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("requires a person for disable_auto_approve manual asks and keeps local asks under an allow", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("read", "*", "ask")])
        const state: ManagedPolicyState = {
          revision: 6,
          layers: [{ schema_version: 2, tools: { read: "allow" } }],
          configuration: { disable_auto_approve: true },
          etag: '"policy-r6"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const manualAsk = yield* permission.ask({
          sessionID,
          agent,
          action: "read",
          resources: ["src/file.ts"],
          save: ["src/*"],
        })
        const manual = yield* permission.get(manualAsk.id)
        expect(manualAsk).toMatchObject({ effect: "ask" })
        expect(manual).toMatchObject({
          message: "Your organization has disabled automatic approval, so this action needs your approval.",
          approval: {
            cause: "organization-manual",
            revision: 6,
            capabilities: { human: true, once: true, always: true, revalidate: true },
          },
        })
        const refused = yield* permission.reply({ requestID: manualAsk.id, reply: "once" }).pipe(Effect.flip)
        expect(refused).toMatchObject({ _tag: "Permission.ReplyRefusedError", reason: "interactive-required" })
        expect(yield* permission.get(manualAsk.id)).toBeDefined()
        yield* permission.reply({ requestID: manualAsk.id, reply: "once", interactive: true })
        expect(yield* permission.list()).toEqual([])
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("keeps a local ask under an organization allow local, with revision revalidation and local choices", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("read", "*", "ask")])
        const state: ManagedPolicyState = {
          revision: 3,
          layers: [{ schema_version: 2, tools: { read: "allow" } }],
          etag: '"policy-r3"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const localAsk = yield* permission.ask({
          sessionID,
          agent,
          action: "read",
          resources: ["src/file.ts"],
          save: ["src/*"],
        })
        const local = yield* permission.get(localAsk.id)
        expect(localAsk.effect).toBe("ask")
        expect(local?.message).toBeUndefined()
        expect(local?.approval).toEqual({
          cause: "local",
          revision: 3,
          capabilities: { human: false, once: true, always: true, revalidate: true },
        })
        // Local choices stay usable without an interactive human capability.
        yield* permission.reply({ requestID: localAsk.id, reply: "once" })
        expect(yield* permission.list()).toEqual([])
        // A new managed revision still invalidates a pending local approval before it executes.
        const id = Permission.ID.create("per_local_revision")
        const fiber = yield* permission
          .assert({
            id,
            sessionID,
            agent,
            action: "read",
            resources: ["src/file.ts"],
          })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && !(yield* permission.get(id)); attempt++) yield* Effect.sleep(5)
        state.revision = 4
        state.etag = '"policy-r4"'
        yield* permission.reply({ requestID: id, reply: "once" })
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toMatchObject({
          _tag: "Permission.BlockedError",
          code: "policy-changed",
        })
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("accepts a 304-revalidated unchanged policy before committing an approval", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path)
        const state: ManagedPolicyState = {
          revision: 1,
          layers: [{ schema_version: 2, tools: { read: "ask" } }],
          etag: '"policy-304"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const id = Permission.ID.create("per_org_304")
        const fiber = yield* permission
          .assert({ id, sessionID, agent, action: "read", resources: ["src/file.ts"] })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && !(yield* permission.get(id)); attempt++) yield* Effect.sleep(5)
        state.notModified = true
        const fetchesBefore = state.fetches
        yield* permission.reply({ requestID: id, reply: "once", interactive: true })
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.fetches).toBeGreaterThan(fetchesBefore)
        expect(state.lastIfNoneMatch).toBe('"policy-304"')
        expect(yield* permission.list()).toEqual([])
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("does not persist or release followers when an always reply fails revalidation", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("read", "*", "ask")])
        const state: ManagedPolicyState = {
          revision: 1,
          layers: [{ schema_version: 2, tools: { read: "allow" } }],
          etag: '"policy-r1"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const firstID = Permission.ID.create("per_local_first")
        const secondID = Permission.ID.create("per_local_second")
        const firstFiber = yield* permission
          .assert({
            id: firstID,
            sessionID,
            agent,
            action: "read",
            resources: ["src/a.ts"],
            save: ["src/*"],
          })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && !(yield* permission.get(firstID)); attempt++) yield* Effect.sleep(5)
        const second = yield* permission.ask({
          id: secondID,
          sessionID,
          agent,
          action: "read",
          resources: ["src/b.ts"],
          save: ["src/*"],
        })
        expect(yield* permission.get(second.id)).toBeDefined()
        state.revision = 2
        state.etag = '"policy-r2"'
        yield* permission.reply({ requestID: firstID, reply: "always" })
        const exit = yield* Fiber.await(firstFiber)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toMatchObject({
          _tag: "Permission.BlockedError",
          code: "policy-changed",
        })
        const saved = yield* PermissionSaved.Service
        expect(yield* saved.list({ projectID: Project.ID.global })).toEqual([])
        expect(yield* permission.get(second.id)).toBeDefined()
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("commits an always reply under unrestricted_mode deny without a spurious policy-changed", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path, [affect("read", "*", "ask")])
        const state: ManagedPolicyState = {
          revision: 1,
          layers: [{ schema_version: 2, unrestricted_mode: "deny", tools: { read: "allow" } }],
          etag: '"policy-r1"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const id = Permission.ID.create("per_unrestricted_always")
        const fiber = yield* permission
          .assert({ id, sessionID, agent, action: "read", resources: ["src/a.ts"], save: ["src/*"] })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && !(yield* permission.get(id)); attempt++) yield* Effect.sleep(5)
        expect(yield* permission.get(id)).toMatchObject({
          approval: { cause: "organization-manual", capabilities: { human: true, always: true } },
        })
        yield* permission.reply({ requestID: id, reply: "always", interactive: true })
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        const saved = yield* PermissionSaved.Service
        expect(yield* saved.list({ projectID: Project.ID.global })).toHaveLength(1)
        expect(yield* permission.list()).toEqual([])
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )

  it.live("fails closed when a revalidation refresh cannot be verified", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* prepareSession(tmp.path)
        const state: ManagedPolicyState = {
          revision: 1,
          layers: [{ schema_version: 2, tools: { read: "ask" } }],
          etag: '"policy-r1"',
          fetches: 0,
          lastIfNoneMatch: null,
        }
        yield* installManagedPolicyState(state, tmp.path)
        const permission = yield* Permission.Service
        const id = Permission.ID.create("per_org_unavailable")
        const fiber = yield* permission
          .assert({ id, sessionID, agent, action: "read", resources: ["src/file.ts"] })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && !(yield* permission.get(id)); attempt++) yield* Effect.sleep(5)
        state.fail = true
        yield* permission.reply({ requestID: id, reply: "once", interactive: true })
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toMatchObject({
          _tag: "Permission.BlockedError",
          reason: "Your organization's policy could not be verified, so this action is blocked.",
          code: "organization-unavailable",
        })
        expect(yield* permission.list()).toEqual([])
      }).pipe(Effect.provide(toolLayer(tmp.path))),
    ),
  )
})

test("organizationPolicyKey ignores validation renewal but changes with policy identity", () => {
  const base = {
    state: "active" as const,
    organizationID: orgID,
    accountVersion: "v-org",
    revision: 3,
    policy: policyDocument([{ schema_version: 2, tools: { read: "allow" } }]) as never,
    flags: {
      disableAutoApprove: false,
      disableTelemetry: false,
      hideSessionDollarValues: false,
      disableClientByok: false,
    },
    unrestricted: true,
    validatedAt: 1000,
    expiresAt: 61000,
  }
  expect(organizationPolicyKey({ ...base, validatedAt: 2000, expiresAt: 62000 })).toBe(organizationPolicyKey(base))
  expect(organizationPolicyKey({ ...base, revision: 4 })).not.toBe(organizationPolicyKey(base))
  expect(organizationPolicyKey({ ...base, policy: {} as never })).not.toBe(organizationPolicyKey(base))
})
