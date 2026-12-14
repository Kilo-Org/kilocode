import { expect, setSystemTime } from "bun:test"
import { KiloErrors } from "@kilocode/gateway-core"
import { ai } from "@opencode/ai/effect"
import { OpenRouter } from "@opencode/ai/providers"
import { LLMClient, RequestExecutor } from "@opencode/ai/route"
import * as ManagedGatewaySend from "@opencode/core/kilocode/managed-gateway-send"
import { ACCOUNT_VERSION_SETTING, Routing } from "@opencode/core/kilocode/managed-gateway-transport"
import { OpenAIChat } from "@opencode/ai/protocols"
import { Location } from "@opencode/core/location"
import { Config } from "@opencode/core/config"
import { ConfigProviderPlugin } from "@opencode/core/config/plugin/provider"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Integration } from "@opencode/core/integration"
import { PluginHost } from "@opencode/core/plugin/host"
import { Model as ModelService } from "@opencode/core/model"
import { ModelResolver } from "@opencode/core/model-resolver"
import { Project } from "@opencode/core/project"
import { Rpc } from "@opencode/core/rpc"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Agent } from "@opencode/schema/agent"
import { Document } from "@opencode/schema/config"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Money } from "@opencode/schema/money"
import { Session } from "@opencode/schema/session"
import { Cause, DateTime, Effect, Exit, Fiber, Layer, Schedule, Stream } from "effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { HttpClientRequest } from "effect/http"
import { Global } from "@opencode/util/global"
import path from "node:path"
import { withEnv } from "../../core/test/fixture/env"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { KiloManagedGatewayPlugin, ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import { orderedManagedMethods, preferBrowserSignIn } from "../src/gateway/managed-helpers"
import { KiloGatewayPolicyPlugin } from "../src/gateway/policy"

const it = testEffect(PluginTestLayer)
const bearer = ["Bearer", "local" + "-managed-fixture"].join(" ")
const storeFixture = {
  id: "fixture/managed",
  name: "Managed",
  context_length: 100_000,
  max_completion_tokens: 4096,
  supported_parameters: ["tools"],
}
const transport = SessionModelTransport.Service.of({
  bind: () => ({ execute: () => Effect.die("WebSocket is not used in this test") }),
  close: () => Effect.void,
  closeAll: Effect.void,
})

function fixture() {
  const state = {
    status: 200,
    version: "version-one",
    // When set before `start`, the driver answers atomic snapshots carrying this billing identity.
    identity: undefined as string | undefined,
    signedIn: true,
    firstStatus: Promise.withResolvers<void>(),
    requests: 0,
    turns: new Array<{
      body: unknown
      task: string | null
      session: string | null
      organization: string | null
      userAgent: string | null
      feature: string | null
      parent: string | null
      project: string | null
      machine: string | null
      mode: string | null
      client: string | null
    }>(),
    respond: () => new Response("ok"),
    beforeCatalog: undefined as (() => Promise<void>) | undefined,
    // Runs first in every driver mint, with the account version the plugin asked for.
    beforeAuthorize: undefined as ((version: string) => void) | undefined,
    reauthorize: false,
    payload: undefined as unknown[] | undefined,
    config: undefined as Document[] | undefined,
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      expect(request.headers.get("authorization")).toBe(bearer)
      if (new URL(request.url).pathname === "/api/v1/chat/completions") {
        state.turns.push({
          body: await request.json(),
          task: request.headers.get("x-kilocode-taskid"),
          session: request.headers.get("x-kilo-session"),
          organization: request.headers.get("x-kilocode-organizationid"),
          userAgent: request.headers.get("user-agent"),
          feature: request.headers.get("x-kilocode-feature"),
          parent: request.headers.get("x-kilocode-parent-taskid"),
          project: request.headers.get("x-kilocode-projectid"),
          machine: request.headers.get("x-kilocode-machineid"),
          mode: request.headers.get("x-kilocode-mode"),
          client: request.headers.get("x-opencode-client"),
        })
        return state.respond()
      }
      expect(new URL(request.url).pathname).toBe("/api/v1/models")
      state.requests++
      await state.beforeCatalog?.()
      return Response.json(
        {
          data: state.payload ?? [
            storeFixture,
            { ...storeFixture, id: "fixture/training", mayTrainOnYourPrompts: true },
          ],
        },
        { status: state.status },
      )
    },
  })
  const baseURL = `${server.url.origin}/api/v1`
  const start = Effect.gen(function* () {
    const host = yield* PluginHost.make(yield* Plugin.Service, "fixture")
    const unexpected = () => {
      throw new Error("Unexpected managed account operation")
    }
    const account: ManagedAccountController = {
      gatewayBase: () => baseURL,
      status: async () => {
        state.firstStatus.resolve()
        return state.signedIn
          ? { state: "signed_in", displayName: "Fixture", version: state.version }
          : { state: "signed_out" }
      },
      ...(state.identity === undefined
        ? {}
        : {
            statusSnapshot: async () => {
              state.firstStatus.resolve()
              return state.signedIn && state.identity !== undefined
                ? {
                    state: "signed_in" as const,
                    displayName: "Fixture",
                    version: state.version,
                    organizationID: null,
                    identity: state.identity,
                  }
                : { state: "signed_out" as const, organizationID: null }
            },
          }),
      authorize: unexpected,
      reconnect: unexpected,
      profile: unexpected,
      balance: unexpected,
      logout: unexpected,
      authorizeGateway: async (version, request) => {
        state.beforeAuthorize?.(version)
        if (state.reauthorize) throw Object.assign(new Error("Missing scope"), { reason: "reauthorize_required" })
        if (version !== state.version || !request.url.startsWith(`${baseURL}/`))
          throw new Error("Unexpected destination")
        request.headers.set("authorization", bearer)
        return { refuse: async () => {} }
      },
    }
    yield* KiloManagedGatewayPlugin.effect(host).pipe(Effect.provideService(ManagedAccount, account))
    const rpc = (yield* Rpc.Service).client(KiloGatewayRpc.Definition)
    if (state.config) {
      const config = yield* Config.Test
      yield* config.setEntries(state.config)
      yield* ConfigProviderPlugin.Plugin.effect(host)
      yield* KiloGatewayPolicyPlugin.effect(host).pipe(Effect.provideService(ManagedAccount, account))
    }
    const modelsReady = rpc.models({}).pipe(
      Effect.flatMap((models) => (models.length > 0 ? Effect.succeed(models) : Effect.fail("catalog loading"))),
      Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 40 }),
    )
    const session = Session.Info.make({
      id: Session.ID.make("ses_managed_gateway_fixture"),
      projectID: Project.ID.global,
      cost: Money.USD.zero,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
      location: Location.Ref.make({ directory: AbsolutePath.make(host.location.directory) }),
    })
    const run = Effect.fnUntraced(function* (picker = storeFixture.id, outbound = storeFixture.id) {
      const models = yield* ModelService.Service
      const published = yield* models.get(Provider.ID.make("kilo"), Model.ID.make(storeFixture.id))
      const requests = yield* SessionModelRequest.Service.pipe(
        Effect.provide(SessionModelRequest.layer),
        Effect.provideService(SessionModelTransport.Service, transport),
        Effect.provideService(Routing, true),
      )
      const model = SessionRunnerModel.resolved(OpenAIChat.route.model({ id: outbound, provider: "kilo" }), {
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        cost: [],
        limit: { context: 10_000, output: 4096 },
        // The stamp the plugin published on the catalog model, as the model resolver hands it to the send.
        settings: { [ACCOUNT_VERSION_SETTING]: published?.settings?.[ACCOUNT_VERSION_SETTING] },
      })
      const prepared = yield* requests.primary({
        session,
        agent: Agent.ID.make("build"),
        system: [],
        messages: [],
        model: {
          ...model,
          ref: Model.Ref.make({ providerID: Provider.ID.make("kilo"), id: Model.ID.make(picker) }),
        },
      })
      return prepared.options.http
    })
    return { rpc, run, modelsReady }
  })
  return { server, state, baseURL, start }
}

