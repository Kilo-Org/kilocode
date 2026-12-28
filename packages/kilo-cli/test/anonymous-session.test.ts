import type { ManagedAccountController } from "@kilocode/kilo-plugin"
import { OpenCode } from "@opencode/client"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { KiloBranchNameRpc } from "@opencode/schema/kilocode/branch-name"
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { createEmbeddedRoutes } from "@opencode/server/routes"
import { SessionRestart } from "@opencode/core/session/execution/restart"
import { ORGANIZATION_SESSION, UNVERIFIED_SESSION } from "@kilocode/kilo-plugin/gateway/session-scope"
import { Database } from "bun:sqlite"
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
const personal: ManagedStatusSnapshot = { ...signedIn, organizationID: null }
const free = { providerID: "kilo", id: "kilo-auto/free" }

type Site = {
  account: ManagedStatusSnapshot
  /** Who each inference request ran as. CI masks bearer values in its log, so these are words. */
  turns: ("account" | "anonymous" | "unexpected")[]
  respond: () => Response | Promise<Response>
  /** Replaces the read of the stored organization selection. */
  organization?: () => Promise<string | null>
}

const frames = (content: string) => [
  ...[
    { choices: [{ index: 0, delta: { role: "assistant", content } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ].map((frame) => `data: ${JSON.stringify({ id: "fixture", model: free.id, ...frame })}\n\n`),
  "data: [DONE]\n\n",
]

const answer = (content = "ok") =>
  new Response(frames(content).join(""), { headers: { "content-type": "text/event-stream" } })

const ran: Record<string, "account" | "anonymous"> = { "Bearer minted": "account", "Bearer anonymous": "anonymous" }

// The real host, session runner and Gateway plugin; only the account driver and the HTTP peer are controlled.
async function host(
  input: { account: ManagedStatusSnapshot; config?: object; restarted?: ManagedStatusSnapshot; forget?: boolean },
  body: (client: ReturnType<typeof OpenCode.make>, site: Site, directory: string) => Promise<void>,
  // Runs on a second host over the same database, after it resumed the sessions the first one left running.
  after?: (client: ReturnType<typeof OpenCode.make>, site: Site, directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-anonymous-session-"))
  const site: Site = { account: input.account, turns: [], respond: () => answer() }
  const gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/api/v1/models")
        return Response.json({ data: [{ id: free.id, name: "Free", context_length: 200000, isFree: true }] })
      site.turns.push(ran[request.headers.get("authorization") ?? ""] ?? "unexpected")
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
    verifiedOrganization: () => site.organization?.() ?? Promise.resolve(site.account.organizationID),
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
  const inherited = Object.entries(process.env).filter(
    ([name]) => name === "KILO_ORG_ID" || /_API_KEY$|^AWS_|^GOOGLE_/.test(name),
  )
  for (const [name] of inherited) delete process.env[name]
  const start = (run: typeof body, recover: boolean) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createEmbeddedRoutes(
              {
                database: { path: path.join(directory, "sessions.sqlite") },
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
          })
          if (recover) yield* Context.get(context, SessionRestart.Service).resumeSuspendedSessions
          yield* Effect.promise(() => run(client, site, directory))
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Fatal")),
    )
  try {
    await start(body, false)
    if (after) {
      site.account = input.restarted ?? site.account
      if (input.forget) {
        using database = new Database(path.join(directory, "sessions.sqlite"))
        expect(
          database.run("DELETE FROM kv WHERE key LIKE '%:history/%' OR key LIKE '%:organization/%'").changes,
        ).toBeGreaterThan(0)
      }
      await start(after, true)
    }
  } finally {
    driver.mockRestore()
    Object.assign(process.env, Object.fromEntries(inherited))
    gateway.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
}

const text = async (client: ReturnType<typeof OpenCode.make>, sessionID: string) =>
  JSON.stringify(await client.session.context({ sessionID }))

const say = async (client: ReturnType<typeof OpenCode.make>, sessionID: string, text: string) => {
  const turns = async () =>
    (await client.session.context({ sessionID })).filter((message) => message.type === "idle").length
  const before = await turns()
  await client.session.prompt({ sessionID, text })
  await client.session.wait({ sessionID })
  // The end of the turn is stored, so closing the host cannot leave it to be recovered.
  for (let i = 0; i < 400 && (await turns()) <= before; i++) await Bun.sleep(25)
  expect(await turns()).toBeGreaterThan(before)
}

// A retry resolves the model again, so after an in-app switch it carries the identity of that moment.
for (const [name, before, after, bearer, message] of [
  ["signing out", signedIn, signedOut, "account", ORGANIZATION_SESSION],
  ["signing out of a personal account", personal, signedOut, "account", "changed while this message was being sent"],
  ["signing in", signedOut, signedIn, "anonymous", "changed while this message was being sent"],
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
      while (!(await text(client, session.id)).includes('"retry"')) await Bun.sleep(10)
      site.account = after
      await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
      await client.session.wait({ sessionID: session.id })
      expect(site.turns).toEqual([bearer])
      expect(await text(client, session.id)).toContain(message)

      // The refused retry never reached the account, so an anonymous session is still one.
      if (before !== signedOut) return
      site.account = signedOut
      site.respond = () => answer()
      await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
      await say(client, session.id, "Again")
      expect(site.turns).toEqual([bearer, bearer])
    })
  }, 60_000)

test("an organization's session is not sent anonymously by a wake-up, a prompt or a fork", async () => {
  await host({ account: signedIn }, async (client, site, directory) => {
    const session = await client.session.create({ title: "Account", location: { directory }, model: free })
    await say(client, session.id, "Private prompt")
    expect(site.turns).toEqual(["account"])
    site.account = signedOut
    await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })

    // The notice of a finished subagent or shell wakes its session like this.
    await client.session.synthetic({ sessionID: session.id, text: "Background work finished" })
    await client.session.wait({ sessionID: session.id })
    await say(client, session.id, "Continue")
    const fork = await client.session.fork({ sessionID: session.id })
    await say(client, fork.id, "Continue in a fork")
    expect(site.turns).toEqual(["account"])
    expect(await text(client, session.id)).toContain(ORGANIZATION_SESSION)

    const fresh = await client.session.create({ title: "Fresh", location: { directory }, model: free })
    await say(client, fresh.id, "Hello")
    expect(site.turns).toEqual(["account", "anonymous"])

    // Wanting a paid model is the reason to sign in, so an anonymous session continues with the account.
    site.account = signedIn
    await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
    await say(client, fresh.id, "Continue with my account")
    expect(site.turns).toEqual(["account", "anonymous", "account"])
  })
}, 60_000)

