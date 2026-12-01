import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { describe, expect, test } from "bun:test"
import { Context, Effect, Layer, Option, Schema } from "effect"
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
import { registerAdapter } from "../../src/control-plane/adapters"
import type { WorkspaceAdapter } from "../../src/control-plane/types"
import { Workspace } from "../../src/control-plane/workspace"
import { Project } from "../../src/project/project"
import { Session } from "../../src/session/session"
import { isManagedLocalAccountRoute } from "../../src/kilocode/account/local-routing"
import { ServerAuth } from "../../src/server/auth"
import { Authorization, authorizationLayer } from "../../src/server/routes/instance/httpapi/middleware/authorization"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRouteContext,
  workspaceRoutingLayer,
} from "../../src/server/routes/instance/httpapi/middleware/workspace-routing"
import { resetDatabase } from "../fixture/db"
import { tmpdirScoped } from "../fixture/fixture"
import { workspaceLayerWithRuntimeFlags } from "../fixture/workspace"
import { testEffect } from "../lib/effect"

const testStateLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Effect.promise(() => resetDatabase())
    yield* Effect.addFinalizer(() => Effect.promise(() => resetDatabase()))
  }),
)

const it = testEffect(
  Layer.mergeAll(
    testStateLayer,
    NodeHttpServer.layerTest,
    NodeServices.layer,
    workspaceLayerWithRuntimeFlags({ experimentalWorkspaces: true }),
    Socket.layerWebSocketConstructorGlobal,
    ServerAuth.Config.configLayer({ password: Option.some("secret"), username: "kilo" }),
  ),
)

const routingLayer = workspaceRoutingLayer.pipe(
  Layer.provide([Socket.layerWebSocketConstructorGlobal, FetchHttpClient.layer]),
)

type ProxiedRequest = {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

const requestURL = (request: { readonly url: string }) => new URL(request.url, "http://localhost")

const listenAdditionalServer = <E, R>(
  handler: (request: HttpServerRequest.HttpServerRequest) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layer(Http.createServer, { host: "127.0.0.1", port: 0 }))
    const server = Context.get(context, HttpServer.HttpServer)
    yield* server.serve(HttpServerRequest.HttpServerRequest.use(handler))
    return HttpServer.formatAddress(server.address)
  })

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

const eventStreamResponse = () =>
  HttpServerResponse.text('data: {"payload":{"type":"server.connected","properties":{}}}\n\n', {
    contentType: "text/event-stream",
  })

const syncResponse = (request: HttpServerRequest.HttpServerRequest) => {
  const url = requestURL(request)
  if (url.pathname === "/base/global/event") return Effect.succeed(eventStreamResponse())
  if (url.pathname === "/base/sync/history") return HttpServerResponse.json([])
  return undefined
}

const createRemoteWorkspace = (input: { dir: string; projectID: Project.Info["id"]; type: string; url: string }) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      registerAdapter(
        input.projectID,
        input.type,
        remoteAdapter(path.join(input.dir, `.${input.type}`), input.url),
      )
      const workspace = yield* Workspace.Service
      return yield* workspace.create({
        type: input.type,
        branch: null,
        extra: null,
        projectID: input.projectID,
      })
    }),
    (info) => Workspace.use.remove(info.id).pipe(Effect.ignore),
  )

