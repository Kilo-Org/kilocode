import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { describe, expect, test } from "bun:test"
import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import {
  Etag,
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpPlatform,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/unstable/httpapi"
import Http from "node:http"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { registerAdapter } from "../../src/control-plane/adapters"
import type { WorkspaceAdapter } from "../../src/control-plane/types"
import { Workspace } from "../../src/control-plane/workspace"
import { Project } from "../../src/project/project"
import { Session } from "../../src/session/session"
import { fimTargetStaysLocal, isLocalAccountRoute, isManagedFimRoute } from "../../src/kilocode/account/local-routing"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import * as Attachments from "../../src/kilocode/server/hosted-attachments"
import { ServerAuth } from "../../src/server/auth"
import { Authorization, authorizationLayer } from "../../src/server/routes/instance/httpapi/middleware/authorization"
import {
  FIM_INSPECT_LIMIT,
  inspectFimRequest,
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRouteContext,
  workspaceRoutingLayer,
} from "../../src/server/routes/instance/httpapi/middleware/workspace-routing"
import { resetDatabase } from "../fixture/db"
import { tmpdirScoped } from "../fixture/fixture"
import { workspaceLayerWithRuntimeFlags } from "../fixture/workspace"
import { testEffect } from "../lib/effect"
import { hosted, provider } from "./server/hosted-fixture"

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
const FimProbeBody = Schema.Struct({
  prefix: Schema.String,
  suffix: Schema.String,
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
})
const AccountProbeApi = HttpApi.make("managed-account-routing-probe").add(
  HttpApiGroup.make("account")
    .add(
      HttpApiEndpoint.post("fim", "/kilo/fim", {
        query: WorkspaceRoutingQuery,
        payload: FimProbeBody,
        success: Local,
      }),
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
        error: HttpApiError.NotFound,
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
      HttpApiEndpoint.get("imageModels", "/kilo/models/images", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("transcriptionModels", "/kilo/models/transcriptions", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.post("audioTranscriptions", "/kilo/audio/transcriptions", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("indexingModels", "/indexing/models", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.get("providerUsage", "/kilocode/provider-usage", {
        query: WorkspaceRoutingQuery,
        success: Local,
      }),
      HttpApiEndpoint.post("providerUsageRefresh", "/kilocode/provider-usage/refresh", {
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
    .handle("fim", () => localResponse)
    .handle("authorize", () => localResponse)
    .handle("callback", () => localResponse)
    .handle("cancel", () => (usesManagedKiloAccount() ? localResponse : Effect.fail(new HttpApiError.NotFound({}))))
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
    .handle("imageModels", () => localResponse)
    .handle("transcriptionModels", () => localResponse)
    .handle("audioTranscriptions", () => localResponse)
    .handle("indexingModels", () => localResponse)
    .handle("providerUsage", () => localResponse)
    .handle("providerUsageRefresh", () => localResponse)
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

// The socket-based probe aborts a large upload when the router answers before
// draining it, so the 413 proof uses the in-memory web handler instead. The
// hosted attachment path never reaches Workspace in this test.
const webProbeRoutes = HttpApiBuilder.layer(AccountProbeApi).pipe(
  Layer.provide(probeHandlers),
  Layer.provide(routingLayer),
  Layer.provide(authorizationLayer),
  Layer.provide(Layer.mock(Session.Service)({})),
  Layer.provide(Layer.mock(Workspace.Service)({})),
  Layer.provide(ServerAuth.Config.configLayer({ password: Option.some("secret"), username: "kilo" })),
  Layer.provide(Etag.layer),
  Layer.provide(HttpPlatform.layer),
  Layer.provide(NodeServices.layer),
)

const ACCOUNT_REQUESTS = [
  ["POST", "/provider/kilo/oauth/authorize"],
  ["POST", "/provider/kilo/oauth/callback"],
  ["POST", "/provider/kilo/oauth/confirm"],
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
  ["GET", "/kilo/models/images"],
  ["GET", "/kilo/models/transcriptions"],
  ["POST", "/kilo/audio/transcriptions"],
  ["GET", "/indexing/models"],
  ["GET", "/kilocode/provider-usage"],
  ["POST", "/kilocode/provider-usage/refresh"],
] as const

// The cancel endpoint exists in legacy mode too; it must answer its local 404
// instead of forwarding to a remote workspace.
const LEGACY_FORWARDED_REQUESTS = ACCOUNT_REQUESTS.filter(
  ([method, target]) => !(method === "DELETE" && target === "/provider/kilo/oauth"),
)

const AUTH_HEADER = { authorization: `Basic ${Buffer.from("kilo:secret").toString("base64")}` }

function issue(method: string, target: string, payload?: unknown) {
  const request =
    method === "GET"
      ? HttpClientRequest.get(target)
      : method === "DELETE"
        ? HttpClientRequest.delete(target)
        : method === "PUT"
          ? HttpClientRequest.put(target)
          : HttpClientRequest.post(target)
  const encoded = payload === undefined ? Effect.succeed(request) : HttpClientRequest.bodyJson(payload)(request)
  return encoded.pipe(
    Effect.flatMap((value) =>
      HttpClient.execute(HttpClientRequest.setHeaders(AUTH_HEADER)(value)),
    ),
  )
}

function issueRaw(target: string, body: string) {
  return HttpClientRequest.post(target).pipe(
    HttpClientRequest.bodyText(body, "application/json"),
    HttpClientRequest.setHeaders(AUTH_HEADER),
    HttpClient.execute,
  )
}

const FIM_DIRECT = { prefix: "before", suffix: "after", provider: "mistral", model: "codestral-2508" }

// JSON permits trailing whitespace, so padding reaches an exact byte budget.
function fimBodyAtBudget(limit: number, patch: Record<string, unknown> = {}) {
  const base = JSON.stringify({ ...FIM_DIRECT, ...patch })
  return base + " ".repeat(limit - base.length)
}

const MANAGED_ENV = {
  KILO_CLI_TOKEN_ISSUER: "uts",
  KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
} as const
const MANAGED_KEYS = Object.keys(MANAGED_ENV)

function setManagedEnv(managed: boolean) {
  for (const key of MANAGED_KEYS) {
    if (managed) process.env[key] = MANAGED_ENV[key as keyof typeof MANAGED_ENV]
    else delete process.env[key]
  }
}

function withManagedMode<T>(managed: boolean, run: () => T): T {
  const previous = MANAGED_KEYS.map((key) => [key, process.env[key]] as const)
  setManagedEnv(managed)
  try {
    return run()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

const managedMode = (managed: boolean) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = MANAGED_KEYS.map((key) => [key, process.env[key]] as const)
      setManagedEnv(managed)
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }),
  )

describe("managed account route matcher", () => {
  test("recognizes the account lifecycle routes only in opt-in mode", () => {
    withManagedMode(true, () => {
      for (const [method, target] of ACCOUNT_REQUESTS) {
        expect(isLocalAccountRoute(method, target)).toBe(true)
      }
      expect(isLocalAccountRoute("POST", "/provider/kilo/oauth")).toBe(false)
      expect(isLocalAccountRoute("GET", "/provider/kilo/oauth/authorize")).toBe(false)
      expect(isLocalAccountRoute("GET", "/provider/kilo/oauth/confirm")).toBe(false)
      expect(isLocalAccountRoute("POST", "/provider/other/oauth/confirm")).toBe(false)
      expect(isLocalAccountRoute("GET", "/provider/kilo/auth")).toBe(false)
      expect(isLocalAccountRoute("POST", "/provider/other/oauth/authorize")).toBe(false)
      expect(isLocalAccountRoute("DELETE", "/auth/other")).toBe(false)
      expect(isLocalAccountRoute("PUT", "/auth/other")).toBe(false)
      expect(isLocalAccountRoute("GET", "/kilo/notifications/extra")).toBe(false)
      expect(isLocalAccountRoute("GET", "/kilo/modes/extra")).toBe(false)
      expect(isLocalAccountRoute("POST", "/kilo/modes")).toBe(false)
      expect(isLocalAccountRoute("POST", "/kilo/cloud-sessions")).toBe(false)
      expect(isLocalAccountRoute("GET", "/kilo/cloud/session")).toBe(false)
      expect(isLocalAccountRoute("POST", "/kilo/fim")).toBe(false)
      expect(isLocalAccountRoute("POST", "/kilo/models/images")).toBe(false)
      expect(isLocalAccountRoute("GET", "/kilo/audio/transcriptions")).toBe(false)
      expect(isLocalAccountRoute("POST", "/indexing/models")).toBe(false)
      expect(isLocalAccountRoute("GET", "/kilocode/provider-usage/refresh")).toBe(false)
      expect(isLocalAccountRoute("GET", "/probe")).toBe(false)
      expect(isLocalAccountRoute("HEAD", "/kilo/profile")).toBe(true)
      // FIM routing follows the payload's actual target, not the path alone.
      expect(isManagedFimRoute("POST", "/kilo/fim")).toBe(true)
      expect(isManagedFimRoute("GET", "/kilo/fim")).toBe(false)
      expect(isManagedFimRoute("POST", "/kilo/fim/other")).toBe(false)
      expect(fimTargetStaysLocal()).toBe(true)
      expect(fimTargetStaysLocal("kilo", "mistralai/codestral-2508")).toBe(true)
      expect(fimTargetStaysLocal(undefined, "mistralai/codestral-2508")).toBe(true)
      expect(fimTargetStaysLocal("mistral", "codestral-2508")).toBe(false)
      // An explicit provider without its direct model resolves to Kilo.
      expect(fimTargetStaysLocal("mistral")).toBe(true)
      expect(fimTargetStaysLocal("retired", "whatever")).toBe(true)
      // Router-matched equivalence: decoded params decide the dynamic id, so
      // an escaped provider id cannot bypass the local managed handler.
      expect(
        isLocalAccountRoute("POST", "/provider/%6Bilo/oauth/callback", {
          path: "/provider/:providerID/oauth/callback",
          params: { providerID: "kilo" },
        }),
      ).toBe(true)
      expect(
        isLocalAccountRoute("DELETE", "/auth/%6Bilo", {
          path: "/auth/:providerID",
          params: { providerID: "kilo" },
        }),
      ).toBe(true)
      expect(
        isLocalAccountRoute("GET", "/kilo/cloud/session/ses_x", {
          path: "/kilo/cloud/session/:id",
          params: { id: "ses_x" },
        }),
      ).toBe(true)
      expect(
        isLocalAccountRoute("POST", "/provider/%6Fther/oauth/callback", {
          path: "/provider/:providerID/oauth/callback",
          params: { providerID: "other" },
        }),
      ).toBe(false)
    })

    withManagedMode(false, () => {
      for (const [method, target] of LEGACY_FORWARDED_REQUESTS) {
        expect(isLocalAccountRoute(method, target)).toBe(false)
      }
      expect(isLocalAccountRoute("DELETE", "/provider/kilo/oauth")).toBe(true)
      expect(isLocalAccountRoute("POST", "/provider/kilo/oauth/confirm")).toBe(true)
      expect(
        isLocalAccountRoute("DELETE", "/provider/%6Bilo/oauth", {
          path: "/provider/:providerID/oauth",
          params: { providerID: "kilo" },
        }),
      ).toBe(true)
      expect(
        isLocalAccountRoute("POST", "/provider/%6Bilo/oauth/authorize", {
          path: "/provider/:providerID/oauth/authorize",
          params: { providerID: "kilo" },
        }),
      ).toBe(false)
      expect(isManagedFimRoute("POST", "/kilo/fim")).toBe(false)
    })
  })
})

describe("managed FIM inspection budget", () => {
  test("stops reading the body as soon as the byte budget is crossed", async () => {
    let pulls = 0
    const stream = Stream.fromIterable([new Uint8Array(FIM_INSPECT_LIMIT + 1), new Uint8Array([1])]).pipe(
      Stream.mapEffect((chunk) =>
        Effect.sync(() => {
          pulls += 1
          return chunk
        }),
      ),
    )
    const inspection = await Effect.runPromise(
      inspectFimRequest({ stream } as unknown as HttpServerRequest.HttpServerRequest),
    )
    expect(inspection._tag).toBe("TooLarge")
    expect(pulls).toBe(1)
  })

  test("forwards a direct-provider body at the exact budget and refuses one byte more", async () => {
    const atCap = fimBodyAtBudget(FIM_INSPECT_LIMIT)
    expect(Buffer.byteLength(atCap)).toBe(FIM_INSPECT_LIMIT)
    const bytes = new TextEncoder().encode(atCap)
    const forwarded = await Effect.runPromise(
      inspectFimRequest({
        stream: Stream.fromIterable([bytes.subarray(0, 1024), bytes.subarray(1024)]),
      } as unknown as HttpServerRequest.HttpServerRequest),
    )
    expect(forwarded._tag).toBe("Forward")
    if (forwarded._tag !== "Forward") throw new Error("expected forwarding")
    expect(await Effect.runPromise(forwarded.request.text)).toBe(atCap)

    const overCap = await Effect.runPromise(
      inspectFimRequest({
        stream: Stream.fromIterable([new TextEncoder().encode(fimBodyAtBudget(FIM_INSPECT_LIMIT + 1))]),
      } as unknown as HttpServerRequest.HttpServerRequest),
    )
    expect(overCap._tag).toBe("TooLarge")
  })

  test("keeps default, fallback, and explicit Kilo targets local at the budget", async () => {
    for (const patch of [{ provider: undefined, model: undefined }, { model: undefined }, { provider: "kilo" }]) {
      const inspection = await Effect.runPromise(
        inspectFimRequest({
          stream: Stream.fromIterable([new TextEncoder().encode(fimBodyAtBudget(FIM_INSPECT_LIMIT, patch))]),
        } as unknown as HttpServerRequest.HttpServerRequest),
      )
      expect(inspection._tag).toBe("Local")
    }
  })
})

describe("managed account workspace routing", () => {
  it.live("keeps account requests local when an explicit remote workspace is selected", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const project = yield* Project.use.fromDirectory(dir)
      const seen: ProxiedRequest[] = []
      const remoteUrl = yield* startRemoteWorkspaceHttpServer((request) => {
        seen.push(request)
        return HttpServerResponse.json({ forwarded: true }, { status: 202 })
      })
      const workspace = yield* createRemoteWorkspace({
        dir,
        projectID: project.project.id,
        type: "managed-account-remote",
        url: `${remoteUrl}/base`,
      })

      yield* managedMode(true)
      yield* serveProbe
      for (const [method, target] of ACCOUNT_REQUESTS) {
        const response = yield* issue(method, `${target}?workspace=${workspace.id}`)
        expect(response.status).toBe(200)
        expect(yield* response.json).toEqual({ local: true, path: process.cwd() })
      }
      // Escaped dynamic provider id routes to the local managed handler via
      // the router-decoded params, not the raw pathname.
      const escaped = yield* issue("POST", `/provider/%6Bilo/oauth/callback?workspace=${workspace.id}`)
      expect(escaped.status).toBe(200)
      // FIM follows the payload target: Kilo/default stay local for the typed
      // refusal, while an explicit direct provider forwards unchanged.
      const fim = `/kilo/fim?workspace=${workspace.id}`
      const defaultFim = yield* issue("POST", fim, { prefix: "before", suffix: "after" })
      expect(defaultFim.status).toBe(200)
      const kiloFim = yield* issue("POST", fim, {
        prefix: "before",
        suffix: "after",
        provider: "kilo",
        model: "mistralai/codestral-2508",
      })
      expect(kiloFim.status).toBe(200)
      // An explicit provider without its direct model resolves to Kilo too.
      const fallbackFim = yield* issue("POST", fim, { prefix: "before", suffix: "after", provider: "mistral" })
      expect(fallbackFim.status).toBe(200)
      const malformed = yield* issueRaw(fim, "{not-json")
      // The local HttpApi JSON decoder fails the request; it must not reach
      // the remote workspace.
      expect(malformed.status).toBe(500)
      expect(seen).toHaveLength(0)
      const directBody = {
        prefix: "before",
        suffix: "after",
        provider: "mistral",
        model: "codestral-2508",
      }
      const direct = yield* issue("POST", fim, directBody)
      expect(direct.status).toBe(202)
      expect(seen).toHaveLength(1)
      expect(requestURL(seen[0]!).pathname).toBe("/base/kilo/fim")
      expect(seen[0]!.body).toBe(JSON.stringify(directBody))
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
      expect(seen.map((request) => requestURL(request).pathname)).toEqual(["/base/kilo/fim", "/base/probe"])
    }),
  )

  it.live("keeps account requests local ahead of an opaque hosted attachment selector", () =>
    Effect.gen(function* () {
      yield* managedMode(true)
      yield* serveProbe
      const attachment = `wrk_att_${"A".repeat(26)}`
      // Without the managed guard this selector resolves as an unknown hosted
      // attachment and answers 404 instead of reaching the local handler.
      for (const [method, target] of ACCOUNT_REQUESTS) {
        const response = yield* issue(method, `${target}?workspace=${attachment}`)
        expect(response.status).toBe(200)
        expect(yield* response.json).toEqual({ local: true, path: process.cwd() })
      }
      // The managed FIM target decision also runs ahead of the selector: a
      // Kilo/default/fallback/malformed body stays local instead of turning
      // into an unknown-attachment 404.
      const fim = `/kilo/fim?workspace=${attachment}`
      for (const payload of [
        { prefix: "before", suffix: "after" },
        { prefix: "before", suffix: "after", provider: "mistral" },
      ]) {
        const response = yield* issue("POST", fim, payload)
        expect(response.status).toBe(200)
        expect(yield* response.json).toEqual({ local: true, path: process.cwd() })
      }
      const malformed = yield* issueRaw(fim, "{not-json")
      expect(malformed.status).toBe(500)
    }),
  )

  it.live("decides the managed FIM target before a hosted attachment forwards", () =>
    Effect.gen(function* () {
      const fake = provider("alpha")
      const entry = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Attachments.store.mint({
            provider: fake.value,
            session: hosted(fake.value.id, "ses_00000000000000000000000009"),
            expiresAt: Date.now() + 60_000,
          }),
        ),
        (minted) => Effect.sync(() => Attachments.store.dispose(minted.id)),
      )
      yield* managedMode(true)
      yield* serveProbe
      const fim = `/kilo/fim?workspace=${entry.id}`
      // Kilo/default/fallback bodies stay local for the managed refusal even
      // though a live hosted attachment selector is present.
      for (const payload of [
        { prefix: "before", suffix: "after" },
        { prefix: "before", suffix: "after", provider: "kilo", model: "mistralai/codestral-2508" },
        { prefix: "before", suffix: "after", provider: "mistral" },
      ]) {
        const response = yield* issue("POST", fim, payload)
        expect(response.status).toBe(200)
        expect(yield* response.json).toEqual({ local: true, path: process.cwd() })
      }
      expect(fake.calls).toHaveLength(0)
      // A direct-provider FIM body still forwards through the attachment with
      // the original bytes.
      const raw = '{"prefix":"before",  "suffix":"after","provider":"mistral","model":"codestral-2508"}'
      const forwarded = yield* issueRaw(fim, raw)
      expect(forwarded.status).toBe(200)
      expect(yield* forwarded.json).toEqual({ ok: true, path: "/kilo/fim" })
      expect(fake.calls).toHaveLength(1)
      expect(new TextDecoder().decode(fake.calls[0].body)).toBe(raw)
      // A malformed body still fails locally after the target decision.
      const malformed = yield* issueRaw(fim, "{not-json")
      expect(malformed.status).toBe(500)
      expect(fake.calls).toHaveLength(1)
      // An unknown selector keeps the Kilo target local, while a direct
      // provider keeps the existing unknown-attachment failure.
      const unknown = `/kilo/fim?workspace=${Attachments.createID()}`
      const unknownDefault = yield* issue("POST", unknown, { prefix: "before", suffix: "after" })
      expect(unknownDefault.status).toBe(200)
      const unknownFallback = yield* issue("POST", unknown, { prefix: "before", suffix: "after", provider: "mistral" })
      expect(unknownFallback.status).toBe(200)
      const unknownMalformed = yield* issueRaw(unknown, "{not-json")
      expect(unknownMalformed.status).toBe(500)
      const unknownDirect = yield* issue("POST", unknown, FIM_DIRECT)
      expect(unknownDirect.status).toBe(404)
      expect(yield* unknownDirect.json).toMatchObject({ code: "unknown" })
    }),
  )

  it.live("forwards a managed FIM body at the exact inspection budget", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const project = yield* Project.use.fromDirectory(dir)
      const seen: ProxiedRequest[] = []
      const remoteUrl = yield* startRemoteWorkspaceHttpServer((request) => {
        seen.push(request)
        return HttpServerResponse.json({ forwarded: true }, { status: 202 })
      })
      const workspace = yield* createRemoteWorkspace({
        dir,
        projectID: project.project.id,
        type: "managed-fim-budget-remote",
        url: `${remoteUrl}/base`,
      })
      yield* managedMode(true)
      yield* serveProbe
      const atCap = fimBodyAtBudget(FIM_INSPECT_LIMIT)
      const forwarded = yield* issueRaw(`/kilo/fim?workspace=${workspace.id}`, atCap)
      expect(forwarded.status).toBe(202)
      expect(seen).toHaveLength(1)
      expect(seen[0].body).toBe(atCap)
    }),
  )

  it.live("returns 413 and stops reading a managed FIM body over the budget", () =>
    Effect.gen(function* () {
      const fake = provider("alpha")
      const entry = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Attachments.store.mint({
            provider: fake.value,
            session: hosted(fake.value.id, "ses_00000000000000000000000010"),
            expiresAt: Date.now() + 60_000,
          }),
        ),
        (minted) => Effect.sync(() => Attachments.store.dispose(minted.id)),
      )
      yield* managedMode(true)
      const handler = HttpRouter.toWebHandler(webProbeRoutes, { disableLogger: true }).handler
      let pulls = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1
          controller.enqueue(new Uint8Array(1024 * 1024))
          if (pulls >= 20) controller.close()
        },
      })
      const response = yield* Effect.promise(() =>
        handler(
          new Request(new URL(`/kilo/fim?workspace=${entry.id}`, "http://localhost"), {
            method: "POST",
            headers: { "content-type": "application/json", ...AUTH_HEADER },
            body,
          }),
        ),
      )
      expect(response.status).toBe(413)
      expect(yield* Effect.promise(() => response.text())).toContain("16 MiB")
      // The 17th megabyte crosses the budget and the handler never pulls the
      // remaining chunks or reaches the attachment.
      expect(pulls).toBeGreaterThanOrEqual(17)
      expect(pulls).toBeLessThan(20)
      expect(fake.calls).toHaveLength(0)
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

      yield* managedMode(false)
      yield* serveProbe
      for (const [method, target] of LEGACY_FORWARDED_REQUESTS) {
        const response = yield* issue(method, `${target}?workspace=${workspace.id}`)
        expect(response.status).toBe(202)
        expect(yield* response.json).toEqual({ forwarded: true })
      }
      // The new cancel endpoint exists in legacy mode too: it answers its local
      // 404 and never reaches the remote workspace.
      const cancel = yield* issue("DELETE", `/provider/kilo/oauth?workspace=${workspace.id}`)
      expect(cancel.status).toBe(404)
      expect(seen).toEqual(LEGACY_FORWARDED_REQUESTS.map(([method, target]) => `${method} /base${target}`))
      // Legacy mode has no local managed handler, so the escaped provider id
      // still forwards; only the cancel route is local in every mode.
      const escaped = yield* issue("POST", `/provider/%6Bilo/oauth/callback?workspace=${workspace.id}`)
      expect(escaped.status).toBe(202)
      expect(seen.at(-1)).toBe("POST /base/provider/%6Bilo/oauth/callback")
      // Without managed mode even the default Kilo FIM target forwards.
      const legacyFim = yield* issue("POST", `/kilo/fim?workspace=${workspace.id}`, { prefix: "a", suffix: "b" })
      expect(legacyFim.status).toBe(202)
    }),
  )
})