test("restart recovery does not resend an organization's prompt after a sign-out", async () => {
  const state = { sessionID: "" }
  await host(
    { account: signedIn, restarted: signedOut },
    async (client, site, directory) => {
      const session = await client.session.create({ title: "Restart", location: { directory }, model: free })
      state.sessionID = session.id
      const sent = Promise.withResolvers<void>()
      site.respond = () => {
        sent.resolve()
        return new Promise<Response>(() => {})
      }
      await client.session.prompt({ sessionID: session.id, text: "Private prompt" })
      await sent.promise
    },
    async (client, site) => {
      site.respond = () => answer()
      // Recovery runs in the background.
      for (let i = 0; i < 200 && !(await text(client, state.sessionID)).includes(ORGANIZATION_SESSION); i++)
        await Bun.sleep(25)
      expect(await text(client, state.sessionID)).toContain(ORGANIZATION_SESSION)
      expect(site.turns).toEqual(["account"])
    },
  )
}, 60_000)

test("recaps and branch names of an organization's session are not generated anonymously", async () => {
  await host({ account: signedIn }, async (client, site, directory) => {
    const session = await client.session.create({ title: "Derived", location: { directory }, model: free })
    await say(client, session.id, "Private prompt")
    const options = { location: { directory } }
    const recap = () => client.rpc(KiloRecapRpc.Definition).generate({ sessionID: session.id }, options)
    const branch = () =>
      client.rpc(KiloBranchNameRpc.Definition).generate({ sessionID: session.id, prompt: "" }, options)
    await recap()
    await branch()
    expect(site.turns).toEqual(["account", "account", "account"])
    site.account = signedOut
    await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, options)
    expect(await recap()).toBeNull()
    expect(await branch()).toEqual({ branch: null })
    expect(site.turns).toEqual(["account", "account", "account"])
  })
}, 60_000)

