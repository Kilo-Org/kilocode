import { describe, expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { PermissionSaved } from "@opencode/core/permission/saved"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTable } from "@opencode/core/session/sql"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Layer, Stream } from "effect"
import { location } from "../../core/test/fixture/location"
import { testEffect } from "../../core/test/lib/effect"
import { ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import { KiloOrganizationPolicyPlugin } from "../src/gateway/organization-policy"
import { OrganizationShell } from "../src/gateway/organization-shell"

const it = testEffect(Layer.empty)

const orgID = "11111111-1111-4111-8111-111111111111"
const sessionID = Session.ID.make("ses_shell_policy")
const agent = Agent.ID.make("build")

type ShellBlock = {
  readonly allowed_shells: readonly string[]
  readonly fallback: "allow" | "ask" | "deny"
  readonly rules: readonly { readonly pattern: string; readonly action: "allow" | "ask" | "deny" }[]
}

const policyDocument = (shell: ShellBlock | null) => ({
  schema_version: 2,
  organization_id: orgID,
  revision: 1,
  max_age_seconds: 300,
  managed: true,
  policy: {
    agent_permissions: {
      layers: [shell ? { schema_version: 2, shell } : { schema_version: 2, tools: { edit: "deny" } }],
    },
  },
})

const permissionLayer = (directory: string) => {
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
        Config.node,
      ]),
      [
        Location.node.replace(
          Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) }))),
        ),
        Config.node.replace(config),
      ],
    ),
    config,
  )
}

function installManagedPolicy(shell: ShellBlock | null, directory: string) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => Response.json(policyDocument(shell), { headers: { etag: '"policy-1"' } }),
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

const prepareSession = (directory: string) =>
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
        slug: "shell-policy",
        directory,
        title: "shell policy",
        version: "test",
        agent,
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    const agents = yield* Agent.Service
    yield* agents.transform((editor) =>
      editor.update(agent, (value) => {
        value.permissions = [{ action: "shell", resource: "*", effect: "allow" }]
      }),
    )
  })

const scenario = (
  directory: string,
  shell: ShellBlock | null,
  body: (permission: Permission.Interface) => Effect.Effect<any, any, any>,
) =>
  Effect.gen(function* () {
    yield* prepareSession(directory)
    yield* installManagedPolicy(shell, directory)
    const permission = yield* Permission.Service
    return yield* body(permission)
  }).pipe(Effect.provide(permissionLayer(directory)))

const ask = (
  permission: Permission.Interface,
  input: { readonly resources: readonly string[]; readonly shell: string; readonly command?: string },
) =>
  permission.ask({
    id: Permission.ID.create(`per_shell_${crypto.randomUUID()}`),
    sessionID,
    agent,
    action: "shell",
    resources: input.resources,
    metadata: { shell: input.shell, command: input.command ?? input.resources.join(" ") },
  })

