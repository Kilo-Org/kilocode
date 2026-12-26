import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { describe, expect } from "bun:test"
import { Context, Effect, Layer, Schema, Stream } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi"
import Http from "node:http"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { createSseClient } from "../../../../sdk/js/src/v2/gen/core/serverSentEvents.gen"
import { KiloCloseStream } from "../../../src/kilocode/session/close-stream"
import { registerAdapter } from "../../../src/control-plane/adapters"
import type { WorkspaceAdapter } from "../../../src/control-plane/types"
import { Workspace } from "../../../src/control-plane/workspace"
import { Project } from "../../../src/project/project"
import { Session } from "../../../src/session/session"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  workspaceRoutingLayer,
} from "../../../src/server/routes/instance/httpapi/middleware/workspace-routing"
import { resetDatabase } from "../../fixture/db"
import { workspaceLayerWithRuntimeFlags } from "../../fixture/workspace"
import { tmpdirScoped } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const SESSION = "ses_00000000000000000000000001"

const state = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Effect.promise(() => resetDatabase())
    yield* Effect.addFinalizer(() => Effect.promise(() => resetDatabase()))
  }),
)

const it = testEffect(
  Layer.mergeAll(
    state,
    NodeHttpServer.layerTest,
    NodeServices.layer,
    workspaceLayerWithRuntimeFlags({ experimentalWorkspaces: true }),
    Socket.layerWebSocketConstructorGlobal,
  ),
)

const frame = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
const other = frame({ id: "evt_1", type: "session.updated", properties: { sessionID: SESSION } })
const loose = frame({
  id: "evt_2",
  type: "session.turn.close",
  properties: { sessionID: SESSION, reason: "completed", isAuto: "yes", turnId: 42 },
})
const valid = frame({
  id: "evt_3",
  type: "session.turn.close",
  properties: { sessionID: SESSION, reason: "interrupted", turnId: "msg_start", isAuto: false },
})
const anonymous = frame({ type: "session.turn.close", properties: { sessionID: SESSION, reason: "completed" } })
const tail = `event: message\r\ndata: {"id":"evt_4","type":"server.heartbeat","properties":{}}\r\n\r\n`
const upstream = [other, loose, valid, anonymous, tail]
const expected =
  other +
  frame({ id: "evt_2", type: "session.turn.close", properties: { sessionID: SESSION, reason: "completed" } }) +
  valid +
  tail

const remoteAdapter = (directory: string, url: string): WorkspaceAdapter => ({
  name: "Remote Test",
  description: "Create a remote test workspace",
  configure: (info) => ({ ...info, name: "remote-test", directory }),
  create: async () => {
    await mkdir(directory, { recursive: true })
  },
  async remove() {},
  target: () => ({ type: "remote" as const, url }),
})

// The remote serves the workspace sync bootstrap, then the same SSE frames on /event and /probe, one write per frame.
const remote = Effect.gen(function* () {
  const context = yield* Layer.build(NodeHttpServer.layer(Http.createServer, { host: "127.0.0.1", port: 0 }))
  const server = Context.get(context, HttpServer.HttpServer)
  yield* server.serve(
    HttpServerRequest.HttpServerRequest.use((request) => {
      const url = new URL(request.url, "http://localhost")
      if (url.pathname === "/base/global/event") {
        return Effect.succeed(
          HttpServerResponse.text(frame({ payload: { type: "server.connected", properties: {} } }), {
            contentType: "text/event-stream",
          }),
        )
      }
      if (url.pathname === "/base/sync/history") return HttpServerResponse.json([])
      const body = Stream.fromIterable(upstream.map((item) => new TextEncoder().encode(item)))
      return Effect.succeed(
        HttpServerResponse.stream(body, { contentType: "text/event-stream", headers: { "x-remote": "yes" } }),
      )
    }),
  )
  return HttpServer.formatAddress(server.address)
})

const Api = HttpApi.make("workspace-close-stream").add(
  HttpApiGroup.make("probe")
    .add(
      HttpApiEndpoint.get("event", "/event", { query: WorkspaceRoutingQuery, success: Schema.String }),
      HttpApiEndpoint.get("probe", "/probe", { query: WorkspaceRoutingQuery, success: Schema.String }),
    )
    .middleware(WorkspaceRoutingMiddleware),
)

const serve = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(
    HttpApiBuilder.group(Api, "probe", (handlers) =>
      handlers.handle("event", () => Effect.succeed("local")).handle("probe", () => Effect.succeed("local")),
    ),
  ),
  Layer.provide(
    workspaceRoutingLayer.pipe(Layer.provide([Socket.layerWebSocketConstructorGlobal, FetchHttpClient.layer])),
  ),
  Layer.provide(Layer.mock(Session.Service)({})),
  HttpRouter.serve,
  Layer.build,
)

describe("direct workspace event stream", () => {
  it.live("normalizes closes on a proxied /event stream and leaves other routes unchanged", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const project = yield* Project.use.fromDirectory(dir)
      const url = yield* remote
      const type = "remote-close-stream"
      registerAdapter(project.project.id, type, remoteAdapter(path.join(dir, `.${type}`), `${url}/base`))
      const workspace = yield* Effect.acquireRelease(
        Workspace.Service.use((svc) => svc.create({ type, branch: null, extra: null, projectID: project.project.id })),
        (info) => Workspace.use.remove(info.id).pipe(Effect.ignore),
      )
      yield* serve

      const events = yield* HttpClientRequest.get(`/event?workspace=${workspace.id}`).pipe(
        HttpClient.execute,
        Effect.timeout("5 seconds"),
      )
      expect(events.status).toBe(200)
      expect(events.headers["x-remote"]).toBe("yes")
      expect(events.headers["content-type"]).toContain("text/event-stream")
      expect(yield* events.text).toBe(expected)

      const probe = yield* HttpClientRequest.get(`/probe?workspace=${workspace.id}`).pipe(
        HttpClient.execute,
        Effect.timeout("5 seconds"),
      )
      expect(yield* probe.text).toBe(upstream.join(""))
    }),
  )
})

it.live("disconnects the HTTP event stream so the SDK retries from the preceding id", () =>
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer
    const ids: (string | undefined)[] = []
    const prefix = "id: 1\n" + other + "id: 2\n" + valid
    const big = "id: 3\ndata: " + "x".repeat(1024 * 1024) + "\n\n"
    yield* server.serve(
      HttpServerRequest.HttpServerRequest.use((request) => {
        ids.push(request.headers["last-event-id"])
        if (ids.length > 1) return Effect.succeed(HttpServerResponse.text(""))
        const stream = Stream.make(new TextEncoder().encode(prefix + big + tail))
        const response = HttpServerResponse.stream(stream, { contentType: "text/event-stream" })
        return Effect.succeed(KiloCloseStream.response(response, "legacy", request.source))
      }),
    )
    const sdk = createSseClient({
      url: HttpServer.formatAddress(server.address) + "/event",
      sseMaxRetryAttempts: 2,
      sseDefaultRetryDelay: 0,
    })
    const seen = yield* Effect.promise(async () => Array.fromAsync(sdk.stream))
    expect(ids).toEqual([undefined, "2"])
    expect(seen).toEqual([JSON.parse(other.slice(6)), JSON.parse(valid.slice(6))])
  }),
)