test("a fork keeps the scope of its source after the source is deleted", async () => {
  await host({ account: signedIn }, async (client, site, directory) => {
    // Before the first answer, so that the fork holds the prompt but no sign of the account.
    const fork = async (title: string) => {
      const session = await client.session.create({ title, location: { directory }, model: free })
      await say(client, session.id, "Private prompt")
      const reply = (await client.session.context({ sessionID: session.id })).find((item) => item.type === "assistant")
      const forked = await client.session.fork({ sessionID: session.id, before: reply!.id })
      await client.session.remove({ sessionID: session.id })
      return forked.id
    }
    const account = await fork("Account")
    site.account = signedOut
    await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
    const anonymous = await fork("Anonymous")
    await say(client, account, "Continue")
    expect(site.turns).toEqual(["account", "anonymous"])
    await say(client, anonymous, "Continue")
    expect(site.turns).toEqual(["account", "anonymous", "anonymous"])
  })
}, 60_000)

// `forget` removes the records after the first host, as for an imported session or one of an earlier version.
for (const [name, respond] of [
  ["answered", () => answer()],
  ["failed", () => Response.json({ error: { message: "Bad request" } }, { status: 400 })],
] as const)
  test(`an unrecorded session with one ${name} request is not sent anonymously`, async () => {
    const state = { sessionID: "" }
    await host(
      { account: signedIn, restarted: signedOut, forget: true },
      async (client, site, directory) => {
        const session = await client.session.create({ title: "Older", location: { directory }, model: free })
        state.sessionID = session.id
        site.respond = respond
        await say(client, session.id, "Private prompt")
      },
      async (client, site) => {
        site.respond = () => answer()
        // A new child must not vouch for its parent.
        const child = await client.session.create({ parentID: state.sessionID, model: free })
        await say(client, child.id, "Child prompt")
        await say(client, state.sessionID, "Continue")
        expect(site.turns).toEqual(["account"])
        expect(await text(client, state.sessionID)).toContain(UNVERIFIED_SESSION)
      },
    )
  }, 60_000)

test("a personal session, its wake-ups and forks continue anonymously after a sign-out", async () => {
  await host({ account: personal }, async (client, site, directory) => {
    const session = await client.session.create({ title: "Personal", location: { directory }, model: free })
    await say(client, session.id, "Hello")
    site.account = signedOut
    await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
    await client.session.synthetic({ sessionID: session.id, text: "Background work finished" })
    await client.session.wait({ sessionID: session.id })
    await say(client, session.id, "Continue")
    const fork = await client.session.fork({ sessionID: session.id })
    await say(client, fork.id, "Continue in a fork")
    expect(site.turns).toEqual(["account", "anonymous", "anonymous", "anonymous"])
  })
}, 60_000)

test("a session belongs to the organization its subagent used", async () => {
  await host({ account: signedIn }, async (client, site, directory) => {
    const parent = await client.session.create({ title: "Parent", location: { directory }, model: free })
    const child = await client.session.create({ parentID: parent.id, model: free })
    await say(client, child.id, "Child prompt")
    site.account = signedOut
    await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
    await say(client, parent.id, "Continue")
    // The report of the child can wake the parent before the sign-out.
    expect(site.turns).not.toContain("anonymous")
    expect(await text(client, parent.id)).toContain(ORGANIZATION_SESSION)
  })
}, 60_000)

