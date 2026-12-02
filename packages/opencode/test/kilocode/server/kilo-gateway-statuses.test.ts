import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { NodeHttpServer } from "@effect/platform-node"
import { Database } from "@opencode-ai/core/database/database"
import * as Log from "@opencode-ai/core/util/log"
import { describe, expect, spyOn } from "bun:test"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi"
import { Auth } from "../../../src/auth"
import type { Config } from "../../../src/config/config"
import { TestConfig } from "../../fixture/config"
import { KiloGatewayApi, KiloGatewayPaths } from "../../../src/kilocode/server/httpapi/groups/kilo-gateway"
import { kiloGatewayHandlers } from "../../../src/kilocode/server/httpapi/handlers/kilo-gateway"
import { InstanceStore } from "../../../src/project/instance-store"
import { ModelCache } from "../../../src/provider/model-cache"
import { Session } from "../../../src/session/session"
import { Storage } from "../../../src/storage/storage"
import { Authorization } from "../../../src/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "../../../src/server/routes/instance/httpapi/middleware/instance-context"
import { schemaErrorLayer } from "../../../src/server/routes/instance/httpapi/middleware/schema-error"
import { EventV2Bridge } from "../../../src/event-v2-bridge"
import {
  WorkspaceRouteContext,
  WorkspaceRoutingMiddleware,
} from "../../../src/server/routes/instance/httpapi/middleware/workspace-routing"
import { testEffect } from "../../lib/effect"

const TestHttpApi = HttpApi.make("opencode-instance").addHttpApi(KiloGatewayApi)
const state: { info: Auth.Info | undefined; config: Config.Info } = {
  info: new Auth.Api({ type: "api", key: "test-token" }),
  config: {},
}
const auth = Layer.mock(Auth.Service)({
  get: () => Effect.sync(() => state.info),
  set: (_, info) => Effect.sync(() => void (state.info = info)),
})
const config = TestConfig.layer({ get: () => Effect.sync(() => state.config) })
const store = Layer.mock(InstanceStore.Service)({ disposeAll: () => Effect.void })
const cache = Layer.mock(ModelCache.Service)({ clear: () => Effect.void })
const session = Layer.mock(Session.Service)({})
const storage = Layer.mock(Storage.Service)({})
const passthroughAuthorization = Layer.succeed(
  Authorization,
  Authorization.of((effect) => effect),
)
const passthroughInstanceContext = Layer.succeed(
  InstanceContextMiddleware,
  InstanceContextMiddleware.of((effect) => effect),
)
const testWorkspaceRouting = Layer.succeed(
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingMiddleware.of((effect) =>
    effect.pipe(Effect.provideService(WorkspaceRouteContext, WorkspaceRouteContext.of({ directory: process.cwd() }))),
  ),
)
const layer = HttpRouter.serve(
  HttpApiBuilder.layer(TestHttpApi).pipe(
    Layer.provide(kiloGatewayHandlers),
    Layer.provide(schemaErrorLayer),
    Layer.provide([
      passthroughAuthorization,
      passthroughInstanceContext,
      testWorkspaceRouting,
      auth,
      config,
      store,
      cache,
      session,
      AppNodeBuilder.build(EventV2Bridge.node),
    ]),
    Layer.provide(AppNodeBuilder.build(Database.node)),
    Layer.provide(storage),
  ),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.provideMerge(NodeHttpServer.layerTest))
const it = testEffect(layer)

function stub(run: (url: string, headers: Headers) => Response | Promise<Response>) {
  // These tests run sequentially; scope the process-global override and delegate in-process server traffic.
  const original = globalThis.fetch
  const fetch: typeof globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      if (url.startsWith("http://127.0.0.1:") && !headers.has("authorization")) {
        return original(input, init)
      }
      return run(url, headers)
    },
    { preconnect: original.preconnect },
  )
  return Effect.acquireRelease(
    Effect.sync(() => {
      globalThis.fetch = fetch
    }),
    () =>
      Effect.sync(() => {
        globalThis.fetch = original
      }),
  )
}

function post(path: string, body: Record<string, unknown>) {
  return HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJson(body), Effect.flatMap(HttpClient.execute))
}

const org = "bc0f8fab-1ee3-4eb4-83f8-7cbe800887e0"
const other = "cbac208a-12b8-4045-9241-cda29af2418e"

function oauth(access: string, accountId?: string) {
  return new Auth.Oauth({ type: "oauth", access, refresh: "private-refresh", expires: 0, accountId })
}

