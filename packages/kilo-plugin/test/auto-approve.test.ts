import { describe, expect, test } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { PermissionSaved } from "@opencode/core/permission/saved"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Rpc } from "@opencode/core/rpc"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTable } from "@opencode/core/session/sql"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Document, Event, type Entry } from "@opencode/schema/config"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { location } from "../../core/test/fixture/location"
import { testEffect } from "../../core/test/lib/effect"
import { installPermission } from "../src/agent-manager/permission"
import { installAutoApprove, autoApproveState, isAutoApproveEnabled } from "../src/auto-approve"
import { ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import { KiloOrganizationPolicyPlugin } from "../src/gateway/organization-policy"

const resolveIdentity = (file: string) => Effect.succeed(file)
const document = (value?: boolean, file?: string) =>
  new Document({
    type: "document",
    ...(file ? { path: AbsolutePath.make(file) } : {}),
    info: new KiloConfigPolicy.Info(value === undefined ? {} : { auto_approve: value }),
  })

describe("autoApproveState", () => {
  test("resolves effective state across all loaded global and non-global documents", async () => {
    const state = (entries: Entry[], resolve = resolveIdentity) =>
      Effect.runPromise(autoApproveState(entries, "/global", resolve))
    const enabled = (entries: Entry[], resolve = resolveIdentity) =>
      Effect.runPromise(isAutoApproveEnabled(entries, "/global", resolve))

    expect(await state([])).toBe("disabled")
    expect(await state([document(true, "/global/kilo2.json")])).toBe("enabled")
    // A lower-precedence global true remains enabled when a higher-precedence global file omits the key.
    expect(await state([document(true, "/global/kilo2.json"), document(undefined, "/global/kilo2.jsonc")])).toBe(
      "enabled",
    )
    expect(await state([document(true, "/global/kilo2.json"), document(false, "/global/kilo2.jsonc")])).toBe("disabled")
    expect(await state([document(true, "/project/kilo2.json")])).toBe("disabled")
    expect(await state([document(true, "/global/kilo2.json"), document(false, "/project/kilo2.json")])).toBe("narrowed")
    // A lower-precedence project false still narrows even when a nearer project file omits the key or sets true.
    expect(
      await state([
        document(true, "/global/kilo2.json"),
        document(false, "/project/.kilo2/kilo2.json"),
        document(undefined, "/project/sub/kilo2.json"),
      ]),
    ).toBe("narrowed")
    expect(
      await state([
        document(true, "/global/kilo2.json"),
        document(false, "/project/kilo2.json"),
        document(true, "/project/sub/kilo2.json"),
      ]),
    ).toBe("narrowed")
    expect(await state([document(false, "/global/kilo2.json"), document(true, "/project/kilo2.json")])).toBe("disabled")
    expect(await state([document(true)])).toBe("disabled")
    expect(await state([document(true, "/global/kilo2.json"), document(false)])).toBe("narrowed")
    expect(await enabled([document(true, "/global/kilo2.json"), document(false, "/project/kilo2.json")])).toBe(false)
    // Symlinked roots resolve before comparison (for example /tmp -> /private/tmp on macOS).
    expect(
      await state([document(true, "/private/global/kilo2.json")], (file) =>
        Effect.succeed(file.startsWith("/global") ? `/private${file}` : file),
      ),
    ).toBe("enabled")
  })
})

const current = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
)
const globalLayer = Layer.succeed(Global.Service, Global.Service.of(Global.make({ config: "/global" })))
const entries: Entry[] = []
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      FSUtil.node,
      Global.node,
      Config.node,
      SessionStore.node,
      PermissionSaved.node,
      Agent.node,
      PluginHooks.node,
      Rpc.node,
      Permission.node,
    ]),
    [Location.node.replace(current), Global.node.replace(globalLayer), Config.node.replace(Config.testLayer(entries))],
  ),
)

const sessionID = Session.ID.make("ses_auto_approve_plugin")

function setup(initial: Entry[] = [], rules: Permission.Ruleset = []) {
  return Effect.gen(function* () {
    entries.splice(0, entries.length, ...initial)
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id: sessionID,
        project_id: Project.ID.global,
        slug: "test",
        directory: "/project",
        title: "test",
        version: "test",
        agent: Agent.ID.make("test"),
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    const agents = yield* Agent.Service
    yield* agents.transform((editor) =>
      editor.update(Agent.ID.make("test"), (agent) => {
        agent.permissions = [...rules]
      }),
    )
    const hooks = yield* PluginHooks.Service
    const rpc = yield* Rpc.Service
    const bus = yield* Bus.Service
    const ctx = {
      permission: {
        hook: (name: "evaluate", callback: Parameters<Context["permission"]["hook"]>[1]) =>
          hooks.register("permission", name, callback),
      },
      rpc: {
        register: rpc.register,
      },
      event: {
        subscribe: () => bus.subscribe(Event.Updated),
      },
    }
    yield* installAutoApprove(ctx)
    return { ctx, rpcGet: () => rpc.call("kilocode.auto-approve", "get", {}) }
  })
}