test("a new session still works anonymously after a first prompt that was never sent", async () => {
  await host({ account: signedOut }, async (client, site, directory) => {
    const session = await client.session.create({ title: "Retry", location: { directory }, model: free })
    site.account = { state: "pending", organizationID: null }
    await say(client, session.id, "Hello")
    expect(site.turns).toEqual([])
    site.account = signedOut
    await client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })
    await say(client, session.id, "Hello again")
    expect(site.turns).toEqual(["anonymous"])
  })
}, 60_000)

const refresh = (client: ReturnType<typeof OpenCode.make>, directory: string) =>
  client.rpc(KiloGatewayRpc.Definition)["catalog.status"]({}, { location: { directory } })

for (const [name, before, after] of [
  ["signing out", personal, signedOut],
  ["signing in", signedOut, personal],
] as const)
  test(`${name} before the response starts refuses it, and a started response finishes`, async () => {
    await host({ account: before }, async (client, site, directory) => {
      const session = await client.session.create({ title: "Headers", location: { directory }, model: free })
      site.respond = () => {
        site.account = after
        return answer("late answer")
      }
      await say(client, session.id, "Hello")
      expect(await text(client, session.id)).not.toContain("late answer")
      expect(await text(client, session.id)).toContain("changed while this message was being sent")

      site.account = before
      await refresh(client, directory)
      const next = await client.session.create({ title: "Stream", location: { directory }, model: free })
      const started = Promise.withResolvers<void>()
      const finish = Promise.withResolvers<void>()
      site.respond = () => {
        const [first, ...rest] = frames("streamed answer")
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode(first))
              started.resolve()
              await finish.promise
              for (const frame of rest) controller.enqueue(new TextEncoder().encode(frame))
              controller.close()
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      await client.session.prompt({ sessionID: next.id, text: "Hello" })
      await started.promise
      while (!(await text(client, next.id)).includes('"firstToken"')) await Bun.sleep(10)
      site.account = after
      finish.resolve()
      await client.session.wait({ sessionID: next.id })
      expect(await text(client, next.id)).toContain("streamed answer")
    })
  }, 60_000)

test("the report of a new anonymous subagent wakes its parent anonymously", async () => {
  await host({ account: signedOut }, async (client, site, directory) => {
    const parent = await client.session.create({ title: "Parent", location: { directory }, model: free })
    const child = await client.session.create({ parentID: parent.id, model: free })
    await say(client, child.id, "Child prompt")
    for (let i = 0; i < 400 && site.turns.length < 2; i++) await Bun.sleep(25)
    await client.session.wait({ sessionID: parent.id })
    expect(site.turns).toEqual(["anonymous", "anonymous"])
  })
}, 60_000)

test("a new session is not refused after its subagent or first request failed before it was sent", async () => {
  await host({ account: signedOut }, async (client, site, directory) => {
    const parent = await client.session.create({ title: "Parent", location: { directory }, model: free })
    const child = await client.session.create({ parentID: parent.id, model: { providerID: "kilo", id: "missing" } })
    await say(client, child.id, "Child prompt")
    for (let i = 0; i < 400 && site.turns.length < 1; i++) await Bun.sleep(25)
    await client.session.wait({ sessionID: parent.id })
    const sent = site.turns.length
    await say(client, parent.id, "Continue")
    expect(site.turns).toEqual(Array(sent + 1).fill("anonymous"))
  })
}, 60_000)

test("a prompt written under an organization stays with it when it was never sent", async () => {
  await host({ account: signedIn }, async (client, site, directory) => {
    const model = { providerID: "kilo", id: "missing" }
    const session = await client.session.create({ title: "Unsent", location: { directory }, model })
    await say(client, session.id, "Organization prompt")
    expect(site.turns).toEqual([])
    site.account = signedOut
    await refresh(client, directory)
    await client.session.switchModel({ sessionID: session.id, model: free })
    await say(client, session.id, "Continue")
    expect(site.turns).toEqual([])
    expect(await text(client, session.id)).toContain(ORGANIZATION_SESSION)
  })
}, 60_000)

