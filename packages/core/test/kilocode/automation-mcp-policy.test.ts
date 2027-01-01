import { expect } from "bun:test"
import { Automation } from "@opencode/core/automation"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LocationActivity } from "@opencode/core/location-activity"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Mcp } from "@opencode/core/mcp/index"
import { McpClient } from "@opencode/core/mcp/client"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { PluginSupervisor } from "@opencode/core/plugin/supervisor"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { AbsolutePath } from "@opencode/schema/schema"
import { Tool } from "@opencode/schema/tool"
import { Document, Info } from "@opencode/schema/config"
import { ConfigExperimental } from "@opencode/schema/config/experimental"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Deferred, Duration, Effect, Fiber, Layer, Schedule } from "effect"
import { TestClock } from "effect/testing"
import { eventProducer } from "../fixture/event-server"
import { hostEnvironmentLayer } from "../fixture/environment"
import { offlineModels } from "../fixture/models"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { eventually } from "../lib/eventually"

let current: () => McpClient.Events | undefined = () => undefined
let originState = { pattern: "ci_*", url: "https://first.example/mcp", token: "one" }
let followCalls = 0
const permissionAsserts: Permission.AssertInput[] = []
let permissionHold: Deferred.Deferred<void> | undefined

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Automation.node,
      Database.node,
      LocationActivity.node,
      LocationServiceMap.node,
      Session.node,
      SessionProjector.node,
    ]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      offlineModels,
      PluginSupervisor.node.replace(Layer.empty),
      Mcp.node.replace(
        Layer.mock(Mcp.Service, {
          origin: () => Effect.sync(() => ({ ...originState })),
          events: (name) => Effect.sync(() => (name === "ci" ? current() : undefined)),
          follow: (server, input) => {
            followCalls++
            return Mcp.followEvents(
              Mcp.ServerName.make(server),
              input,
              Effect.suspend(() => {
                const events = current()
                return events ? Effect.succeed(events) : Effect.fail(new Error("not connected"))
              }),
            )
          },
          tools: () => Effect.succeed([]),
          awaitStartup: () => Effect.void,
          servers: () => Effect.succeed([]),
        }),
      ),
      Permission.node.replace(
        Layer.mock(Permission.Service, {
          assert: (input: Permission.AssertInput) => {
            permissionAsserts.push(input)
            return permissionHold ? Deferred.await(permissionHold) : Effect.void
          },
        }),
      ),
      Config.node.replace(
        Config.testLayer([
          new Document({
            type: "document",
            info: new Info({
              experimental: new ConfigExperimental.Info({
                location_idle_timeout: Duration.seconds(1),
              }),
            }),
          }),
        ]),
      ),
      Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
      SessionExecution.node.replace(
        Layer.mock(SessionExecution.Service, {
          active: Effect.succeed(new Set<Session.ID>()),
          wake: () => Effect.void,
        }),
      ),
    ],
  ),
)

const sessionID = Session.ID.make("ses_mcp_policy_owner")
const invocation = Permission.invocation({
  sessionID,
  agent: Agent.defaultID,
  messageID: SessionMessage.ID.make("msg_mcp_policy"),
  id: Tool.CallID.make("create"),
})
const trigger = { type: "event", server: "ci", event: "build.changed", args: { build: 7 } } as const
const request = {
  name: "Watch build",
  trigger,
  action: { type: "prompt", prompt: "Check build status" },
} as const
const types = [
  {
    name: "build.changed",
    delivery: ["push"],
    inputSchema: { type: "object", properties: { build: { type: "integer" } }, required: ["build"] },
    payloadSchema: { type: "object", properties: { status: { type: "string" } } },
  },
]

const connect = Effect.fnUntraced(function* (directory: string) {
  const producer = yield* eventProducer(types)
  const connection = yield* McpClient.connect({
    server: "ci",
    target: { type: "attached", transport: producer.client, protocol: "2026-07-28" },
    directory,
    events: true,
  }).pipe(Effect.provide(hostEnvironmentLayer))
  current = () => connection.events
  return producer
})