function assertion(input: Partial<Permission.AssertInput> = {}): Permission.AssertInput {
  return {
    id: Permission.ID.create("per_test"),
    sessionID,
    action: "read",
    resources: ["src/index.ts"],
    ...input,
  }
}

const managedOrganization = "11111111-1111-4111-8111-111111111111"

const readAllowPolicy = (layer: Record<string, unknown> = {}, configuration?: Record<string, true>) => ({
  schema_version: 2,
  organization_id: managedOrganization,
  revision: 1,
  max_age_seconds: 300,
  managed: true,
  policy: {
    agent_permissions: {
      layers: [{ schema_version: 2, tools: { read: "allow" }, ...layer }],
    },
    ...(configuration ? { client_configuration: configuration } : {}),
  },
})

function installManagedPolicy(document: unknown, directory = "/project", fail = false) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          fail
            ? new Response("unavailable", { status: 503 })
            : Response.json(document, { headers: { etag: '"policy-1"' } }),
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
          organization: async () => managedOrganization,
          policyToken: async () => ({
            access: "policy-read-token",
            expiresAt: Date.now() + 60_000,
            origin: server.url.origin,
            organization: managedOrganization,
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
      }),
    (server) => Effect.sync(() => server.stop(true)),
  )
}

describe("KiloAutoApprovePlugin", () => {
  it.effect("reports effective enabled, narrowed and disabled state through its RPC", () =>
    Effect.gen(function* () {
      const { rpcGet } = yield* setup([])
      expect(yield* rpcGet()).toEqual({ state: "disabled" })
      entries.splice(0, entries.length, document(true, "/global/kilo2.json"))
      expect(yield* rpcGet()).toEqual({ state: "enabled" })
      entries.push(document(false, "/project/.kilo2/kilo2.json"))
      expect(yield* rpcGet()).toEqual({ state: "narrowed" })
    }),
  )

  it.effect("allows an ordinary ask when global auto_approve is on", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")])
      const permission = yield* Permission.Service
      expect(yield* permission.ask(assertion())).toEqual({ id: Permission.ID.create("per_test"), effect: "allow" })
      expect(yield* permission.list()).toEqual([])
    }),
  )

  it.effect("ignores a project config trying to enable auto_approve", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/project/kilo2.json")])
      const permission = yield* Permission.Service
      expect(yield* permission.ask(assertion())).toEqual({ id: Permission.ID.create("per_test"), effect: "ask" })
      expect(yield* permission.list()).toHaveLength(1)
    }),
  )

  it.effect("keeps an explicit configured deny", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")], [{ action: "read", resource: "*", effect: "deny" }])
      const permission = yield* Permission.Service
      const blocked = yield* permission.assert(assertion()).pipe(Effect.flip)
      expect(blocked).toBeInstanceOf(Permission.BlockedError)
    }),
  )

  it.effect(
    "blocks global auto-approve when the organization disables automatic approval, even for an allowed action",
    () =>
      Effect.gen(function* () {
        yield* setup([document(true, "/global/kilo2.json")])
        yield* installManagedPolicy(readAllowPolicy({}, { disable_auto_approve: true }))
        const permission = yield* Permission.Service
        expect(yield* permission.ask(assertion())).toMatchObject({ effect: "ask" })
        expect(yield* permission.list()).toHaveLength(1)
      }),
  )

  it.effect("never auto-approves a one-time organization ask", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")])
      yield* installManagedPolicy(readAllowPolicy({ tools: { read: "ask" } }))
      const permission = yield* Permission.Service
      const asked = yield* permission.ask(assertion())
      expect(asked).toMatchObject({ effect: "ask" })
      const [request] = yield* permission.list()
      expect(request).toMatchObject({
        id: asked.id,
        approval: {
          cause: "organization-policy",
          capabilities: { human: true, once: true, always: false, revalidate: true },
        },
      })
      expect(request?.approval?.capabilities.human).toBe(true)
      expect(request?.metadata).toBeUndefined()
    }),
  )

  it.effect(
    "blocks global auto-approve when the organization prohibits unrestricted mode, even for an allowed action",
    () =>
      Effect.gen(function* () {
        yield* setup([document(true, "/global/kilo2.json")])
        yield* installManagedPolicy(readAllowPolicy({ unrestricted_mode: "deny" }))
        const permission = yield* Permission.Service
        expect(yield* permission.ask(assertion())).toMatchObject({ effect: "ask" })
        expect(yield* permission.list()).toHaveLength(1)
      }),
  )

  it.effect("keeps global auto-approve for an allowed action when the organization permits unrestricted work", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")])
      yield* installManagedPolicy(readAllowPolicy())
      const permission = yield* Permission.Service
      expect(yield* permission.ask(assertion())).toEqual({ id: Permission.ID.create("per_test"), effect: "allow" })
    }),
  )

  it.effect("does not treat a zero-resource ask as a configured allow when automatic approval is disabled", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")])
      yield* installManagedPolicy(readAllowPolicy({}, { disable_auto_approve: true }))
      const permission = yield* Permission.Service
      expect(yield* permission.ask(assertion({ id: Permission.ID.create("per_empty"), resources: [] }))).toMatchObject({
        effect: "ask",
      })
      expect(yield* permission.list()).toHaveLength(1)
    }),
  )

  it.effect("fails closed instead of auto-approving when the organization policy is unavailable", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")])
      yield* installManagedPolicy(readAllowPolicy(), "/project", true)
      const permission = yield* Permission.Service
      expect(yield* permission.ask(assertion())).toMatchObject({ effect: "deny" })
      expect(yield* permission.list()).toEqual([])
    }),
  )

  it.effect("leaves human-only interactive requests for a person", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")])
      const permission = yield* Permission.Service
      expect(yield* permission.ask(assertion({ metadata: { interactive: true } }))).toMatchObject({ effect: "ask" })
      expect(yield* permission.list()).toHaveLength(1)
    }),
  )

  it.effect("does not widen unattended automation rules", () =>
    Effect.gen(function* () {
      yield* setup([document(true, "/global/kilo2.json")])
      const permission = yield* Permission.Service
      const result = yield* permission
        .ask(assertion({ action: "shell", resources: ["rm -rf /tmp/x"] }))
        .pipe(Effect.provideService(Permission.Unattended, []))
      expect(result).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("lets hardening hooks registered after it still require approval", () =>
    Effect.gen(function* () {
      const { ctx } = yield* setup([document(true, "/global/kilo2.json")])
      yield* installPermission(ctx)
      const permission = yield* Permission.Service
      expect(yield* permission.ask(assertion({ action: "agent_manager", resources: ["prompt"] }))).toMatchObject({
        effect: "ask",
      })
    }),
  )

  it.effect("drains waiting ordinary requests when auto_approve turns on and keeps interactive ones pending", () =>
    Effect.gen(function* () {
      yield* setup([])
      const permission = yield* Permission.Service
      const bus = yield* Bus.Service
      const ordinaryID = Permission.ID.create("per_ordinary")
      const interactiveID = Permission.ID.create("per_interactive")
      const ordinaryAsked = yield* Deferred.make<void>()
      const interactiveAsked = yield* Deferred.make<void>()
      const unsubscribe = yield* bus.listen((event) => {
        if (event.type !== Permission.Event.Asked.type) return Effect.void
        const request = event.data as Permission.Request
        if (request.id === ordinaryID) return Deferred.succeed(ordinaryAsked, undefined).pipe(Effect.asVoid)
        if (request.id === interactiveID) return Deferred.succeed(interactiveAsked, undefined).pipe(Effect.asVoid)
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsubscribe)

      const ordinaryFiber = yield* permission.assert(assertion({ id: ordinaryID })).pipe(Effect.forkScoped)
      const interactiveFiber = yield* permission
        .assert(assertion({ id: interactiveID, metadata: { interactive: true } }))
        .pipe(Effect.forkScoped)
      yield* Deferred.await(ordinaryAsked)
      yield* Deferred.await(interactiveAsked)

      entries.splice(0, entries.length, document(true, "/global/kilo2.json"))
      yield* bus.publish(Event.Updated, {})
      yield* Fiber.join(ordinaryFiber)

      const remaining = yield* permission.list()
      expect(remaining.map((item) => item.id)).toEqual([interactiveID])
      yield* Fiber.interrupt(interactiveFiber)
    }),
  )

  it.effect("keeps a human approval pending when the auto-approval drain reply is refused", () =>
    Effect.gen(function* () {
      const { ctx } = yield* setup([])
      const permission = yield* Permission.Service
      const bus = yield* Bus.Service
      yield* ctx.permission.hook("evaluate", (event) =>
        Effect.sync(() => {
          if (event.action !== "read" || event.resources[0] !== "src/human.ts") return
          event.approval = {
            cause: "organization-policy",
            human: true,
            oneTime: true,
            revision: 1,
            scope: "test",
          }
        }),
      )
      const humanID = Permission.ID.create("per_human_drain")
      const normalID = Permission.ID.create("per_normal_drain")
      const askedHuman = yield* Deferred.make<void>()
      const askedNormal = yield* Deferred.make<void>()
      const repliedNormal = yield* Deferred.make<void>()
      const unsubscribers = yield* Effect.all([
        bus.listen((event) => {
          if (event.type !== Permission.Event.Asked.type) return Effect.void
          const request = event.data as Permission.Request
          if (request.id === humanID) return Deferred.succeed(askedHuman, undefined).pipe(Effect.asVoid)
          if (request.id === normalID) return Deferred.succeed(askedNormal, undefined).pipe(Effect.asVoid)
          return Effect.void
        }),
        bus.listen((event) => {
          if (event.type !== Permission.Event.Replied.type) return Effect.void
          const data = event.data as { requestID: string }
          if (data.requestID !== normalID) return Effect.void
          return Deferred.succeed(repliedNormal, undefined).pipe(Effect.asVoid)
        }),
      ])
      yield* Effect.addFinalizer(() => Effect.all(unsubscribers.map((stop) => stop)).pipe(Effect.asVoid))
      const human = yield* permission
        .assert(assertion({ id: humanID, resources: ["src/human.ts"], save: ["src/*"] }))
        .pipe(Effect.forkScoped)
      const normal = yield* permission
        .assert(assertion({ id: normalID, resources: ["src/normal.ts"], save: ["src/*"] }))
        .pipe(Effect.forkScoped)
      yield* Deferred.await(askedHuman)
      yield* Deferred.await(askedNormal)
      entries.splice(0, entries.length, document(true, "/global/kilo2.json"))
      yield* bus.publish(Event.Updated, {})
      // The drain must survive the refused human reply and still approve the ordinary request after it.
      yield* Deferred.await(repliedNormal)
      yield* Fiber.await(normal)
      expect((yield* permission.list()).map((request) => request.id)).toEqual([humanID])
      yield* Fiber.interrupt(human)
    }),
  )

  it.effect("does not drain pending requests when the organization disables automatic approval", () =>
    Effect.gen(function* () {
      const { ctx } = yield* setup([])
      yield* installManagedPolicy(readAllowPolicy({}, { disable_auto_approve: true }))
      const permission = yield* Permission.Service
      const bus = yield* Bus.Service
      const firstID = Permission.ID.create("per_drain_first")
      const secondID = Permission.ID.create("per_drain_second")
      const firstAsked = yield* Deferred.make<void>()
      const secondAsked = yield* Deferred.make<void>()
      const checked = yield* Deferred.make<void>()
      let evaluations = 0
      const unsubscribe = yield* bus.listen((event) => {
        if (event.type !== Permission.Event.Asked.type) return Effect.void
        const request = event.data as Permission.Request
        if (request.id === firstID) return Deferred.succeed(firstAsked, undefined).pipe(Effect.asVoid)
        if (request.id === secondID) return Deferred.succeed(secondAsked, undefined).pipe(Effect.asVoid)
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsubscribe)

      const first = yield* permission.assert(assertion({ id: firstID })).pipe(Effect.forkScoped)
      const second = yield* permission.assert(assertion({ id: secondID })).pipe(Effect.forkScoped)
      yield* Deferred.await(firstAsked)
      yield* Deferred.await(secondAsked)
      yield* ctx.permission.hook("evaluate", (event) =>
        Effect.sync(() => {
          if (event.action !== "read") return
          evaluations++
        }).pipe(
          Effect.andThen(() =>
            evaluations === 2 ? Deferred.succeed(checked, undefined).pipe(Effect.asVoid) : Effect.void,
          ),
        ),
      )

      entries.splice(0, entries.length, document(true, "/global/kilo2.json"))
      yield* bus.publish(Event.Updated, {})
      yield* Deferred.await(checked)

      const remaining = yield* permission.list()
      expect(remaining.map((item) => item.id).sort()).toEqual([firstID, secondID].sort())
      yield* Fiber.interrupt(first)
      yield* Fiber.interrupt(second)
    }),
  )
})
