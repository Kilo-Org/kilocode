import { expect } from "bun:test"
import { Integration } from "@opencode/core/integration"
import { Context, Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { it } from "../../../core/test/lib/effect"
import { createEmbeddedRoutes, createRoutes } from "../../src/routes"
import { pluginsLoaded } from "../fixture/routes"

const unexpected = () => Effect.die("unexpected integration operation")

// A Web `Request` (no Node socket) proves nothing about its origin: only an explicit in-process composition
// (embedded routes) is trusted as the local peer. The same socketless request through the network composition
// (`createRoutes`, as `ServerFetch.make` and workerd build it) must be refused on both account surfaces.
it.live("socketless account requests are trusted only under embedded composition", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-local-account-trust-")
    const calls: string[] = []
    const overrides = [
      Integration.node.replace(
        Layer.mock(Integration.Service, {
          revision: () => 0,
          connection: {
            active: unexpected,
            resolve: unexpected,
            key: unexpected,
            external: unexpected,
            activate: unexpected,
            remove: unexpected,
            status: unexpected,
          },
          command: { connect: unexpected, status: unexpected, cancel: unexpected },
          get: (id) => Effect.succeed({ id, name: "Fixture", methods: [], connections: [] }),
          oauth: {
            connect: ({ integrationID }) =>
              Effect.sync(() => {
                calls.push(`connect:${integrationID}`)
                return new Integration.Attempt({
                  attemptID: Integration.AttemptID.create(),
                  url: "https://example.invalid/device",
                  instructions: "Enter the code",
                  mode: "auto",
                  time: { created: 0, expires: 9_999_999_999 },
                })
              }),
            complete: unexpected,
            status: unexpected,
            confirm: unexpected,
            cancel: unexpected,
          },
        }),
      ),
    ]
    const options = {
      password: "secret",
      database: { path: ":memory:" },
      models: { fetch: false },
      fs: { filewatcher: false },
      config: { directory: tmp.path, project: false },
    }
    const webHandler = (context: Context.Context<HttpRouter.HttpRouter>) =>
      Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
    const request = (handler: (request: Request) => Promise<Response>, route: string, body: unknown) =>
      Effect.promise(async (signal) => {
        const url = new URL(route, "http://opencode.local")
        url.searchParams.set("location[directory]", tmp.path)
        const response = await handler(
          new Request(url, {
            method: "POST",
            headers: { authorization: `Basic ${btoa("opencode:secret")}`, "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
          }),
        )
        return { status: response.status, text: await response.text() }
      })

    const networkContext = yield* Layer.build(
      createRoutes(options, () => [], overrides).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const network = { context: networkContext, handler: webHandler(networkContext) }
    yield* pluginsLoaded(network.context, tmp.path)
    const refusedConnect = yield* request(network.handler, "/api/integration/kilo/connect/oauth", { methodID: "device" })
    expect(refusedConnect.status).toBe(403)
    expect(JSON.parse(refusedConnect.text)).toMatchObject({
      _tag: "ForbiddenError",
      message: "Managed account changes require a local request",
    })
    const refusedRpc = yield* request(network.handler, "/api/rpc/kilocode.gateway/profile", { input: {} })
    expect(refusedRpc.status).toBe(403)
    expect(JSON.parse(refusedRpc.text)).toMatchObject({ _tag: "ForbiddenError" })
    const refusedPolicy = yield* request(network.handler, "/api/rpc/kilocode.gateway/sessionSyncPolicy", { input: {} })
    expect(refusedPolicy.status).toBe(403)
    // Every step of a challenge-aware organization switch is an account mutation: a network peer is refused.
    for (const [method, input] of [
      ["organization.start", { organizationID: null }],
      ["organization.complete", { attemptID: "attempt" }],
      ["organization.cancel", {}],
    ] as const) {
      const refusedSwitch = yield* request(network.handler, `/api/rpc/kilocode.gateway/${method}`, { input })
      expect(refusedSwitch.status).toBe(403)
    }
    expect(calls).toEqual([])

    const embeddedContext = yield* Layer.build(
      createEmbeddedRoutes(options, overrides).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const embedded = { context: embeddedContext, handler: webHandler(embeddedContext) }
    yield* pluginsLoaded(embedded.context, tmp.path)
    const allowedConnect = yield* request(embedded.handler, "/api/integration/kilo/connect/oauth", { methodID: "device" })
    expect(allowedConnect.status).toBe(200)
    expect(calls).toEqual(["connect:kilo"])
    // No gateway plugin is registered here, so an admitted account RPC answers `rpc.unavailable`, never 403.
    const allowedRpc = yield* request(embedded.handler, "/api/rpc/kilocode.gateway/profile", { input: {} })
    expect(allowedRpc.status).toBe(400)
    expect(allowedRpc.text).toContain("rpc.unavailable")
  }),
)