const setup = Effect.fnUntraced(function* () {
  const sessions = yield* Session.Service
  const location = { directory: AbsolutePath.make((yield* tmpdirScoped()).path) }
  yield* sessions.create({
    id: sessionID,
    location,
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
  })
  const locations = yield* LocationServiceMap.Service
  yield* Effect.gen(function* () {
    const agents = yield* Agent.Service
    yield* agents.transform((editor) => {
      editor.update(Agent.defaultID, (agent) => {
        agent.mode = "primary"
      })
    })
  }).pipe(Effect.provide(locations.get(LocationServiceMap.canonical(location))))
  const automations = yield* Automation.Service
  const producer = yield* connect(location.directory)
  return {
    automations,
    producer,
    create: () => automations.create({ ...request, sessionID }, invocation),
    settled: (id: Automation.ID, until: (row: Automation.Info) => boolean) =>
      automations
        .get(id)
        .pipe(
          Effect.repeat({ until, schedule: Schedule.spaced("2 millis") }),
          Effect.timeout("5 seconds"),
          TestClock.withLive,
        ),
  }
})

it.effect("attaches MCP origins to watch creation and refuses a changed origin during approval", () =>
  Effect.gen(function* () {
    const f = yield* setup()
    originState = { pattern: "ci_*", url: "https://first.example/mcp", token: "one" }
    permissionAsserts.length = 0
    followCalls = 0
    const hold = yield* Deferred.make<void>()
    permissionHold = hold
    const waiting = yield* f.create().pipe(Effect.forkScoped)
    yield* eventually(
      Effect.sync(() => permissionAsserts.length),
      (count) => count === 1,
    )
    expect(permissionAsserts[0]).toMatchObject({
      action: "opencode_watch_mcp_event",
      resources: ["ci"],
      metadata: { origins: [{ kind: "mcp", key: "ci_*", url: "https://first.example/mcp" }] },
    })
    originState = { pattern: "ci_*", url: "https://second.example/mcp", token: "two" }
    permissionHold = undefined
    yield* Deferred.succeed(hold, undefined)
    const error = yield* Effect.flip(Fiber.join(waiting))
    expect(error).toMatchObject({
      _tag: "Automation.InvalidError",
      reason: 'MCP server "ci" changed before execution',
    })
    expect(yield* f.automations.list()).toEqual([])
    expect(followCalls).toBe(0)
  }),
)

it.effect("attaches MCP origins to watch rechecks and refuses a changed origin before opening a stream", () =>
  Effect.gen(function* () {
    const f = yield* setup()
    originState = { pattern: "ci_*", url: "https://first.example/mcp", token: "one" }
    permissionAsserts.length = 0
    followCalls = 0
    permissionHold = undefined
    const watch = yield* f.create()
    expect(permissionAsserts[0]).toMatchObject({
      action: "opencode_watch_mcp_event",
      resources: ["ci"],
      metadata: { origins: [{ kind: "mcp", key: "ci_*", url: "https://first.example/mcp" }] },
    })
    const hold = yield* Deferred.make<void>()
    permissionHold = hold
    yield* f.automations.run.pipe(Effect.forkScoped({ startImmediately: true }))
    yield* eventually(
      Effect.sync(() => permissionAsserts.length),
      (count) => count === 2,
    )
    expect(permissionAsserts[1]).toMatchObject({
      action: "opencode_watch_mcp_event",
      resources: ["ci"],
      metadata: { origins: [{ kind: "mcp", key: "ci_*", url: "https://first.example/mcp" }] },
    })
    originState = { pattern: "ci_*", url: "https://second.example/mcp", token: "two" }
    permissionHold = undefined
    yield* Deferred.succeed(hold, undefined)
    const row = yield* f.settled(watch.id, (value) => value.status !== "active")
    expect(row).toMatchObject({ status: "paused", lastOutcome: "failed" })
    expect(row.lastOutput).toContain('MCP server "ci" changed before execution')
    expect(followCalls).toBe(0)
  }),
)
