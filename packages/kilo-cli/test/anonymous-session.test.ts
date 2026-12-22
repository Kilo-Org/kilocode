import type { ManagedAccountController } from "@kilocode/kilo-plugin"
import { OpenCode } from "@opencode/client"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createEmbeddedRoutes } from "@opencode/server/routes"
import { expect, spyOn, test } from "bun:test"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as Managed from "../src/account/managed"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

type ManagedStatusSnapshot = Awaited<ReturnType<NonNullable<ManagedAccountController["statusSnapshot"]>>>

const signedOut: ManagedStatusSnapshot = { state: "signed_out", version: null, organizationID: null }
const signedIn: ManagedStatusSnapshot = {
  state: "signed_in",
  displayName: "Fixture",
  version: "version-one",
  identity: "identity-one",
  organizationID: "00000000-0000-4000-8000-000000000001",
}
const free = { providerID: "kilo", id: "kilo-auto/free" }

type Site = {
  account: ManagedStatusSnapshot
  turns: (string | null)[]
  respond: () => Response
}

const answer = () =>
  new Response(
    [
      { choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ]
      .map((frame) => `data: ${JSON.stringify({ id: "fixture", model: free.id, ...frame })}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  )

// The real host, session runner and Gateway plugin; only the account driver and the HTTP peer are controlled.
async function host(
  input: { account: ManagedStatusSnapshot; config?: object },
  body: (client: ReturnType<typeof OpenCode.make>, site: Site, directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-anonymous-session-"))
  const site: Site = { account: input.account, turns: [], respond: answer }
  const gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/api/v1/models")
        return Response.json({ data: [{ id: free.id, name: "Free", context_length: 200000, isFree: true }] })
      site.turns.push(request.headers.get("authorization"))
      return site.respond()
    },
  })
  const unexpected = async () => {
    throw new Error("Unexpected managed account operation")
  }
  const account: ManagedAccountController = {
    gatewayBase: () => `${gateway.url.origin}/api/v1`,
    status: unexpected,
    statusSnapshot: async () => site.account,
    authorize: unexpected,
    reconnect: unexpected,
    profile: unexpected,
    balance: unexpected,
    logout: unexpected,
    authorizeGateway: async (_version, request) => {
      request.headers.set("authorization", "Bearer minted")
      return { refuse: async () => {} }
    },
  }
  const driver = spyOn(Managed, "createManagedAccount").mockImplementation(
    () => account as ReturnType<typeof Managed.createManagedAccount>,
  )
  // A provider key or organization of the developer's shell must not decide the result.
  const inherited = Object.entries(process.env).filter(([name]) => name === "KILO_ORG_ID" || /_API_KEY$|^AWS_|^GOOGLE_/.test(name))
  for (const [name] of inherited) delete process.env[name]
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createEmbeddedRoutes(
              {
                database: { path: ":memory:" },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: {
                  directory,
                  project: false,
                  ...(input.config ? { content: JSON.stringify(input.config) } : {}),
                },
              },
              KiloHost.overrides,
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          yield* loadPlugins(context, directory)
          const handler = Context.get(context, HttpRouter.HttpRouter)
            .asHttpEffect()
            .pipe(HttpEffect.toWebHandlerWith(context))
          const client = OpenCode.make({
            baseUrl: "http://kilo.local",
            fetch: Object.assign(
              async (input: string | URL | Request, init?: RequestInit) =>
                handler(input instanceof Request ? input : new Request(input, init)),
              { preconnect: fetch.preconnect },
            ),
          })
          yield* Effect.promise(async () => {
            const listed = async () =>
              (await client.model.list({ location: { directory } })).data.some((model) => model.providerID === "kilo")
            for (let i = 0; i < 200 && !(await listed()); i++) await Bun.sleep(25)
            expect(await listed()).toBe(true)
            await body(client, site, directory)
          })
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Fatal")),
    )
  } finally {
    driver.mockRestore()
    Object.assign(process.env, Object.fromEntries(inherited))
    gateway.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
}

// A retry resolves the model again, so after an in-app switch it carries the identity of that moment.
for (const [name, before, after, bearer] of [
  ["signing out", signedIn, signedOut, "Bearer minted"],
  ["signing in", signedOut, signedIn, "Bearer anonymous"],
] as const)
  test(`${name} during a request does not resend its prompt under the other identity`, async () => {
    await host({ account: before }, async (client, site, directory) => {
      const session = await client.session.create({ title: "Fence", location: { directory }, model: free })
      const failed = Promise.withResolvers<void>()
      site.respond = () => {
        failed.resolve()
        return Response.json({ error: { message: "Try again" } }, { status: 503 })
      }
      await client.session.prompt({ sessionID: session.id, text: "Private prompt" })
      // Switch and republish the catalog, as a sign-in or sign-out does, within the two seconds before the retry.
      await failed.promise
      site.account = after
      await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
      await client.session.wait({ sessionID: session.id })
      expect(site.turns).toEqual([bearer])
      const messages = await client.session.context({ sessionID: session.id })
      expect(JSON.stringify(messages)).toContain("changed while this message was being sent")

      // The next prompt is a new decision by the user and runs as the current identity.
      site.respond = answer
      await client.session.prompt({ sessionID: session.id, text: "New prompt" })
      await client.session.wait({ sessionID: session.id })
      expect(site.turns).toHaveLength(2)
      expect(site.turns[1]).not.toBe(bearer)
    })
  }, 60_000)

test("a configured provider stays the default while signed out of Kilo", async () => {
  const config = {
    providers: {
      byok: {
        name: "Own key",
        package: "@opencode/ai/providers/openai-compatible",
        activation: "enabled",
        settings: { baseURL: "http://127.0.0.1:1/v1", apiKey: "fixture" },
        models: { echo: { name: "Echo" } },
      },
    },
  }
  await host({ account: signedOut, config }, async (client, _site, directory) => {
    expect((await client.model.default({ location: { directory } })).data).toMatchObject({
      providerID: "byok",
      id: "echo",
    })
  })
}, 30_000)