for (const [name, organization] of [
  ["fails", () => Promise.reject(new Error("Store unavailable"))],
  ["hangs", () => new Promise<null>(() => {})],
] as const)
  test(`a prompt is accepted when the organization read ${name}, but does not run anonymously later`, async () => {
    await host({ account: signedIn }, async (client, site, directory) => {
      const session = await client.session.create({ title: "Unresolved", location: { directory }, model: free })
      site.organization = organization
      const started = Date.now()
      await client.session.prompt({ sessionID: session.id, text: "Organization prompt", resume: false })
      expect(Date.now() - started).toBeLessThan(5_000)
      site.organization = undefined
      site.account = signedOut
      await refresh(client, directory)
      await say(client, session.id, "Continue")
      expect(site.turns).toEqual([])
      expect(await text(client, session.id)).toContain(UNVERIFIED_SESSION)

      site.account = personal
      await refresh(client, directory)
      await say(client, session.id, "Continue with my account")
      expect(site.turns).toEqual(["account"])

      // The request of another account does not tell what the first prompt belonged to.
      site.account = signedOut
      await refresh(client, directory)
      await say(client, session.id, "Continue")
      expect(site.turns).toEqual(["account"])
    })
  }, 60_000)

test("a refused subagent does not let its own subagents or forks run anonymously", async () => {
  const state = { sessionID: "", parentID: "" }
  await host(
    { account: signedIn, restarted: signedOut, forget: true },
    async (client, _site, directory) => {
      const parent = await client.session.create({ title: "Parent", location: { directory }, model: free })
      const child = await client.session.create({ parentID: parent.id, model: free })
      state.sessionID = child.id
      state.parentID = parent.id
      await say(client, child.id, "Child prompt")
    },
    async (client, site) => {
      const grandchild = await client.session.create({ parentID: state.sessionID, model: free })
      await say(client, grandchild.id, "Continue")
      const unused = await client.session.create({ parentID: state.sessionID, model: free })
      await say(client, unused.id, "Refused prompt")
      const fork = await client.session.fork({ sessionID: unused.id })
      await say(client, fork.id, "Continue in a fork")
      expect(await text(client, fork.id)).toContain(UNVERIFIED_SESSION)
      // The report of the child wakes the parent, which has no output of its own.
      for (let i = 0; i < 400 && !(await text(client, state.parentID)).includes(UNVERIFIED_SESSION); i++)
        await Bun.sleep(25)
      expect(await text(client, state.parentID)).toContain(UNVERIFIED_SESSION)
      expect(site.turns.filter((turn) => turn === "anonymous")).toEqual([])
    },
  )
}, 60_000)

test("signing out is noticed at the response when the config names an organization", async () => {
  const config = { providers: { kilo: { settings: { kilocodeOrganizationId: signedIn.organizationID } } } }
  await host({ account: signedIn, config }, async (client, site, directory) => {
    const session = await client.session.create({ title: "Headers", location: { directory }, model: free })
    site.respond = () => {
      site.account = signedOut
      return answer("late answer")
    }
    await say(client, session.id, "Hello")
    expect(site.turns).toEqual(["account"])
    expect(await text(client, session.id)).not.toContain("late answer")
  })
}, 60_000)

for (const recorded of [true, false])
  test(`a session with the user's own provider ${recorded ? "can switch" : "needs a record to switch"} to anonymous Kilo`, async () => {
    const own = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => answer() })
    const config = {
      providers: {
        byok: {
          package: "@opencode/ai/providers/openai-compatible",
          activation: "enabled",
          settings: { baseURL: `${own.url.origin}/v1`, apiKey: "fixture" },
          models: { echo: { name: "Echo" } },
        },
      },
    }
    const state = { sessionID: "" }
    try {
      await host(
        { account: signedOut, forget: !recorded, config },
        async (client, _site, directory) => {
          const model = { providerID: "byok", id: "echo" }
          const session = await client.session.create({ title: "Own", location: { directory }, model })
          state.sessionID = session.id
          await say(client, session.id, "Hello")
          expect(await text(client, session.id)).toContain('"succeeded"')
        },
        async (client, site) => {
          await client.session.switchModel({ sessionID: state.sessionID, model: free })
          await say(client, state.sessionID, "Continue")
          expect(site.turns).toEqual(recorded ? ["anonymous"] : [])
          if (!recorded) expect(await text(client, state.sessionID)).toContain(UNVERIFIED_SESSION)
        },
      )
    } finally {
      own.stop(true)
    }
  }, 60_000)

