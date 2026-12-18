import { expect } from "bun:test"
import { Context, Deferred, Effect, Fiber, Layer, Option } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { Credential } from "@opencode/core/credential"
import { Database } from "@opencode/core/database/database"
import { Integration } from "@opencode/core/integration"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { it } from "../../../core/test/lib/effect"
import { createRoutes } from "../../src/routes"

it.live("keeps a managed integration's stored credentials out of the raw credential routes", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-credential-managed-")
    const managedID = Integration.ID.make("managed-fixture")
    const methodID = Integration.MethodID.make("device")
    const activating = yield* Deferred.make<void>()
    const activate = yield* Deferred.make<void>()
    // Register through the host store so every Location boot (including the global config Location the credential
    // routes read) loads the managed marker; activating one ad-hoc Location instance is not stable across platforms.
    const context = yield* Layer.build(
      createRoutes(
        {
          password: "secret",
          database: { path: ":memory:" },
          models: { fetch: false },
          fs: { filewatcher: false },
          config: { directory: tmp.path, project: false },
        },
        () => [],
        [
          SdkPlugins.node.replace(
            Layer.succeed(
              SdkPlugins.Service,
              SdkPlugins.Service.of({
                register: () => Effect.void,
                all: () => [
                  {
                    id: "managed-fixture",
                    revision: "1",
                    effect: (ctx) =>
                      Effect.gen(function* () {
                        yield* Deferred.succeed(activating, undefined)
                        yield* Deferred.await(activate)
                        yield* ctx.integration.transform((editor) => {
                          editor.update(managedID, (integration) => (integration.name = "Managed Fixture"))
                          editor.method.update({
                            integrationID: managedID,
                            method: { id: methodID, type: "oauth", label: "Device sign in" },
                            authorize: () => Effect.never,
                            managed: true,
                          })
                        })
                      }),
                  },
                ],
              }),
            ),
          ),
        ],
      ).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const handler = Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
    const request = (method: "GET" | "POST" | "PATCH" | "DELETE", route: string, body?: unknown) =>
      Effect.promise(async (signal) => {
        const url = new URL(route, "http://opencode.local")
        url.searchParams.set("location[directory]", tmp.path)
        const response = await handler(
          new Request(url, {
            method,
            headers: {
              authorization: `Basic ${btoa("opencode:secret")}`,
              ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
          }),
        )
        return { status: response.status, body: response.status === 204 ? undefined : await response.json() }
      })

    // Credentials are global, so the handler and the test read the same store outside the Location services.
    const credentials = Context.get(context, Credential.Service)
    const legacy = yield* credentials.create({
      integrationID: managedID,
      label: "Legacy",
      value: Credential.Key.make({ type: "key", key: "legacy" }),
    })
    const stored = yield* credentials.create({
      integrationID: Integration.ID.make("anthropic"),
      label: "Work",
      value: Credential.Key.make({ type: "key", key: "sk-test" }),
    })

    const first = yield* request("GET", "/api/credential").pipe(Effect.forkChild)
    yield* Deferred.await(activating)
    const premature = yield* Fiber.join(first).pipe(Effect.timeoutOption("250 millis"))
    yield* Deferred.succeed(activate, undefined)
    expect(Option.isNone(premature), "first credential request answered before ownership registration").toBe(true)
    const listed = yield* Fiber.join(first)
    expect(listed.status).toBe(200)
    expect(listed.body.data.map((entry: { id: string }) => entry.id)).toEqual([stored.id])

    const created = yield* request("POST", "/api/credential", {
      integrationID: managedID,
      value: { type: "key", key: "legacy-2" },
    })
    expect(created.status).toBe(400)
    expect(created.body).toMatchObject({ _tag: "InvalidRequestError", kind: "managed_integration" })

    // The raw branch keeps the endpoint contracts unchanged while reporting the managed mode boundary.
    for (const [method, route] of [
      ["PATCH", `/api/credential/${legacy.id}`],
      ["POST", `/api/credential/${legacy.id}/activate`],
      ["DELETE", `/api/credential/${legacy.id}`],
    ] as const) {
      const refused = yield* request(method, route, method === "PATCH" ? { label: "Renamed" } : undefined)
      expect(refused.status).toBe(403)
      expect(refused.body).toEqual({ error: "not_available_in_this_mode" })
    }

    // Refusals leave the managed integration's stored row, and non-managed behavior, unchanged.
    expect(yield* credentials.get(legacy.id)).toMatchObject({
      integrationID: managedID,
      label: "Legacy",
    })
    const renamed = yield* request("PATCH", `/api/credential/${stored.id}`, { label: "Renamed" })
    expect(renamed.status).toBe(204)
    expect((yield* request("GET", "/api/credential")).body.data[0]).toMatchObject({ id: stored.id, label: "Renamed" })

    const { db } = Context.get(context, Database.Service)
    yield* db.run("UPDATE credential SET value = '{' WHERE integration_id = 'managed-fixture'")
    const afterMalformedLegacy = yield* request("GET", "/api/credential")
    expect(afterMalformedLegacy.status).toBe(200)
    expect(afterMalformedLegacy.body.data.map((entry: { id: string }) => entry.id)).toEqual([stored.id])
  }),
)