function setup(info: Auth.Info | undefined, config: Config.Info = {}) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = { ...state }
      Object.assign(state, { info, config })
      return previous
    }),
    (previous) => Effect.sync(() => void Object.assign(state, previous)),
  )
}

function profile(locked?: typeof org | typeof other) {
  return Response.json({
    user: { id: "oauth/test", email: "test@example.com" },
    organizations: [
      { id: org, name: "First organization", role: "member" },
      { id: other, name: "Second organization", role: "member" },
    ],
    hasPersonalAccount: true,
    clientContext: {
      status: "available",
      organizations: [
        { id: org, managed: locked === org },
        { id: other, managed: locked === other },
      ],
      lockedOrganizationId: locked ?? null,
      ...(locked ? { lockedOrganization: { name: "Locked organization", status: "available" } } : {}),
    },
  })
}

describe("Kilo gateway HttpApi statuses", () => {
  const error = new Error("ConnectionRefused")
  for (const failure of [
    {
      name: "network error",
      run: () => Promise.reject(error),
      message: "Error fetching balance",
      extra: { error },
    },
    {
      name: "HTTP error",
      run: () => new Response(null, { status: 503 }),
      message: "Failed to fetch balance",
      extra: { status: 503 },
    },
    {
      name: "invalid JSON",
      run: () => new Response("invalid"),
      message: "Error fetching balance",
      extra: { error: expect.any(SyntaxError) },
    },
  ]) {
    it.live(`keeps balance failures out of the terminal: ${failure.name}`, () =>
      Effect.gen(function* () {
        yield* setup(oauth("test-token"))
        const spies = yield* Effect.acquireRelease(
          Effect.sync(() => ({
            console: spyOn(console, "warn").mockImplementation(() => {}),
            log: spyOn(Log.create({ service: "kilo-gateway" }), "warn").mockImplementation(() => {}),
          })),
          (spies) =>
            Effect.sync(() => {
              spies.console.mockRestore()
              spies.log.mockRestore()
            }),
        )
        yield* stub((url) => {
          if (new URL(url).pathname === "/api/profile/balance") return failure.run()
          if (new URL(url).pathname === "/api/profile") return profile()
          return Response.json({ subscription: null })
        })

        const response = yield* HttpClient.get(KiloGatewayPaths.profile)

        expect(response.status).toBe(200)
        expect(yield* response.json).toMatchObject({
          profile: { email: "test@example.com" },
          balance: null,
          kiloPass: null,
          currentOrgId: null,
        })
        expect(spies.console).not.toHaveBeenCalled()
        expect(spies.log.mock.calls).toEqual([[failure.message, failure.extra]])
      }),
    )
  }

  it.live("keeps unsigned clients local", () =>
    Effect.gen(function* () {
      yield* setup(undefined)
      const calls: string[] = []
      yield* stub((url) => {
        calls.push(url)
        return new Response(null, { status: 500 })
      })
      const auth = yield* HttpClient.get(`${KiloGatewayPaths.authStatus}?refresh=true`)
      const profile = yield* HttpClient.get(KiloGatewayPaths.profile)
      expect(auth.status).toBe(200)
      expect(yield* auth.json).toEqual({ authenticated: false })
      expect(profile.status).toBe(401)
      expect(calls).toEqual([])
    }),
  )

  it.live("uses the effective environment bearer and organization for account reads", () =>
    Effect.gen(function* () {
      const info = oauth("stored-credential")
      yield* setup(info, { provider: { kilo: { options: { kilocodeOrganizationId: org } } } })
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = process.env.KILO_API_KEY
          process.env.KILO_API_KEY = "env-context"
          return previous
        }),
        (previous) =>
          Effect.sync(() => {
            if (previous === undefined) delete process.env.KILO_API_KEY
            else process.env.KILO_API_KEY = previous
          }),
      )
      const calls: string[] = []
      yield* stub((url, headers) => {
        calls.push(headers.get("authorization") ?? "")
        const path = new URL(url).pathname
        if (path === "/api/profile") return profile()
        expect(path).toBe("/api/profile/balance")
        expect(headers.get("x-kilocode-organizationid")).toBe(org)
        return Response.json({ balance: 1 })
      })

      const auth = yield* HttpClient.get(`${KiloGatewayPaths.authStatus}?refresh=true`)
      expect(yield* auth.json).toMatchObject({ authenticated: true, type: "api", organizationId: org })
      const account = yield* HttpClient.get(KiloGatewayPaths.profile)
      expect(yield* account.json).toMatchObject({
        profile: { email: "test@example.com" },
        balance: { balance: 1 },
        currentOrgId: org,
      })
      expect(state.info).toEqual(info)
      expect(calls).toEqual(Array(2).fill("Bearer env-context"))
    }),
  )

  for (const item of [
    { status: 401, reason: "credential_rejected" },
    { status: 403, reason: "credential_rejected" },
    { status: 500, reason: "context_unavailable" },
  ]) {
    it.live(`keeps profile readable when contextual Cloud read returns ${item.status}`, () =>
      Effect.gen(function* () {
        const info = oauth(`test-profile-${item.status}`)
        yield* setup(info)
        const calls: string[] = []
        yield* stub((url) => {
          const target = new URL(url)
          calls.push(`${target.pathname}${target.search}`)
          return new Response(null, { status: item.status })
        })
        const response = yield* HttpClient.get(`${KiloGatewayPaths.profile}?refresh=true`)
        expect(response.status).toBe(200)
        expect(yield* response.json).toMatchObject({
          profile: { email: "" },
          balance: null,
          kiloPass: null,
          clientContext: { status: "unavailable", reason: item.reason },
          workDenied: { reason: item.reason, message: expect.any(String) },
        })
        expect(state.info).toEqual(info)
        expect(calls).toEqual(Array(item.status === 500 ? 2 : 1).fill("/api/profile?client_context=v1"))
      }),
    )
  }

  it.live("refreshes a conflict without signing out or leaking credentials", () =>
    Effect.gen(function* () {
      const info = oauth("test-conflict")
      yield* setup(info)
      const calls: string[] = []
      yield* stub((url, headers) => {
        const target = new URL(url)
        calls.push(`${target.pathname}${target.search}:${headers.get("authorization")}`)
        return calls.length === 1
          ? profile()
          : Response.json(
              {
                code: "ORGANIZATION_LOCK_CONFLICT",
                error: "Ask your administrators to resolve the conflict.",
                organizations: [
                  { id: org, name: "First organization" },
                  { id: other, name: "Second organization" },
                ],
              },
              { status: 409 },
            )
      })

      const path = KiloGatewayPaths.authStatus
      const before = yield* HttpClient.get(path)
      expect(yield* before.json).toMatchObject({
        authenticated: true,
        type: "oauth",
        clientContext: { status: "available", lockedOrganizationId: null },
      })

      const response = yield* HttpClient.get(`${path}?refresh=true`)
      const body = yield* response.json
      expect(response.status).toBe(200)
      expect(body).toMatchObject({
        authenticated: true,
        type: "oauth",
        clientContext: {
          status: "conflict",
          reason: "lock_conflict",
          organizations: [
            { id: org, name: "First organization" },
            { id: other, name: "Second organization" },
          ],
        },
        workDenied: { reason: "lock_conflict", message: "Ask your administrators to resolve the conflict." },
      })
      expect(JSON.stringify(body)).not.toContain(info.access)
      expect(JSON.stringify(body)).not.toContain(info.refresh)
      expect(state.info).toEqual(info)
      expect(calls).toEqual(Array(2).fill("/api/profile?client_context=v1:Bearer test-conflict"))
    }),
  )

  it.live("keeps a credential scoped outside the lock authenticated without exposing another organization", () =>
    Effect.gen(function* () {
      const claims = Buffer.from(JSON.stringify({ organizationId: org })).toString("base64url")
      const info = oauth(`header.${claims}.signature`, org)
      yield* setup(info)
      const calls: string[] = []
      yield* stub((url, headers) => {
        calls.push(new URL(url).pathname)
        expect(headers.get("x-kilocode-organizationid")).toBe(org)
        return Response.json({ clientContext: { status: "locked_elsewhere" } })
      })

      const response = yield* HttpClient.get(`${KiloGatewayPaths.authStatus}?refresh=true`)
      const body = yield* response.json
      expect(response.status).toBe(200)
      expect(body).toMatchObject({
        authenticated: true,
        organizationId: org,
        clientContext: { status: "locked_elsewhere", reason: "locked_elsewhere" },
        workDenied: { reason: "locked_elsewhere", message: expect.any(String) },
      })
      expect(JSON.stringify(body)).not.toContain(other)
      expect(state.info).toEqual(info)
      expect(calls).toEqual(["/api/profile"])
    }),
  )

  it.live("checks organization candidates before persisting and keeps the boolean success result", () =>
    Effect.gen(function* () {
      const info = oauth("test-switch", other)
      yield* setup(info)
      yield* stub(() => profile(org))

      const denied = yield* post(KiloGatewayPaths.organization, { organizationId: null })
      expect(denied.status).toBe(409)
      expect(yield* denied.json).toMatchObject({
        reason: "organization_locked",
        message: expect.any(String),
        context: { status: "available", lockedOrganizationId: org },
      })
      expect(state.info).toEqual(info)

      const switched = yield* post(KiloGatewayPaths.organization, { organizationId: org })
      expect(switched.status).toBe(200)
      expect(yield* switched.json).toBe(true)
      expect(state.info).toEqual(oauth(info.access, org))
    }),
  )

  it.live("rejects a switch raced by new authentication", () =>
    Effect.gen(function* () {
      const info = oauth("test-racing-switch")
      const next = oauth("next-account")
      yield* setup(info)
      yield* stub(() => {
        state.info = next
        return profile()
      })

      const denied = yield* post(KiloGatewayPaths.organization, { organizationId: org })
      expect(denied.status).toBe(409)
      expect(yield* denied.json).toMatchObject({ reason: "context_changed", message: expect.any(String) })
      expect(state.info).toEqual(next)
    }),
  )

  it.live("returns structured denial without sending FIM or transcription work", () =>
    Effect.gen(function* () {
      yield* setup(oauth("test-denied-work"))
      const calls: string[] = []
      yield* stub((url) => {
        calls.push(new URL(url).pathname)
        return Response.json(
          { code: "ORGANIZATION_LOCK_CONFLICT", error: "Organization lock conflict." },
          { status: 409 },
        )
      })

      const fim = yield* post(KiloGatewayPaths.fim, { prefix: "test", suffix: "" })
      const speech = yield* post(KiloGatewayPaths.audioTranscriptions, {
        model: "test",
        input_audio: { data: "", format: "wav" },
      })
      for (const response of [fim, speech]) {
        expect(response.status).toBe(409)
        expect(yield* response.json).toMatchObject({ reason: "lock_conflict", message: expect.any(String) })
      }
      expect(calls).not.toEqual([])
      expect(calls.every((path) => path === "/api/profile")).toBe(true)
    }),
  )

  it.live("preserves cloud session list rate limits", () =>
    Effect.gen(function* () {
      yield* stub(() => new Response("rate limited", { status: 429 }))

      const response = yield* HttpClient.get(KiloGatewayPaths.cloudSessions)

      expect(response.status).toBe(429)
      expect(yield* response.json).toEqual({ error: "Cloud sessions fetch failed: 429" })
    }),
  )

  it.live("maps cloud session list transport failures to internal errors", () =>
    Effect.gen(function* () {
      yield* stub(() => Promise.reject(new TypeError("network error")))

      const response = yield* HttpClient.get(KiloGatewayPaths.cloudSessions)

      expect(response.status).toBe(500)
      expect(yield* response.json).toEqual({ error: "Internal error" })
    }),
  )

  it.live("preserves missing cloud session previews", () =>
    Effect.gen(function* () {
      yield* stub(() => new Response("missing", { status: 404 }))

      const response = yield* HttpClient.get(KiloGatewayPaths.cloudSession.replace(":id", "missing"))

      expect(response.status).toBe(404)
      expect(yield* response.json).toEqual({ error: "Session not found" })
    }),
  )

  it.live("preserves cloud session preview server failures", () =>
    Effect.gen(function* () {
      yield* stub(() => new Response("failed", { status: 500 }))

      const response = yield* HttpClient.get(KiloGatewayPaths.cloudSession.replace(":id", "failed"))

      expect(response.status).toBe(500)
      expect(yield* response.json).toEqual({ error: "Failed to fetch session" })
    }),
  )

  it.live("maps cloud session preview transport failures to internal errors", () =>
    Effect.gen(function* () {
      yield* stub(() => Promise.reject(new TypeError("network error")))

      const response = yield* HttpClient.get(KiloGatewayPaths.cloudSession.replace(":id", "failed"))

      expect(response.status).toBe(500)
      expect(yield* response.json).toEqual({ error: "Internal error" })
    }),
  )

  it.live("preserves cloud session import authentication failures", () =>
    Effect.gen(function* () {
      yield* stub(() => new Response("unauthorized", { status: 401 }))

      const response = yield* post(KiloGatewayPaths.cloudSessionImport, { sessionId: "unauthorized" })

      expect(response.status).toBe(401)
      expect(yield* response.json).toEqual({ error: "Import failed: 401" })
    }),
  )

  it.live("maps cloud session import transport failures to internal errors", () =>
    Effect.gen(function* () {
      yield* stub(() => Promise.reject(new TypeError("network error")))

      const response = yield* post(KiloGatewayPaths.cloudSessionImport, { sessionId: "failed" })

      expect(response.status).toBe(500)
      expect(yield* response.json).toEqual({ error: "Internal error" })
    }),
  )
})