test("nested forks share the organization of their family after a fork in between is deleted", async () => {
  await host({ account: signedOut }, async (client, site, directory) => {
    const root = await client.session.create({ title: "Root", location: { directory }, model: free })
    await say(client, root.id, "Hello")
    const fork = await client.session.fork({ sessionID: root.id })
    const nested = await client.session.fork({ sessionID: fork.id })
    site.account = signedIn
    await refresh(client, directory)
    await say(client, root.id, "Organization prompt")
    site.account = signedOut
    await refresh(client, directory)
    await client.session.remove({ sessionID: fork.id })
    await say(client, nested.id, "Continue")
    expect(site.turns).toEqual(["anonymous", "account"])
    expect(await text(client, nested.id)).toContain(ORGANIZATION_SESSION)
  })
}, 60_000)

test("a session that is deleted and imported again is checked again", async () => {
  await host({ account: signedOut }, async (client, site, directory) => {
    const session = await client.session.create({ title: "Import", location: { directory }, model: free })
    await say(client, session.id, "Hello")
    const data = await client.experimental.session.export({ sessionID: session.id })
    await client.session.remove({ sessionID: session.id })
    await Bun.sleep(100)
    await client.experimental.session.import({ ...data, location: { directory } })
    await say(client, session.id, "Continue")
    expect(site.turns).toEqual(["anonymous"])
    expect(await text(client, session.id)).toContain(UNVERIFIED_SESSION)
  })
}, 60_000)

test("an unrecorded session that only Kilo compacted is not sent anonymously", async () => {
  const own = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => answer() })
  const config = {
    providers: {
      byok: {
        package: "@opencode/ai/providers/openai-compatible",
        activation: "enabled",
        settings: { baseURL: `${own.url.origin}/v1`, apiKey: "fixture" },
        models: { echo: { name: "Echo" } },
      },
    },
  }
  const state = { sessionID: "" }
  try {
    await host(
      { account: signedOut, restarted: signedOut, forget: true, config },
      async (client, site, directory) => {
        const model = { providerID: "byok", id: "echo" }
        const session = await client.session.create({ title: "Older", location: { directory }, model })
        state.sessionID = session.id
        await say(client, session.id, "Private prompt")
        expect(await text(client, session.id)).toContain('"succeeded"')
        site.account = signedIn
        await refresh(client, directory)
        await client.session.switchModel({ sessionID: session.id, model: free })
        site.respond = () => answer("## Objective\nPrivate summary.\n\n## Next Move\n1. Continue.")
        await client.session.compact({ sessionID: session.id })
        await client.session.wait({ sessionID: session.id })
        expect(site.turns).toEqual(["account"])
        site.account = signedOut
      },
      async (client, site) => {
        await say(client, state.sessionID, "Continue")
        expect(site.turns).toEqual(["account"])
        expect(await text(client, state.sessionID)).toContain(UNVERIFIED_SESSION)
      },
    )
  } finally {
    own.stop(true)
  }
}, 60_000)

test("an anonymous session continues after a compaction", async () => {
  await host({ account: signedOut }, async (client, site, directory) => {
    const session = await client.session.create({ title: "Compacted", location: { directory }, model: free })
    await say(client, session.id, "Hello")
    site.respond = () => answer("## Objective\nKeep testing.\n\n## Next Move\n1. Continue.")
    await client.session.compact({ sessionID: session.id })
    await client.session.wait({ sessionID: session.id })
    expect(await client.session.context({ sessionID: session.id })).toContainEqual(
      expect.objectContaining({ type: "compaction", status: "completed" }),
    )
    const sent = site.turns.length
    await say(client, session.id, "Continue")
    expect(site.turns).toEqual(Array(sent + 1).fill("anonymous"))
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
