import { NodeHttpServer } from "@effect/platform-node"
import { ModelsDev } from "@opencode-ai/core/models-dev"
import { expect, spyOn } from "bun:test"
import { Context, Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServer } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi"
import { createServer, request } from "node:http"
import { networkInterfaces } from "node:os"
import { Auth } from "../../../src/auth"
import { KiloViewers } from "../../../src/kilocode/presence/service"
import { serveAccount } from "../../../src/kilocode/account/serve"
import { InstanceStore } from "../../../src/project/instance-store"
import { ModelCache } from "../../../src/provider/model-cache"
import { Provider } from "../../../src/provider/provider"
import { ProviderAuth } from "../../../src/provider/auth"
import { Session } from "../../../src/session/session"
import { ServerAuth } from "../../../src/server/auth"
import { ProviderApi } from "../../../src/server/routes/instance/httpapi/groups/provider"
import { providerHandlers } from "../../../src/server/routes/instance/httpapi/handlers/provider"
import { authorizationLayer } from "../../../src/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "../../../src/server/routes/instance/httpapi/middleware/instance-context"
import {
  WorkspaceRouteContext,
  WorkspaceRoutingMiddleware,
} from "../../../src/server/routes/instance/httpapi/middleware/workspace-routing"
import { schemaErrorLayer } from "../../../src/server/routes/instance/httpapi/middleware/schema-error"
import { TestConfig } from "../../fixture/config"
import { testEffect } from "../../lib/effect"

const layer = HttpRouter.serve(
  HttpApiBuilder.layer(HttpApi.make("opencode-instance").addHttpApi(ProviderApi)).pipe(
    Layer.provide(providerHandlers),
    Layer.provide([
      TestConfig.layer({}),
      Layer.mock(Provider.Service)({}),
      Layer.mock(ProviderAuth.Service)({}),
      Layer.mock(ModelCache.Service)({}),
      Layer.mock(Auth.Service)({}),
      schemaErrorLayer,
      authorizationLayer.pipe(
        Layer.provide(ServerAuth.Config.configLayer({ password: Option.some("fixture-password"), username: "kilo" })),
      ),
      Layer.succeed(
        InstanceContextMiddleware,
        InstanceContextMiddleware.of((effect) => effect),
      ),
      Layer.succeed(
        WorkspaceRoutingMiddleware,
        WorkspaceRoutingMiddleware.of((effect) =>
          effect.pipe(Effect.provideService(WorkspaceRouteContext, { directory: process.cwd() })),
        ),
      ),
    ]),
  ),
  { disableListenLog: true, disableLogger: true },
).pipe(
  Layer.provide([
    Layer.mock(ModelsDev.Service)({}),
    Layer.mock(InstanceStore.Service)({}),
    Layer.mock(Session.Service)({}),
    Layer.mock(KiloViewers.Service)({}),
  ]),
  Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "0.0.0.0", port: 0 })),
)

const it = testEffect(Layer.empty)
const outcome = {
  displayName: "Fixture",
  account: { email: "fixture@example.invalid", name: null },
  confirmationRequired: false,
}

it.live("Kilo confirm and cancel admit only the local socket and its own origin", () =>
  Effect.gen(function* () {
    const env = { KILO_CLI_TOKEN_ISSUER: "uts", KILO_CLI_MANAGED_ACCOUNT_WIRE: "1" }
    const previous = Object.keys(env).map((key) => [key, process.env[key]] as const)
    const confirm = spyOn(serveAccount, "confirm").mockImplementation(() => Promise.resolve(outcome))
    const cancel = spyOn(serveAccount, "cancelEnrollment").mockImplementation(() => Promise.resolve())
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        confirm.mockRestore()
        cancel.mockRestore()
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }),
    )
    Object.assign(process.env, env)
    const address = Context.get(yield* Layer.build(layer), HttpServer.HttpServer).address
    if (address._tag !== "TcpAddress") throw new Error("Expected a TCP listener")
    const port = address.port
    const loopback = `127.0.0.1:${port}`
    const origin = `http://${loopback}`
    const interfaceAddress = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address
    const forwarded = {
      forwarded: `for=127.0.0.1;host="${loopback}";proto=http`,
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": loopback,
      "x-forwarded-proto": "http",
    }
    const cases = [
      { name: "same origin", peer: "127.0.0.1", headers: { origin }, allowed: true },
      {
        name: "localhost authority",
        peer: "127.0.0.1",
        headers: { host: `localhost:${port}`, origin: `http://localhost:${port}` },
        allowed: true,
      },
      { name: "CLI without Origin", peer: "127.0.0.1", headers: {}, allowed: true },
      {
        name: "ignore forwarding headers on a local socket",
        peer: "127.0.0.1",
        headers: {
          origin,
          forwarded: "for=192.0.2.1;host=other.invalid;proto=https",
          "x-forwarded-for": "192.0.2.1",
          "x-forwarded-host": "other.invalid",
          "x-forwarded-proto": "https",
        },
        allowed: true,
      },
      {
        name: "cross origin despite forwarding headers",
        peer: "127.0.0.1",
        headers: { ...forwarded, origin: "http://other.invalid" },
        allowed: false,
      },
      { name: "opaque browser origin", peer: "127.0.0.1", headers: { origin: "null" }, allowed: false },
      {
        name: "untrusted Host even when it agrees with Origin",
        peer: "127.0.0.1",
        headers: { host: "other.invalid", origin: "http://other.invalid" },
        allowed: false,
      },
      ...(interfaceAddress
        ? [
            {
              name: "non-loopback socket",
              peer: interfaceAddress,
              headers: { ...forwarded, host: loopback, origin },
              allowed: false,
            },
          ]
        : []),
    ]
    for (const { name, peer, headers, allowed } of cases) {
      const beforeConfirm = confirm.mock.calls.length
      const beforeCancel = cancel.mock.calls.length
      for (const method of ["POST", "DELETE"]) {
        const body = method === "POST" ? JSON.stringify({ attemptID: "fixture" }) : undefined
        const path = method === "POST" ? "/provider/kilo/oauth/confirm" : "/provider/kilo/oauth?attemptID=fixture"
        const result = yield* Effect.promise((signal) => {
          const { promise, resolve, reject } = Promise.withResolvers<{ status: number | undefined; body: string }>()
          const client = request(
            {
              host: peer,
              port,
              path,
              method,
              signal,
              headers: {
                authorization: `Basic ${btoa("kilo:fixture-password")}`,
                ...(body && { "content-type": "application/json", "content-length": Buffer.byteLength(body) }),
                ...headers,
              },
            },
            (response) => {
              const chunks: Buffer[] = []
              response.on("data", (chunk: Buffer) => chunks.push(chunk))
              response.on("error", reject)
              response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }))
            },
          )
          client.on("error", reject)
          client.end(body)
          return promise
        })
        expect(result.status, `${name}: ${method}`).toBe(allowed ? 200 : 403)
        if (allowed) expect(JSON.parse(result.body)).toEqual(method === "POST" ? outcome : true)
      }
      expect(confirm.mock.calls.length - beforeConfirm, name).toBe(allowed ? 1 : 0)
      expect(cancel.mock.calls.length - beforeCancel, name).toBe(allowed ? 1 : 0)
    }
  }),
)
