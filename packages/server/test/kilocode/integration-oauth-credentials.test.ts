import { expect } from "bun:test"
import path from "node:path"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { it } from "../../../core/test/lib/effect"
import { serveRoutes } from "../fixture/routes"

/** Synthetic tokens, built at runtime so no credential-shaped literal sits in the file. */
const ACCESS = ["ey" + "JhbGciOiJIUzI1NiJ9", "synthetic", "access"].join(".")
const REFRESH = "kilo_pat_" + "synthetic_refresh"

it.live(
  "integration OAuth responses never carry the provider's credential",
  () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped("opencode-integration-oauth-")
      const server = yield* serveRoutes({
        app: { version: "test" },
        database: { path: path.join(tmp.path, "opencode.db") },
        config: { directory: tmp.path, project: false },
        models: { fetch: false },
        fs: { filewatcher: false },
      })
      const location = Location.Ref.make({ directory: AbsolutePath.make(tmp.path) })
      const services = yield* Layer.build(Context.get(server.context, LocationServiceMap.Service).get(location))
      const integration = Context.get(services, Integration.Service)

      const integrationID = Integration.ID.make("synthetic")
      const methodID = Integration.MethodID.make("device")
      const scope = yield* Scope.fork(yield* Scope.Scope)
      yield* integration
        .transform((editor) =>
          editor.method.update({
            integrationID,
            method: { id: methodID, type: "oauth", label: "Synthetic device" },
            // The provider returns its real credential pair underneath the endpoint.
            authorize: () =>
              Effect.succeed({
                mode: "auto" as const,
                url: "https://example.test/device?code=ABCD-1234",
                instructions: "Open URL and enter code: ABCD-1234",
                callback: Effect.succeed(
                  Credential.OAuth.make({ type: "oauth", methodID, access: ACCESS, refresh: REFRESH, expires: 0 }),
                ),
              }),
          }),
        )
        .pipe(Scope.provide(scope))

      const request = (method: "GET" | "POST", route: string, body?: unknown) =>
        Effect.promise(async () => {
          const url = new URL(route, "http://opencode.local")
          url.searchParams.set("location[directory]", tmp.path)
          const response = await server.handler(
            new Request(url, {
              method,
              headers: body === undefined ? {} : { "content-type": "application/json" },
              body: body === undefined ? undefined : JSON.stringify(body),
            }),
          )
          const text = await response.text()
          return { status: response.status, text }
        })

      const connect = yield* request("POST", `/api/integration/${integrationID}/connect/oauth`, { methodID })
      expect(connect.status).toBe(200)
      const attempt = (JSON.parse(connect.text) as { data: { attemptID: string; mode: string; url: string } }).data
      expect(attempt.mode).toBe("auto")
      expect(attempt.url).toContain("ABCD-1234")

      let complete: string | undefined
      for (let index = 0; index < 100 && complete === undefined; index++) {
        const polled = yield* request(
          "GET",
          `/api/integration/${integrationID}/connect/oauth/${encodeURIComponent(attempt.attemptID)}`,
        )
        expect(polled.status).toBe(200)
        const status = (JSON.parse(polled.text) as { data: { status: string } }).data.status
        if (status === "complete") complete = polled.text
        else yield* Effect.sleep("20 millis")
      }
      if (complete === undefined) throw new Error("the attempt did not complete")
      expect(JSON.parse(complete)).toMatchObject({ data: { status: "complete" } })

      // The callback really ran with the synthetic pair: the stored connection resolves to both values.
      const connection = (yield* integration.get(integrationID))?.connections.find((item) => item.type === "credential")
      if (!connection) throw new Error("the OAuth callback stored no credential connection")
      const value = yield* integration.connection.resolve(connection)
      expect(value).toEqual(
        Credential.OAuth.make({ type: "oauth", methodID, access: ACCESS, refresh: REFRESH, expires: 0 }),
      )

      for (const response of [connect.text, complete]) {
        expect(response.includes(ACCESS)).toBe(false)
        expect(response.includes(REFRESH)).toBe(false)
      }

      yield* Scope.close(scope, Exit.void)
    }),
  30_000,
)