it.live("attaches managed credentials after configured request hooks and never exposes them to response hooks", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        const { run, modelsReady } = yield* site.start
        yield* modelsReady
        const hooks = yield* PluginHooks.Service
        const seen: (string | null)[] = []
        let foreign = false
        yield* hooks.register("session", "http.request", (event) =>
          Effect.sync(() => {
            seen.push(event.request.headers.get("authorization"))
            if (foreign) event.request = new Request("http://127.0.0.1:1/api/v1/chat/completions", {
              method: "POST", body: JSON.stringify({ model: storeFixture.id }),
            })
          }),
        )
        yield* hooks.register("session", "http.response", (event) =>
          Effect.sync(() => {
            seen.push(event.request.headers.get("authorization"))
          }),
        )
        const http = yield* run()
        if (!http) throw new Error("No model transport")
        const outgoing = HttpClientRequest.post(site.baseURL + "/chat/completions").pipe(
          HttpClientRequest.bodyText(JSON.stringify({ model: storeFixture.id }), "application/json"),
        )
        const send = () => http(outgoing, () => Effect.die("Managed Gateway must own the fetch"))
        yield* send()
        expect(seen).toEqual([null, null])
        foreign = true
        expect(Exit.isFailure(yield* send().pipe(Effect.exit))).toBe(true)
        expect(site.state.turns).toHaveLength(1)
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("hides training models and sends data_collection deny on managed turns", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      withEnv({ KILO_DATA_COLLECTION: "deny" }, () =>
        Effect.gen(function* () {
          const { run, modelsReady } = yield* site.start
          expect((yield* modelsReady).map((model) => model.id)).toEqual([storeFixture.id])
          const http = yield* run()
          if (!http) throw new Error("No model transport")
          const outbound = HttpClientRequest.post(`${site.baseURL}/chat/completions`).pipe(
            HttpClientRequest.bodyText(JSON.stringify({ model: storeFixture.id, provider: { data_collection: "allow" } }), "application/json"),
          )
          yield* http(outbound, () => Effect.die("Managed Gateway must own the fetch"))
          expect(site.state.turns[0]?.body).toEqual({ model: storeFixture.id, provider: { data_collection: "deny" } })
        }),
      ),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("reports failed discovery and coalesces a managed retry when the next read succeeds", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.status = 503
        const { rpc } = yield* site.start
        expect(Exit.isFailure(yield* rpc.models({}).pipe(Effect.exit))).toBe(true)
        expect(yield* rpc["catalog.status"]({})).toEqual({ failure: { kind: "http", status: 503 } })
        site.state.status = 200
        const previous = site.state.requests
        const results = yield* Effect.all([rpc.models({}), rpc.models({})], { concurrency: 2 })
        expect(results.map((rows) => rows[0]?.id)).toEqual([storeFixture.id, storeFixture.id])
        expect(site.state.requests - previous).toBe(1)
        site.state.version = "version-two"
        expect((yield* rpc.models({}))[0]?.id).toBe(storeFixture.id)
        expect(site.state.requests - previous).toBe(2)
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("refuses a turn prepared under a replaced account version", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        const { run, modelsReady } = yield* site.start
        yield* modelsReady
        // Prepare under version one, then replace the account before the send.
        const http = yield* run()
        if (!http) throw new Error("No model transport")
        site.state.version = "version-two"
        const request = HttpClientRequest.post(site.baseURL + "/chat/completions").pipe(
          HttpClientRequest.bodyText(JSON.stringify({ model: storeFixture.id }), "application/json"),
        )
        const exit = yield* http(request, () => Effect.die("Managed Gateway must own the fetch")).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(site.state.turns).toEqual([])
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

const chat = (site: { readonly baseURL: string }) =>
  HttpClientRequest.post(site.baseURL + "/chat/completions").pipe(
    HttpClientRequest.bodyText(JSON.stringify({ model: storeFixture.id }), "application/json"),
  )

it.live("a store rewrite of the same account and organization keeps the prepared turn and the warm catalog", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.identity = "identity-one"
        const { run, modelsReady } = yield* site.start
        yield* modelsReady
        const models = yield* ModelService.Service
        const published = yield* models.get(Provider.ID.make("kilo"), Model.ID.make(storeFixture.id))
        // The catalog stamps its models with the billing identity, never with the store version.
        expect(published?.settings?.[ACCOUNT_VERSION_SETTING]).toBe("identity-one")
        const http = yield* run()
        if (!http) throw new Error("No model transport")
        // A token refresh, a policy cache write or another window rewrites the store: a new handle, the same identity.
        site.state.version = "version-two"
        const exit = yield* http(chat(site), () => Effect.die("Managed Gateway must own the fetch")).pipe(Effect.exit)
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(site.state.turns).toHaveLength(1)
        expect(site.state.requests).toBe(1)
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("a store rewrite between the catalog read and the mint mints once more under the live version", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.identity = "identity-one"
        const { run, modelsReady } = yield* site.start
        yield* modelsReady
        const http = yield* run()
        if (!http) throw new Error("No model transport")
        const minted: string[] = []
        // The send reads the catalog under version one; the store moves to version two before its mint lands.
        site.state.beforeAuthorize = (version) => {
          minted.push(version)
          if (minted.length === 1) site.state.version = "version-two"
        }
        const exit = yield* http(chat(site), () => Effect.die("Managed Gateway must own the fetch")).pipe(Effect.exit)
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(minted).toEqual(["version-one", "version-two"])
        expect(site.state.turns).toHaveLength(1)
        expect(site.state.requests).toBe(1)
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("an account or organization switch refuses a turn prepared for the previous identity", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.identity = "identity-one"
        const { run, modelsReady } = yield* site.start
        yield* modelsReady
        const http = yield* run()
        if (!http) throw new Error("No model transport")
        site.state.version = "version-two"
        site.state.identity = "identity-two"
        const exit = yield* http(chat(site), () => Effect.die("Managed Gateway must own the fetch")).pipe(Effect.exit)
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("account or organization changed")
        expect(site.state.turns).toEqual([])
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("a stale catalog answers at once, revalidates behind it and outlives a failed refresh", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.identity = "identity-one"
        const { rpc, run, modelsReady } = yield* site.start
        yield* modelsReady
        const loaded = site.state.requests
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        site.state.beforeCatalog = () => {
          entered.resolve()
          return release.promise
        }
        site.state.status = 503
        setSystemTime(Date.now() + 6 * 60_000)
        yield* Effect.gen(function* () {
          const models = yield* rpc.models({}).pipe(Effect.timeout("200 millis"))
          expect(models[0]?.id).toBe(storeFixture.id)
          yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("1 second"))
          release.resolve()
          // The refresh and its one inline retry both meet the 503.
          yield* Effect.gen(function* () {
            while (site.state.requests - loaded < 2) yield* Effect.sleep("10 millis")
          }).pipe(Effect.timeout("1 second"))
          const http = yield* run()
          if (!http) throw new Error("No model transport")
          const exit = yield* http(chat(site), () => Effect.die("Managed Gateway must own the fetch")).pipe(Effect.exit)
          expect(Exit.isSuccess(exit)).toBe(true)
          expect(site.state.turns).toHaveLength(1)
          expect(yield* rpc["catalog.status"]({})).toEqual({ failure: null })
          expect(site.state.requests - loaded).toBe(2)
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              release.resolve()
              setSystemTime()
            }),
          ),
        )
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("a cold catalog load retries one transient Gateway failure before reporting it", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.signedIn = false
        const { rpc } = yield* site.start
        yield* Effect.promise(() => site.state.firstStatus.promise)
        const failures = [503]
        site.state.beforeCatalog = async () => {
          site.state.status = failures.shift() ?? 200
        }
        site.state.signedIn = true
        expect((yield* rpc.models({}))[0]?.id).toBe(storeFixture.id)
        expect(site.state.requests).toBe(2)
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("treats an all-invalid catalog payload as a schema failure and recovers on the next read", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.payload = [{ id: 5 }]
        const { rpc } = yield* site.start
        expect(Exit.isFailure(yield* rpc.models({}).pipe(Effect.exit))).toBe(true)
        expect(yield* rpc["catalog.status"]({})).toEqual({ failure: { kind: "schema" } })
        site.state.payload = undefined
        expect((yield* rpc.models({}))[0]?.id).toBe(storeFixture.id)
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("a profile-only login exposes the catalog sign-in action without calling the Gateway", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      Effect.gen(function* () {
        site.state.reauthorize = true
        const { rpc } = yield* site.start
        expect(yield* rpc["catalog.status"]({})).toEqual({ failure: { kind: "unauthorized" } })
        expect(Exit.isFailure(yield* rpc.models({}).pipe(Effect.exit))).toBe(true)
        expect(site.state.requests).toBe(0)
      }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("validates the actual Gateway target rather than the selected alias", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) => Effect.gen(function* () {
      const { run, modelsReady } = yield* site.start
      yield* modelsReady
      const send = Effect.fnUntraced(function* (picker: string, outbound: string, wire = outbound) {
        const http = yield* run(picker, outbound)
        if (!http) throw new Error("No model transport")
        return yield* http(HttpClientRequest.post(site.baseURL + "/chat/completions").pipe(
          HttpClientRequest.bodyText(JSON.stringify({ model: wire }), "application/json"),
        ), () => Effect.die("Managed Gateway must own the fetch"))
      })
      expect(Exit.isSuccess(yield* send("fixture/alias", storeFixture.id).pipe(Effect.exit))).toBe(true)
      expect(Exit.isFailure(yield* send(storeFixture.id, "fixture/unlisted").pipe(Effect.exit))).toBe(true)
      expect(Exit.isFailure(yield* send(storeFixture.id, storeFixture.id, "fixture/training").pipe(Effect.exit))).toBe(true)
      expect(site.state.turns).toHaveLength(1)
    }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("returns an empty chat catalog, not a schema failure, for a valid non-tool model", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) => Effect.gen(function* () {
      site.state.payload = [{ ...storeFixture, supported_parameters: ["temperature"] }]
      const { rpc } = yield* site.start
      expect(yield* rpc["catalog.status"]({})).toEqual({ failure: null })
      expect(yield* rpc.models({})).toEqual([])
    }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("explicit Kilo resolution awaits discovery without blocking unrelated model reads", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) => Effect.gen(function* () {
      site.state.signedIn = false
      yield* site.start
      yield* Effect.promise(() => site.state.firstStatus.promise)
      const models = yield* ModelService.Service
      expect((yield* models.available()).some((model) => model.providerID === "kilo")).toBe(false)
      expect(site.state.requests).toBe(0)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      site.state.beforeCatalog = () => { entered.resolve(); return release.promise }
      site.state.signedIn = true
      const read = models.get(Provider.ID.make("kilo"), Model.ID.make(storeFixture.id))
      const waiting = yield* Effect.all([read, read], { concurrency: 2 }).pipe(Effect.forkScoped)
      try {
        yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("1 second"))
        expect(yield* models.available().pipe(Effect.timeout("200 millis"))).toEqual(expect.any(Array))
        expect(yield* models.get(Provider.ID.make("other"), Model.ID.make("test")).pipe(Effect.timeout("200 millis"))).toBeUndefined()
      } finally {
        release.resolve()
      }
      expect((yield* Fiber.join(waiting)).map((model) => model?.id)).toEqual([Model.ID.make(storeFixture.id), Model.ID.make(storeFixture.id)])
      expect(site.state.requests).toBe(1)
    }),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("a no-model request waits for cold Kilo when there is no ordinary fallback", () =>
  Effect.acquireUseRelease(Effect.sync(fixture), (site) => Effect.gen(function* () {
    site.state.signedIn = false
    yield* site.start
    yield* Effect.promise(() => site.state.firstStatus.promise)
    const models = yield* ModelService.Service
    yield* models.transform((editor) => {
      for (const model of editor.list()) if (model.providerID !== "kilo") editor.remove(model.providerID, model.id)
    })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    site.state.beforeCatalog = () => { entered.resolve(); return release.promise }
    site.state.signedIn = true
    const reading = yield* Effect.gen(function* () {
      const resolver = yield* ModelResolver.Service
      return yield* resolver.resolve()
    }).pipe(Effect.provide(ModelResolver.layer), Effect.forkScoped({ startImmediately: true }))
    try {
      yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("1 second"))
      expect(yield* models.available().pipe(Effect.timeout("200 millis"))).toEqual([])
    } finally {
      release.resolve()
    }
    expect((yield* Fiber.join(reading))?.ref).toMatchObject({ providerID: "kilo", id: storeFixture.id })
  }), ({ server }) => Effect.sync(() => server.stop(true))),
)

it.live("refuses compressed managed inference without a training restriction and attributes valid turns", () =>
  Effect.acquireUseRelease(Effect.sync(fixture), (site) => withEnv({ KILO_DATA_COLLECTION: "allow", KILO_MACHINE_ID: undefined, KILO_PLATFORM: undefined, KILOCODE_FEATURE: undefined }, () => Effect.gen(function* () {
    const { run, modelsReady } = yield* site.start
    yield* modelsReady
    const directory = (yield* Location.Service).directory
    yield* Effect.promise(() => Bun.$`git init -q && git remote add origin https://github.com/Kilo-Org/fixture-project.git`.cwd(directory))
    const http = yield* run()
    if (!http) throw new Error("No model transport")
    const base = HttpClientRequest.post(site.baseURL + "/chat/completions").pipe(
      HttpClientRequest.setHeader("x-opencode-session-id", "ses_fixture"),
      HttpClientRequest.setHeader("x-opencode-parent-session-id", "ses_parent"),
      HttpClientRequest.setHeader("x-opencode-project", "project_fixture"),
      HttpClientRequest.setHeader("x-opencode-client", "fixture-client"),
      HttpClientRequest.setHeader("x-kilocode-organizationid", "legacy-org"),
    )
    const payload = JSON.stringify({ model: storeFixture.id, kilocodeToken: "legacy-fixture", kilocodeOrganizationId: "legacy-org" })
    const ordinary = () => Effect.die("Managed Gateway must own the fetch")
    const compressed = base.pipe(
      HttpClientRequest.bodyUint8Array(Bun.gzipSync(payload), "application/json"),
      HttpClientRequest.setHeader("content-encoding", "gzip"),
    )
    expect(Exit.isFailure(yield* http(compressed, ordinary).pipe(Effect.exit))).toBe(true)
    expect(site.state.turns).toEqual([])
    yield* http(base.pipe(HttpClientRequest.bodyText(payload, "application/json")), ordinary)
    // Without KILO_MACHINE_ID the machine ID is the telemetry ID persisted in the data directory.
    const data = (yield* Global.Service).data
    const machine = (yield* Effect.promise(() => Bun.file(path.join(data, "telemetry-id")).text())).trim()
    expect(site.state.turns).toEqual([{
      body: { model: storeFixture.id, provider: { data_collection: "allow" } }, task: "ses_fixture", session: "ses_fixture",
      organization: null, userAgent: expect.stringMatching(/^Kilo-Code\/v2\//), feature: "cli",
      parent: "ses_parent", project: "fixture-project", machine, mode: "build", client: null,
    }])
  })), ({ server }) => Effect.sync(() => server.stop(true))),
)

it.live("managed OpenRouter receives terminal Gateway SSE errors instead of an incomplete stream", () =>
  Effect.acquireUseRelease(Effect.sync(fixture), (site) => Effect.gen(function* () {
    const { modelsReady } = yield* site.start
    yield* modelsReady
    const location = yield* Location.Service
    const providerID = Provider.ID.make("kilo")
    const id = Model.ID.make(storeFixture.id)
    const model = OpenRouter.model(id, { baseURL: site.baseURL, apiKey: "managed-fixture-placeholder" })
    const http = ManagedGatewaySend.middleware({
      location, ref: Model.Ref.make({ providerID, id }), outboundModelID: id, accountVersion: site.state.version,
    })
    const llm = LLMClient.layer.pipe(Layer.provide(RequestExecutor.fetchLayer))
    const error = { code: "PAID_MODEL_AUTH_REQUIRED", message: "Fixture model refused" }
    for (const frame of [{ type: "response.failed", response: { error } }, error]) {
      site.state.respond = () => new Response("data: " + JSON.stringify(frame) + "\n\n", {
        headers: { "content-type": "text/event-stream" },
      })
      const failure = yield* ai.stream(ai.request({ model, prompt: "Fixture turn" }), { http }).pipe(
        Stream.runDrain, Effect.flip, Effect.provide(llm),
      )
      // The CLI retry policy reads this exact decision; the generic AI classifier treats an unknown mid-stream code
      // as retryable, so the terminal decision must survive on the wire.
      expect(KiloErrors.parse(failure.reason.body)?.retryable).toBe(false)
    }
    expect(site.state.turns).toHaveLength(2)
  }), ({ server }) => Effect.sync(() => server.stop(true))),
)

it.live("managed OpenRouter receives the typed Gateway error for an HTTP failure", () =>
  Effect.acquireUseRelease(Effect.sync(fixture), (site) => Effect.gen(function* () {
    const { modelsReady } = yield* site.start
    yield* modelsReady
    const location = yield* Location.Service
    const providerID = Provider.ID.make("kilo")
    const id = Model.ID.make(storeFixture.id)
    const model = OpenRouter.model(id, { baseURL: site.baseURL, apiKey: "managed-fixture-placeholder" })
    const http = ManagedGatewaySend.middleware({
      location, ref: Model.Ref.make({ providerID, id }), outboundModelID: id, accountVersion: site.state.version,
    })
    const llm = LLMClient.layer.pipe(Layer.provide(RequestExecutor.fetchLayer))
    site.state.respond = () => new Response(
      JSON.stringify({ error: { code: KiloErrors.CODES.INSUFFICIENT_CREDITS, message: "Fixture credits" } }),
      { status: 402, headers: { "content-type": "application/json" } },
    )
    const failure = yield* ai.stream(ai.request({ model, prompt: "Fixture turn" }), { http }).pipe(
      Stream.runDrain, Effect.flip, Effect.provide(llm),
    )
    expect(failure.reason.http?.status).toBe(402)
    const parsed = KiloErrors.parse(failure.reason.body, 402)
    expect(parsed?.code).toBe(KiloErrors.CODES.INSUFFICIENT_CREDITS)
    expect(parsed?.retryable).toBe(false)
  }), ({ server }) => Effect.sync(() => server.stop(true))),
)

it.live("hides a configured alias to a training model and repairs the rejected default", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      withEnv({ KILO_DATA_COLLECTION: "deny" }, () =>
        Effect.gen(function* () {
          const kilo = Provider.ID.make("kilo")
          site.state.config = [
            new Document({
              type: "document",
              info: new KiloConfigPolicy.Info({
                hide_prompt_training_models: true,
                model: { providerID: kilo, model: Model.ID.make("fixture/alias") },
                providers: {
                  kilo: {
                    models: {
                      "fixture/training": {},
                      "fixture/alias": { modelID: Model.ID.make("fixture/training") },
                    },
                  },
                },
              }),
            }),
          ]
          const { modelsReady, rpc } = yield* site.start
          yield* modelsReady
          const models = yield* ModelService.Service
          expect(yield* models.get(kilo, Model.ID.make("fixture/training"))).toBeUndefined()
          expect(yield* models.get(kilo, Model.ID.make("fixture/alias"))).toBeUndefined()
          expect(
            (yield* models.available()).filter((model) => model.providerID === kilo).map((model) => model.id),
          ).toEqual([Model.ID.make(storeFixture.id)])
          const selected = yield* models.default()
          expect(`${selected?.providerID}/${selected?.id}`).toBe(`kilo/${storeFixture.id}`)

          // A new account's catalog can change the decision for the same alias without a config change.
          site.state.version = "version-two"
          site.state.payload = [storeFixture, { ...storeFixture, id: "fixture/training", mayTrainOnYourPrompts: false }]
          yield* rpc.models({})
          expect((yield* models.default())?.id).toBe(Model.ID.make("fixture/alias"))

          site.state.version = "version-three"
          site.state.payload = undefined
          yield* rpc.models({})
          expect((yield* models.all()).some((model) => model.id === "fixture/alias")).toBe(false)
          expect((yield* models.default())?.id).toBe(Model.ID.make(storeFixture.id))
        }),
      ),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("filters image aliases by their outbound model and keeps aliases to dual-capability models", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      withEnv({ KILO_DATA_COLLECTION: "deny" }, () =>
        Effect.gen(function* () {
          const kilo = Provider.ID.make("kilo")
          const dual = Model.ID.make("fixture/tools-image")
          const dualAlias = Model.ID.make("fixture/tools-image-alias")
          site.state.payload = [
            storeFixture,
            { ...storeFixture, id: "fixture/training", mayTrainOnYourPrompts: true },
            { id: "fixture/image", name: "Fixture image", context_length: 8192, supported_parameters: ["temperature"], architecture: { output_modalities: ["image"] } },
            {
              ...storeFixture,
              id: dual,
              architecture: { output_modalities: ["text", "image"] },
            },
            {
              id: "fixture/training-image",
              name: "Fixture training image",
              context_length: 8192,
              supported_parameters: ["temperature"],
              mayTrainOnYourPrompts: true,
              architecture: { output_modalities: ["image"] },
            },
          ]
          site.state.config = [
            new Document({
              type: "document",
              info: new KiloConfigPolicy.Info({
                hide_prompt_training_models: true,
                experimental: {
                  image_generate: { model: { providerID: kilo, model: Model.ID.make("fixture/image-alias") } },
                },
                providers: {
                  kilo: {
                    models: {
                      "fixture/image-alias": { modelID: Model.ID.make("fixture/training-image"), type: "image" },
                      [dualAlias]: { modelID: dual, type: "image" },
                    },
                  },
                },
              }),
            }),
          ]
          const { modelsReady } = yield* site.start
          yield* modelsReady
          const models = yield* ModelService.Service
          expect(yield* models.get(kilo, Model.ID.make("fixture/training-image"))).toBeUndefined()
          expect(yield* models.get(kilo, Model.ID.make("fixture/image-alias"))).toBeUndefined()
          expect((yield* models.available(["chat"])).filter((model) => model.providerID === kilo && model.id === dual))
            .toHaveLength(1)
          expect(
            (yield* models.available(["image"]))
              .filter((model) => model.providerID === kilo)
              .map((model) => model.id)
              .sort(),
          ).toEqual([Model.ID.make("fixture/image"), dualAlias])
        }),
      ),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("does not poll a failing catalog from the privacy policy while idle", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      withEnv({ KILO_DATA_COLLECTION: "deny" }, () =>
        Effect.gen(function* () {
          site.state.config = [
            new Document({
              type: "document",
              info: new KiloConfigPolicy.Info({ hide_prompt_training_models: true }),
            }),
          ]
          const { rpc, modelsReady } = yield* site.start
          yield* modelsReady
          // The account changes and the next read meets a persistent 503. Nothing else is happening from here on.
          site.state.status = 503
          site.state.version = "version-two"
          expect(Exit.isFailure(yield* rpc.models({}).pipe(Effect.exit))).toBe(true)
          const settled = site.state.requests
          yield* Effect.sleep("250 millis")
          const idle = site.state.requests
          yield* Effect.sleep("250 millis")
          expect(idle - settled).toBe(0)
          expect(site.state.requests - idle).toBe(0)
        }),
      ),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("orders Browser Sign-In before Device Authorization in a local desktop environment", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      withEnv({ SSH_CONNECTION: undefined, SSH_CLIENT: undefined, SSH_TTY: undefined, DISPLAY: ":0" }, () =>
        Effect.gen(function* () {
          expect(preferBrowserSignIn("darwin", {})).toBe(true)
          expect(preferBrowserSignIn("win32", {})).toBe(true)
          expect(preferBrowserSignIn("linux", { DISPLAY: ":0" })).toBe(true)
          expect(preferBrowserSignIn("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(true)
          expect(preferBrowserSignIn("linux", {})).toBe(false)
          expect(preferBrowserSignIn("darwin", { SSH_CONNECTION: "1.2.3.4 1 5.6.7.8 22" })).toBe(false)
          expect(preferBrowserSignIn("darwin", { SSH_CLIENT: "1.2.3.4 1 22" })).toBe(false)
          expect(preferBrowserSignIn("darwin", { SSH_TTY: "/dev/pts/0" })).toBe(false)
          expect(preferBrowserSignIn("linux", { DISPLAY: ":0", SSH_CONNECTION: "1.2.3.4 1 5.6.7.8 22" })).toBe(false)
          expect(orderedManagedMethods("loopback", "device", "darwin", {})).toEqual(["loopback", "device"])
          expect(orderedManagedMethods("loopback", "device", "linux", {})).toEqual(["device", "loopback"])

          yield* site.start
          const integrations = yield* Integration.Service
          expect(
            (yield* integrations.get(Integration.ID.make("kilo")))?.methods.flatMap((method) =>
              method.type === "oauth" ? [method.id] : [],
            ),
          ).toEqual([Integration.MethodID.make("loopback"), Integration.MethodID.make("device")])
        }),
      ),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)

it.live("orders Device Authorization before Browser Sign-In over SSH", () =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (site) =>
      withEnv({ SSH_CONNECTION: "1.2.3.4 12345 5.6.7.8 22", SSH_CLIENT: undefined, SSH_TTY: undefined, DISPLAY: ":0" }, () =>

        Effect.gen(function* () {
          yield* site.start
          const integrations = yield* Integration.Service
          expect(
            (yield* integrations.get(Integration.ID.make("kilo")))?.methods.flatMap((method) =>
              method.type === "oauth" ? [method.id] : [],
            ),
          ).toEqual([Integration.MethodID.make("device"), Integration.MethodID.make("loopback")])
        }),
      ),
    ({ server }) => Effect.sync(() => server.stop(true)),
  ),
)