const startRemoteWorkspaceHttpServer = <E, R>(
  handler: (request: ProxiedRequest) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  listenAdditionalServer((request) =>
    Effect.gen(function* () {
      const sync = syncResponse(request)
      if (sync) return yield* sync
      return yield* handler({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: yield* request.text,
      })
    }),
  )

const Local = Schema.Struct({ local: Schema.Literal(true), path: Schema.String })
const AccountProbeApi = HttpApi.make("managed-account-routing-probe").add(
  HttpApiGroup.make("account")
    .add(
      HttpApiEndpoint.post("authorize", "/provider/:providerID/oauth/authorize", {
        params: { providerID: Schema.String },
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.post("callback", "/provider/:providerID/oauth/callback", {
        params: { providerID: Schema.String },
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.delete("cancel", "/provider/:providerID/oauth", {
        params: { providerID: Schema.String },
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.delete("logout", "/auth/:providerID", {
        params: { providerID: Schema.String },
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.put("authSet", "/auth/:providerID", {
        params: { providerID: Schema.String },
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("authStatus", "/kilo/auth-status", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("profile", "/kilo/profile", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("modes", "/kilo/modes", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("notifications", "/kilo/notifications", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.post("organization", "/kilo/organization", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("cloudSessions", "/kilo/cloud-sessions", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("cloudSession", "/kilo/cloud/session/:id", {
        params: { id: Schema.String },
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.post("cloudSessionImport", "/kilo/cloud/session/import", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("generic", "/probe", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
    )
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization),
)

const localResponse = Effect.gen(function* () {
  const route = yield* WorkspaceRouteContext
  return { local: true as const, path: route.directory }
})

const probeHandlers = HttpApiBuilder.group(AccountProbeApi, "account", (handlers) =>
  handlers
    .handle("authorize", () => localResponse)
    .handle("callback", () => localResponse)
    .handle("cancel", () => localResponse)
    .handle("logout", () => localResponse)
    .handle("authSet", () => localResponse)
    .handle("authStatus", () => localResponse)
    .handle("profile", () => localResponse)
    .handle("modes", () => localResponse)
    .handle("notifications", () => localResponse)
    .handle("organization", () => localResponse)
    .handle("cloudSessions", () => localResponse)
    .handle("cloudSession", () => localResponse)
    .handle("cloudSessionImport", () => localResponse)
    .handle("generic", () => localResponse),
)

const serveProbe = HttpApiBuilder.layer(AccountProbeApi).pipe(
  Layer.provide(probeHandlers),
  Layer.provide(routingLayer),
  Layer.provide(authorizationLayer),
  Layer.provide(Layer.mock(Session.Service)({})),
  HttpRouter.serve,
  Layer.build,
)

const ACCOUNT_REQUESTS = [
  ["POST", "/provider/kilo/oauth/authorize"],
  ["POST", "/provider/kilo/oauth/callback"],
  ["DELETE", "/provider/kilo/oauth"],
  ["DELETE", "/auth/kilo"],
  ["PUT", "/auth/kilo"],
  ["GET", "/kilo/auth-status"],
  ["GET", "/kilo/profile"],
  ["GET", "/kilo/modes"],
  ["GET", "/kilo/notifications"],
  ["POST", "/kilo/organization"],
  ["GET", "/kilo/cloud-sessions"],
  ["GET", "/kilo/cloud/session/ses_probe"],
  ["POST", "/kilo/cloud/session/import"],
] as const

const AUTH_HEADER = { authorization: `Basic ${Buffer.from("kilo:secret").toString("base64")}` }

function issue(method: string, target: string) {
  const request =
    method === "GET"
      ? HttpClientRequest.get(target)
      : method === "DELETE"
        ? HttpClientRequest.delete(target)
        : method === "PUT"
          ? HttpClientRequest.put(target)
          : HttpClientRequest.post(target)
  return request.pipe(HttpClientRequest.setHeaders(AUTH_HEADER), HttpClient.execute)
}

function withManagedMode<T>(value: string | undefined, run: () => T): T {
  const previous = process.env.KILO_CLI_TOKEN_ISSUER
  if (value === undefined) delete process.env.KILO_CLI_TOKEN_ISSUER
  else process.env.KILO_CLI_TOKEN_ISSUER = value
  try {
    return run()
  } finally {
    if (previous === undefined) delete process.env.KILO_CLI_TOKEN_ISSUER
    else process.env.KILO_CLI_TOKEN_ISSUER = previous
  }
}

const managedMode = (value: string | undefined) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.env.KILO_CLI_TOKEN_ISSUER
      if (value === undefined) delete process.env.KILO_CLI_TOKEN_ISSUER
      else process.env.KILO_CLI_TOKEN_ISSUER = value
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env.KILO_CLI_TOKEN_ISSUER
        else process.env.KILO_CLI_TOKEN_ISSUER = previous
      }),
  )

describe("managed account route matcher", () => {
  test("recognizes the account lifecycle routes only in opt-in mode", () => {
    withManagedMode("uts", () => {
      for (const [method, target] of ACCOUNT_REQUESTS) {
        expect(isManagedLocalAccountRoute(method, target)).toBe(true)
      }
      expect(isManagedLocalAccountRoute("POST", "/provider/kilo/oauth")).toBe(false)
      expect(isManagedLocalAccountRoute("GET", "/provider/kilo/oauth/authorize")).toBe(false)
      expect(isManagedLocalAccountRoute("GET", "/provider/kilo/auth")).toBe(false)
      expect(isManagedLocalAccountRoute("POST", "/provider/other/oauth/authorize")).toBe(false)
      expect(isManagedLocalAccountRoute("DELETE", "/auth/other")).toBe(false)
      expect(isManagedLocalAccountRoute("PUT", "/auth/other")).toBe(false)
      expect(isManagedLocalAccountRoute("GET", "/kilo/notifications/extra")).toBe(false)
      expect(isManagedLocalAccountRoute("GET", "/kilo/modes/extra")).toBe(false)
      expect(isManagedLocalAccountRoute("POST", "/kilo/modes")).toBe(false)
      expect(isManagedLocalAccountRoute("POST", "/kilo/cloud-sessions")).toBe(false)
      expect(isManagedLocalAccountRoute("GET", "/kilo/cloud/session")).toBe(false)
      expect(isManagedLocalAccountRoute("POST", "/kilo/fim")).toBe(false)
      expect(isManagedLocalAccountRoute("GET", "/kilo/models/images")).toBe(false)
      expect(isManagedLocalAccountRoute("GET", "/probe")).toBe(false)
    })

    withManagedMode(undefined, () => {
      for (const [method, target] of ACCOUNT_REQUESTS) {
        expect(isManagedLocalAccountRoute(method, target)).toBe(false)
      }
    })

    withManagedMode("github", () => {
      for (const [method, target] of ACCOUNT_REQUESTS) {
        expect(isManagedLocalAccountRoute(method, target)).toBe(false)
      }
    })
  })
})

describe("managed account workspace routing", () => {
  it.live("keeps account requests local when an explicit remote workspace is selected", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const project = yield* Project.use.fromDirectory(dir)
      let forwarded = 0
      const remoteUrl = yield* startRemoteWorkspaceHttpServer(() => {
        forwarded += 1
        return HttpServerResponse.json({ forwarded: true }, { status: 202 })
      })
      const workspace = yield* createRemoteWorkspace({
        dir,
        projectID: project.project.id,
        type: "managed-account-remote",
        url: `${remoteUrl}/base`,
      })

      yield* managedMode("uts")
      yield* serveProbe
      for (const [method, target] of ACCOUNT_REQUESTS) {
        const response = yield* issue(method, `${target}?workspace=${workspace.id}`)
        expect(response.status).toBe(200)
        expect(yield* response.json).toEqual({ local: true, path: process.cwd() })
      }
      // The account routes keep their existing Basic auth guard while the
      // managed local routing decision is applied.
      const denied = yield* HttpClientRequest.get(`/kilo/auth-status?workspace=${workspace.id}`).pipe(
        HttpClient.execute,
      )
      expect(denied.status).toBe(401)
      // A non-account route still forwards through the selected remote
      // workspace, proving the guard is scoped to the account lifecycle.
      const response = yield* issue("GET", `/probe?workspace=${workspace.id}`)
      expect(response.status).toBe(202)
      expect(yield* response.json).toEqual({ forwarded: true })
      expect(forwarded).toBe(1)
    }),
  )

  it.live("keeps account requests local ahead of an opaque hosted attachment selector", () =>
    Effect.gen(function* () {
      yield* managedMode("uts")
      yield* serveProbe
      const attachment = `wrk_att_${"A".repeat(26)}`
      // Without the managed guard this selector resolves as an unknown hosted
      // attachment and answers 404 instead of reaching the local handler.
      for (const [method, target] of ACCOUNT_REQUESTS) {
        const response = yield* issue(method, `${target}?workspace=${attachment}`)
        expect(response.status).toBe(200)
        expect(yield* response.json).toEqual({ local: true, path: process.cwd() })
      }
    }),
  )

  it.live("forwards account requests when managed mode is not opted in", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const project = yield* Project.use.fromDirectory(dir)
      const seen: string[] = []
      const remoteUrl = yield* startRemoteWorkspaceHttpServer((request) => {
        seen.push(`${request.method} ${requestURL(request).pathname}`)
        return HttpServerResponse.json({ forwarded: true }, { status: 202 })
      })
      const workspace = yield* createRemoteWorkspace({
        dir,
        projectID: project.project.id,
        type: "legacy-account-remote",
        url: `${remoteUrl}/base`,
      })

      yield* managedMode(undefined)
      yield* serveProbe
      for (const [method, target] of ACCOUNT_REQUESTS) {
        const response = yield* issue(method, `${target}?workspace=${workspace.id}`)
        expect(response.status).toBe(202)
        expect(yield* response.json).toEqual({ forwarded: true })
      }
      expect(seen).toEqual(ACCOUNT_REQUESTS.map(([method, target]) => `${method} /base${target}`))
    }),
  )
})
