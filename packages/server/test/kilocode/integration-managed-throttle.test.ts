import { expect } from "bun:test"
import { Context, Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { Integration } from "@opencode/core/integration"
import { Plugin } from "@opencode/core/plugin"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { it } from "../../../core/test/lib/effect"
import { createRoutes } from "../../src/routes"
import { pluginsLoaded } from "../fixture/routes"

const plugin = (
  id: string,
  integrationID: Integration.ID,
  authorize: () => Effect.Effect<never, unknown>,
): Plugin.Generation => ({
  id,
  revision: "1",
  effect: (ctx) =>
    ctx.integration.transform((editor) => {
      editor.method.update({
        integrationID,
        method: { id: Integration.MethodID.make("device"), type: "oauth", label: "Managed sign in" },
        authorize,
        ...(id === "plain-oauth" ? {} : { managed: true as const }),
      })
    }),
})

it.live("returns the typed managed failures on the connect edge and keeps ordinary errors unchanged", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-integration-throttle-")
    const throttleID = Integration.ID.make("managed-throttle")
    const signedInID = Integration.ID.make("managed-signed-in")
    const ordinaryID = Integration.ID.make("managed-ordinary")
    const plainID = Integration.ID.make("plain-oauth")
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
                  plugin("managed-throttle", throttleID, () =>
                    Effect.fail(
                      new Integration.ManagedFailure({
                        cause: new Error("upstream said 429 with a secret"),
                        reason: "rate_limited",
                        retryAfterSeconds: 9_999,
                      }),
                    ),
                  ),
                  plugin("managed-signed-in", signedInID, () =>
                    Effect.fail(
                      new Integration.ManagedFailure({
                        cause: new Error("already signed in with a secret"),
                        reason: "already_signed_in",
                      }),
                    ),
                  ),
                  plugin("managed-ordinary", ordinaryID, () => Effect.fail(new Error("provider said no"))),
                  plugin("plain-oauth", plainID, () => Effect.fail(new Error("legacy said no"))),
                ],
              }),
            ),
          ),
        ],
      ).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const handler = Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
    const request = (integrationID: Integration.ID) =>
      Effect.promise(async (signal) => {
        const url = new URL(`http://opencode.local/api/integration/${integrationID}/connect/oauth`)
        url.searchParams.set("location[directory]", tmp.path)
        const response = await handler(
          new Request(url, {
            method: "POST",
            headers: {
              authorization: `Basic ${btoa("opencode:secret")}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ methodID: "device" }),
            signal,
          }),
        )
        const text = await response.text()
        return { status: response.status, retryAfter: response.headers.get("retry-after"), text }
      })
    yield* pluginsLoaded(context, tmp.path)

    const throttled = yield* request(throttleID)
    expect(throttled.status).toBe(429)
    expect(throttled.retryAfter).toBe("600")
    expect(JSON.parse(throttled.text)).toEqual({ error: "rate_limited", retryAfterSeconds: 600 })
    expect(throttled.text).not.toContain("secret")

    const signedIn = yield* request(signedInID)
    expect(signedIn.status).toBe(400)
    expect(JSON.parse(signedIn.text)).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "integration_authorization",
      message: "A Kilo personal account is already signed in.",
    })
    expect(signedIn.text).not.toContain("secret")

    const ordinary = yield* request(ordinaryID)
    expect(ordinary.status).toBe(400)
    expect(JSON.parse(ordinary.text)).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "integration_authorization",
      message: "provider said no",
    })

    const plain = yield* request(plainID)
    expect(plain.status).toBe(400)
    expect(JSON.parse(plain.text)).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "integration_authorization",
      message: "legacy said no",
    })
  }),
)
