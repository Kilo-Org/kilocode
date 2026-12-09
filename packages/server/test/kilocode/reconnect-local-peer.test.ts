import { expect } from "bun:test"
import { Integration } from "@opencode/core/integration"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Deferred, Effect, Layer, Schedule, type Scope } from "effect"
import { request, type OutgoingHttpHeaders } from "node:http"
import { networkInterfaces } from "node:os"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { it } from "../../../core/test/lib/effect"
import { ServerProcess } from "../../src/process"

const outcome = { displayName: "Fixture", confirmationRequired: false } as const
const unexpected = () => Effect.die("unexpected integration operation")

function send(options: {
  peer: string
  port: number
  path: string
  method: string
  headers: OutgoingHttpHeaders
  payload?: object
}) {
  return Effect.promise((signal) => {
    const { promise, resolve, reject } = Promise.withResolvers<{ status: number | undefined; body: string }>()
    const body = options.method === "POST" ? JSON.stringify(options.payload ?? { accept: true }) : undefined
    const client = request(
      {
        host: options.peer,
        port: options.port,
        path: options.path,
        method: options.method,
        signal,
        headers: {
          authorization: `Basic ${btoa("opencode:fixture-password")}`,
          ...(body && { "content-type": "application/json", "content-length": Buffer.byteLength(body) }),
          ...options.headers,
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
}

it.live("Kilo managed account surface admits only the local socket and its own origin", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("reconnect-local-peer-")).path
    const calls: string[] = []
    const server = yield* ServerProcess.start<never, never>(
      {
        password: "fixture-password",
        hostname: "0.0.0.0",
        port: 0,
        database: { path: ":memory:" },
        models: { fetch: false },
        config: { directory, project: false, content: "{}" },
        fs: { filewatcher: false },
      },
      undefined,
      undefined,
      undefined,
      [
        // Only the managed OAuth surface and its RPC fence are exercised; no enrollment or credential store is used.
        Integration.node.replace(
          Layer.mock(Integration.Service, {
            revision: () => 0,
            connection: {
              active: unexpected,
              resolve: unexpected,
              key: unexpected,
              external: unexpected,
              activate: unexpected,
              update: unexpected,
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
              complete: ({ integrationID }) =>
                Effect.sync(() => {
                  calls.push(`complete:${integrationID}`)
                }),
              status: ({ integrationID }) =>
                Effect.sync(() => {
                  calls.push(`status:${integrationID}`)
                  return { status: "pending" as const, time: { created: 0, expires: 9_999_999_999 } }
                }),
              confirm: ({ integrationID }) =>
                Effect.sync(() => {
                  calls.push(`confirm:${integrationID}`)
                  return outcome
                }),
              cancel: ({ integrationID }, denyManaged) =>
                integrationID === "kilo" && denyManaged !== undefined
                  ? Effect.fail(denyManaged)
                  : Effect.sync(() => {
                      calls.push(`cancel:${integrationID}`)
                    }),
            },
          }),
        ),
      ],
    )
    if (!("port" in server.address)) throw new Error("Expected a TCP listener")
    const port = server.address.port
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
    const query = `?location[directory]=${encodeURIComponent(directory)}`
    const path = "/api/integration/kilo/connect/oauth/fixture"
    for (const { name, peer, headers, allowed } of cases) {
      const before = calls.length
      const connect = yield* send({
        peer,
        port,
        path: `/api/integration/kilo/connect/oauth${query}`,
        method: "POST",
        headers,
        payload: { methodID: "device" },
      })
      const status = yield* send({ peer, port, path: `${path}${query}`, method: "GET", headers })
      const complete = yield* send({ peer, port, path: `${path}/complete${query}`, method: "POST", headers, payload: {} })
      const confirm = yield* send({ peer, port, path: `${path}/confirm${query}`, method: "POST", headers })
      const cancel = yield* send({ peer, port, path: `${path}${query}`, method: "DELETE", headers })
      // No gateway plugin is registered here, so an admitted account RPC answers `rpc.unavailable`, never 403.
      const profile = yield* send({
        peer,
        port,
        path: `/api/rpc/kilocode.gateway/profile${query}`,
        method: "POST",
        headers,
        payload: { input: {} },
      })
      const models = yield* send({
        peer,
        port,
        path: `/api/rpc/kilocode.gateway/models${query}`,
        method: "POST",
        headers,
        payload: { input: {} },
      })
      expect(connect.status, `${name}: connect`).toBe(allowed ? 200 : 403)
      expect(status.status, `${name}: status`).toBe(allowed ? 200 : 403)
      expect(complete.status, `${name}: complete`).toBe(allowed ? 204 : 403)
      expect(confirm.status, `${name}: confirm`).toBe(allowed ? 200 : 403)
      expect(cancel.status, `${name}: cancel`).toBe(allowed ? 204 : 403)
      expect(profile.status, `${name}: rpc profile`).toBe(allowed ? 400 : 403)
      expect(models.status, `${name}: rpc models`).toBe(400)
      if (allowed) expect(JSON.parse(confirm.body)).toEqual(outcome)
      expect(calls.slice(before), name).toEqual(
        allowed ? ["connect:kilo", "status:kilo", "complete:kilo", "confirm:kilo", "cancel:kilo"] : [],
      )
    }
    const ordinary = yield* send({
      peer: "127.0.0.1",
      port,
      path: `/api/integration/other/connect/oauth/fixture${query}`,
      method: "DELETE",
      headers: { origin: "http://other.invalid" },
    })
    expect(ordinary.status).toBe(204)
    expect(calls.at(-1)).toBe("cancel:other")
    const ordinaryConnect = yield* send({
      peer: "127.0.0.1",
      port,
      path: `/api/integration/other/connect/oauth${query}`,
      method: "POST",
      headers: { origin: "http://other.invalid" },
      payload: { methodID: "device" },
    })
    expect(ordinaryConnect.status).toBe(200)
    expect(calls.at(-1)).toBe("connect:other")
  }),
)

it.live("cancel uses the held Kilo attempt's owner after its OAuth registration is replaced", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("reconnect-replacement-")).path
    const method = { id: "device", type: "oauth", label: "Fixture OAuth" } as const
    const challenge = { mode: "code", url: "http://127.0.0.1/device", instructions: "Fixture" } as const
    const replace = yield* Deferred.make<Effect.Effect<void, never, Scope.Scope>>()
    const closed = yield* Deferred.make<void>()
    const server = yield* ServerProcess.start<never, never>(
      {
        password: "fixture-password",
        hostname: "127.0.0.1",
        port: 0,
        database: { path: ":memory:" },
        models: { fetch: false },
        config: { directory, project: false, content: "{}" },
        fs: { filewatcher: false },
      },
      undefined,
      undefined,
      undefined,
      [
        SdkPlugins.node.replace(
          Layer.succeed(
            SdkPlugins.Service,
            SdkPlugins.Service.of({
              register: () => Effect.void,
              all: () => [
                {
                  id: "reconnect-replacement-fixture",
                  revision: "1",
                  effect: (ctx) =>
                    ctx.integration.transform((editor) => {
                      editor.method.update({
                        integrationID: "kilo",
                        method,
                        managed: true,
                        authorize: () =>
                          Effect.gen(function* () {
                            yield* Deferred.succeed(
                              replace,
                              ctx.integration.transform((editor) =>
                                editor.method.update({
                                  integrationID: "kilo",
                                  method,
                                  authorize: () => Effect.succeed({ ...challenge, callback: unexpected }),
                                }),
                              ).pipe(Effect.asVoid),
                            )
                            yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined))
                            return {
                              ...challenge,
                              callback: () =>
                                Effect.succeed({
                                  type: "confirm" as const,
                                  displayName: "Fixture",
                                  email: "fixture@example.invalid",
                                  confirm: unexpected,
                                }),
                            }
                          }),
                      })
                    }),
                },
              ],
            }),
          ),
        ),
      ],
    )
    if (!("port" in server.address)) throw new Error("Expected a TCP listener")
    const port = server.address.port
    const path = "/api/integration/kilo/connect/oauth"
    const query = `?location[directory]=${encodeURIComponent(directory)}`
    const http = (method: string, suffix: string, origin: string, payload?: object) =>
      send({ peer: "127.0.0.1", port, path: `${path}${suffix}${query}`, method, headers: { origin }, payload })
    const local = `http://127.0.0.1:${port}`
    const foreign = "http://fixture.invalid"
    // A catalog read can return before the location's OAuth method has been registered.
    yield* send({ peer: "127.0.0.1", port, path: `/api/plugin${query}`, method: "GET", headers: {} }).pipe(
      Effect.repeat({
        until: (response) => {
          expect(response.status, response.body).toBe(200)
          const plugins: { id: string; state: { status: string } }[] = JSON.parse(response.body).data
          return plugins.some((plugin) => plugin.id === "reconnect-replacement-fixture" && plugin.state.status === "active")
        },
        schedule: Schedule.spaced("25 millis"),
      }),
      Effect.timeout("5 seconds"),
    )

    const connected = yield* http("POST", "", local, { methodID: method.id, reconnect: true })
    expect(connected.status, connected.body).toBe(200)
    const held = `/${JSON.parse(connected.body).data.attemptID}`
    expect((yield* http("POST", `${held}/complete`, local, { code: "fixture" })).status).toBe(204)
    expect(JSON.parse((yield* http("GET", held, local)).body).data.status).toBe("confirm")
    yield* Deferred.await(replace).pipe(Effect.flatten)

    const ordinary = yield* http("POST", "", local, { methodID: method.id })
    expect(ordinary.status, ordinary.body).toBe(200)
    const ordinaryAttempt = `/${JSON.parse(ordinary.body).data.attemptID}`
    expect((yield* http("DELETE", ordinaryAttempt, foreign)).status).toBe(204)
    expect((yield* http("GET", ordinaryAttempt, local)).status).toBe(404)
    expect((yield* http("DELETE", held, foreign)).status).toBe(403)
    expect(JSON.parse((yield* http("GET", held, local)).body).data.status).toBe("confirm")
    expect((yield* http("DELETE", held, local)).status).toBe(204)
    yield* Deferred.await(closed)
    expect((yield* http("GET", held, local)).status).toBe(404)
  }),
)