describe("organization shell policy enforcement", () => {
  const rules: ShellBlock = {
    allowed_shells: ["bash", "zsh", "powershell"],
    fallback: "ask",
    rules: [
      { pattern: "git status *", action: "allow" },
      { pattern: "rm *", action: "deny" },
      { pattern: "Get-ChildItem Internal *", action: "deny" },
      { pattern: "git log *", action: "allow" },
    ],
  }

  it.live("evaluates command rules on the executing interpreter, allows and denies as declared", () =>
    scenario("/project-shell-rules", rules, (permission) =>
      Effect.gen(function* () {
        expect(yield* ask(permission, { shell: "/bin/bash", resources: ["git status -s"] })).toMatchObject({
          effect: "allow",
        })
        expect(yield* ask(permission, { shell: "/bin/zsh", resources: ["git log -1"] })).toMatchObject({
          effect: "allow",
        })
        expect(yield* ask(permission, { shell: "/bin/bash", resources: ["rm -rf nothing"] })).toMatchObject({
          effect: "deny",
        })
        expect(
          yield* ask(permission, {
            shell: "/bin/bash",
            resources: ["FOO=bar rm -rf nothing"],
            command: "FOO=bar rm -rf nothing",
          }),
        ).toMatchObject({ effect: "deny" })
        const asked = yield* ask(permission, { shell: "/bin/bash", resources: ["ls -la"] })
        expect(asked).toMatchObject({ effect: "ask" })
        yield* permission.reply({ requestID: asked.id, reply: "reject" })
      }),
    ),
  )

  it.live("denies compound and uncertain parses conservatively", () =>
    scenario(
      "/project-shell-uncertain",
      {
        ...rules,
        fallback: "allow",
        rules: [{ pattern: "git status *", action: "allow" }, { pattern: "rm *", action: "deny" }],
      },
      (permission) =>
        Effect.gen(function* () {
          // A chain is denied when any segment is denied, even under an allow fallback.
          expect(
            yield* ask(permission, { shell: "/bin/bash", resources: ["echo ok", "rm -rf nothing"] }),
          ).toMatchObject({ effect: "deny" })
          // An uncertain parse never takes the allow fallback.
          const uncertain = yield* ask(permission, {
            shell: "/bin/bash",
            resources: [],
            command: "alias p=true; printf x",
          })
          expect(uncertain).toMatchObject({ effect: "ask" })
          yield* permission.reply({ requestID: uncertain.id, reply: "reject" })
          expect(
            yield* ask(permission, { shell: "/bin/bash", resources: ["echo $(date)"], command: "echo $(date)" }),
          ).toMatchObject({ effect: "allow" })
        }),
    ),
  )

  it.live("denies excluded and unsupported interpreters without suggesting alternatives", () =>
    scenario(
      "/project-shell-excluded",
      { allowed_shells: ["powershell"], fallback: "allow", rules: [] },
      (permission) =>
        Effect.gen(function* () {
          expect(yield* ask(permission, { shell: "/bin/bash", resources: ["echo hi"] })).toMatchObject({
            effect: "deny",
          })
          expect(yield* ask(permission, { shell: "/usr/bin/fish", resources: ["echo hi"] })).toMatchObject({
            effect: "deny",
          })
        }),
    ),
  )

  it.live("matches PowerShell built-in aliases and case-insensitively while keeping argument case", () =>
    scenario(
      "/project-shell-powershell",
      {
        allowed_shells: ["powershell"],
        fallback: "allow",
        rules: [
          { pattern: "Get-ChildItem Internal *", action: "deny" },
          { pattern: "get-content C:/Data/*", action: "deny" },
        ],
      },
      (permission) =>
        Effect.gen(function* () {
          expect(
            yield* ask(permission, { shell: "/usr/local/bin/pwsh", resources: ["gci Internal"] }),
          ).toMatchObject({ effect: "deny" })
          expect(
            yield* ask(permission, {
              shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
              resources: ["GCI Internal"],
            }),
          ).toMatchObject({ effect: "deny" })
          expect(
            yield* ask(permission, { shell: "/usr/local/bin/pwsh", resources: ["Get-ChildItem Internal"] }),
          ).toMatchObject({ effect: "deny" })
          expect(
            yield* ask(permission, {
              shell: "/usr/local/bin/pwsh",
              resources: ['& "Get-ChildItem" Internal'],
              command: '& "Get-ChildItem" Internal',
            }),
          ).toMatchObject({ effect: "deny" })
          // Argument case stays significant.
          expect(
            yield* ask(permission, { shell: "/usr/local/bin/pwsh", resources: ["Get-Content C:\\Data\\secret"] }),
          ).toMatchObject({ effect: "deny" })
          expect(
            yield* ask(permission, { shell: "/usr/local/bin/pwsh", resources: ["Get-Content C:\\data\\secret"] }),
          ).toMatchObject({ effect: "allow" })
        }),
    ),
  )

  it.live("blocks a denied shell command through assert and never persists a managed ask", () =>
    scenario(
      "/project-shell-assert",
      {
        allowed_shells: ["bash"],
        fallback: "ask",
        rules: [
          { pattern: "git status *", action: "allow" },
          { pattern: "rm *", action: "deny" },
        ],
      },
      (permission) =>
        Effect.gen(function* () {
          const denied = yield* permission
            .assert({
              id: Permission.ID.create("per_denied"),
              sessionID,
              agent,
              action: "shell",
              resources: ["rm -rf nothing"],
              save: ["rm *"],
              metadata: { shell: "/bin/bash", command: "rm -rf nothing" },
            })
            .pipe(Effect.flip)
          expect(denied).toBeInstanceOf(Permission.BlockedError)

          const asked = yield* ask(permission, { shell: "/bin/bash", resources: ["ls -la"] })
          expect(asked).toMatchObject({ effect: "ask" })
          const requests = yield* permission.list()
          expect(requests).toHaveLength(1)
          expect(requests[0]).toMatchObject({ action: "shell", resources: ["ls -la"] })

          // A matching allow executes without prompting and is not persisted.
          expect(yield* ask(permission, { shell: "/bin/bash", resources: ["git status -s"] })).toMatchObject({
            effect: "allow",
          })
          const saved = yield* PermissionSaved.Service
          expect(yield* saved.list({ projectID: Project.ID.global })).toEqual([])
          // Clear the pending ask so the scope can close cleanly.
          yield* permission.reply({ requestID: asked.id, reply: "reject" })
        }),
    ),
  )

  it.live("keeps a local deny stricter than an organization shell allow", () =>
    scenario(
      "/project-shell-local",
      { allowed_shells: ["bash"], fallback: "allow", rules: [{ pattern: "git *", action: "allow" }] },
      (permission) =>
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          yield* agents.transform((editor) =>
            editor.update(agent, (value) => {
              value.permissions = [
                { action: "shell", resource: "*", effect: "allow" },
                { action: "shell", resource: "git push *", effect: "deny" },
              ]
            }),
          )
          expect(yield* ask(permission, { shell: "/bin/bash", resources: ["git status -s"] })).toMatchObject({
            effect: "allow",
          })
          expect(yield* ask(permission, { shell: "/bin/bash", resources: ["git push origin"] })).toMatchObject({
            effect: "deny",
          })
        }),
    ),
  )

  it.live("preserves the native shell permission behavior for a policy without a shell block", () =>
    scenario("/project-shell-absent", null, (permission) =>
      Effect.gen(function* () {
        expect(yield* ask(permission, { shell: "/bin/bash", resources: ["echo hi"] })).toMatchObject({
          effect: "allow",
        })
      }),
    ),
  )

  it.live("uses the target platform for bare PowerShell shells", () =>
    scenario(
      "/project-shell-target-platform",
      { allowed_shells: ["powershell"], fallback: "allow", rules: [{ pattern: "Get-ChildItem *", action: "deny" }] },
      (permission) =>
        Effect.gen(function* () {
          const windows = yield* permission.ask({
            id: Permission.ID.create("per_shell_remote_windows"),
            sessionID,
            agent,
            action: "shell",
            resources: ["ls Internal"],
            metadata: { shell: "pwsh", platform: "win32", command: "ls Internal" },
          })
          expect(windows).toMatchObject({ effect: "deny" })
          const posix = yield* permission.ask({
            id: Permission.ID.create("per_shell_remote_posix"),
            sessionID,
            agent,
            action: "shell",
            resources: ["ls Internal"],
            metadata: { shell: "pwsh", platform: "posix", command: "ls Internal" },
          })
          expect(posix).toMatchObject({ effect: "allow" })
        }),
    ),
  )

  it.live("uses the target platform for metadata-less shell decisions", () =>
    scenario(
      "/project-shell-platform-default",
      {
        allowed_shells: ["bash", "zsh", "powershell"],
        fallback: "allow",
        rules: [{ pattern: "Get-ChildItem *", action: "deny" }],
      },
      (permission) =>
        Effect.gen(function* () {
          const denied = yield* permission.ask({
            id: Permission.ID.create("per_shell_platform_default"),
            sessionID,
            agent,
            action: "shell",
            resources: ["ls Internal"],
            metadata: { platform: "win32", command: "ls Internal" },
          })
          expect(denied).toMatchObject({ effect: "deny" })
        }),
    ),
  )

  it.live("keeps parse uncertainty when the permission request has no shell metadata", () =>
    scenario(
      "/project-shell-metadata-less",
      {
        allowed_shells: ["bash", "zsh", "sh", "dash", "ksh", "powershell"],
        fallback: "allow",
        rules: [{ pattern: "rm *", action: "deny" }],
      },
      (permission) =>
        Effect.gen(function* () {
          const opaque = yield* permission.ask({
            id: Permission.ID.create("per_shell_opaque"),
            sessionID,
            agent,
            action: "shell",
            resources: [],
            metadata: { command: "echo ${x" },
          })
          expect(opaque).toMatchObject({ effect: "ask" })
          yield* permission.reply({ requestID: opaque.id, reply: "reject" })
          const reason = yield* permission.ask({
            id: Permission.ID.create("per_shell_reason"),
            sessionID,
            agent,
            action: "shell",
            resources: ["printf x"],
            metadata: { reason: "dynamic-execution" },
          })
          expect(reason).toMatchObject({ effect: "ask" })
          yield* permission.reply({ requestID: reason.id, reply: "reject" })
        }),
    ),
  )

  it.effect("derives the PowerShell edition from the interpreter path and keeps known opaque parses uncertain", () =>
    Effect.sync(() => {
      expect(OrganizationShell.interpreter("C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toMatchObject({
        kind: "powershell",
        name: "pwsh",
        edition: "windows",
      })
      expect(
        OrganizationShell.interpreter("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
      ).toMatchObject({ kind: "powershell", name: "powershell", edition: "desktop" })
      if (process.platform !== "win32") {
        expect(OrganizationShell.interpreter("/usr/local/bin/pwsh")).toMatchObject({
          kind: "powershell",
          name: "pwsh",
          edition: "unix",
        })
        expect(OrganizationShell.interpreter("pwsh")).toMatchObject({ edition: "unix" })
        expect(OrganizationShell.interpreter("pwsh", "posix")).toMatchObject({ edition: "unix" })
      }
      expect(OrganizationShell.interpreter("pwsh", "win32")).toMatchObject({
        kind: "powershell",
        name: "pwsh",
        edition: "windows",
      })
      expect(OrganizationShell.interpreter("powershell", "win32")).toMatchObject({
        kind: "powershell",
        name: "powershell",
        edition: "desktop",
      })
      expect(OrganizationShell.classify("/bin/bash", undefined, ["echo hi"], true)).toMatchObject({
        commands: ["echo hi"],
        uncertain: true,
      })
    }),
  )
})
