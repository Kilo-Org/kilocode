import { expect } from "bun:test"
import * as ManagedGatewaySend from "@opencode/core/kilocode/managed-gateway-send"
import { ACCOUNT_VERSION_SETTING } from "@opencode/core/kilocode/managed-gateway-transport"
import { Config } from "@opencode/core/config"
import { Model as ModelService } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { Rpc } from "@opencode/core/rpc"
import { AbsolutePath } from "@opencode/core/schema"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { Document, Info } from "@opencode/schema/config"
import { Effect, Exit, Schema, type Layer, type Scope } from "effect"
import { withEnv } from "../../core/test/fixture/env"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { ACCOUNT_CHANGED, managedCatalogSnapshot, type ManagedStatusSnapshot } from "../src/gateway/managed-helpers"
import { ORGANIZATION_SESSION } from "../src/gateway/session-scope"
import { KiloManagedGatewayPlugin, ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"

const it = testEffect(PluginTestLayer)
const kilo = Provider.ID.make("kilo")
const personal = { KILO_ORG_ID: undefined }
const signedOut: ManagedStatusSnapshot = { state: "signed_out", version: null, organizationID: null }
const signedIn: ManagedStatusSnapshot = {
  state: "signed_in",
  displayName: "Fixture",
  version: "version-one",
  identity: "identity-one",
  organizationID: "00000000-0000-4000-8000-000000000001",
}
const row = (id: string, isFree: boolean) => ({ id, name: id, context_length: 1000, isFree })

function fixture() {
  const state = {
    status: signedOut as ManagedStatusSnapshot,
    // Runs after each status read is answered, so a test can change the account between two reads.
    afterStatus: undefined as (() => void) | undefined,
    // Holds the anonymous catalog response.
    gate: undefined as Promise<void> | undefined,
    organizationRequired: false,
    catalogs: new Array<string | null>(),
    turns: new Array<{ authorization: string | null; feature: string | null; leaked: string[] }>(),
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const authorization = request.headers.get("authorization")
      if (new URL(request.url).pathname === "/api/v1/models") {
        state.catalogs.push(authorization)
        if (authorization === "Bearer anonymous") await state.gate
        return Response.json({
          data: [
            row("vendor/paid", false),
            row("vendor/free", true),
            row("kilo-auto/free", true),
            {
              ...row("vendor/image", false),
              supported_parameters: ["temperature"],
              architecture: { input_modalities: ["text"], output_modalities: ["image"] },
            },
          ],
        })
      }
      state.turns.push({
        authorization,
        feature: request.headers.get("x-kilocode-feature"),
        leaked: [...request.headers].filter(([, value]) => value.includes("configured-")).map(([name]) => name),
      })
      return Response.json(
        { error: { code: "PAID_MODEL_AUTH_REQUIRED", message: "Sign in" }, error_type: "paid_model_auth_required" },
        { status: 401 },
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
      organizationRequired: () => state.organizationRequired,
      status: unexpected,
      statusSnapshot: async () => {
        const status = state.status
        state.afterStatus?.()
        return status
      },
      // The anonymous scope has no personal account to verify, so nothing may ask the issuer about one.
      organizations: unexpected,
      authorize: unexpected,
      reconnect: unexpected,
      profile: unexpected,
      balance: unexpected,
      logout: async () => {
        state.status = signedOut
      },
      authorizeGateway: async (_version, request) => {
        request.headers.set("authorization", "Bearer minted")
        return { refuse: async () => {} }
      },
    }
    yield* KiloManagedGatewayPlugin.effect(host).pipe(Effect.provideService(ManagedAccount, account))
    const rpc = (yield* Rpc.Service).client(KiloGatewayRpc.Definition)
    const models = yield* ModelService.Service
    const send = Effect.fnUntraced(function* (
      id: string,
      url = `${baseURL}/chat/completions`,
      headers: Record<string, string> = {},
    ) {
      const published = yield* models.get(kilo, Model.ID.make("kilo-auto/free"))
      const stamp = published?.settings?.[ACCOUNT_VERSION_SETTING]
      return (model = id) =>
        ManagedGatewaySend.send(
          {
            location: host.location,
            ref: Model.Ref.make({ providerID: kilo, id: Model.ID.make(model) }),
            outboundModelID: model,
            accountVersion: typeof stamp === "string" ? stamp : undefined,
          },
          new Request(url, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-opencode-session-id": "ses_anonymous_fixture",
              "x-api-key": "configured-secret",
              cookie: "session=configured-secret",
              "proxy-authorization": "Basic configured-secret",
              ...headers,
              "api-key": "configured-secret",
              "x-auth-token": "configured-secret",
              "openai-organization": "configured-org",
            },
            body: JSON.stringify({ model }),
          }),
        )
    })
    return { rpc, models, send, account, host }
  })
  return { server, state, start }
}

const scenario = (
  name: string,
  env: Record<string, string | undefined>,
  run: (
    site: ReturnType<typeof fixture>,
  ) => Effect.Effect<void, unknown, Layer.Success<typeof PluginTestLayer> | Scope.Scope>,
) =>
  it.live(name, () =>
    Effect.acquireUseRelease(
      Effect.sync(fixture),
      (site) => withEnv({ ...personal, ...env }, () => run(site)),
      ({ server }) => Effect.sync(() => server.stop(true)),
    ),
  )

scenario("lists paid models while signed out and starts on the free router", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, models } = yield* site.start
    expect((yield* rpc.models({})).map((model) => [model.id, model.isFree])).toEqual([
      ["kilo-auto/free", true],
      ["vendor/free", true],
      ["vendor/paid", false],
    ])
    expect(site.state.catalogs).toEqual(["Bearer anonymous"])
    expect(yield* models.default()).toMatchObject({ providerID: kilo, id: "kilo-auto/free" })
    expect((yield* models.available()).map((model) => String(model.id))).toContain("vendor/paid")
  }),
)

scenario("a paid model answers with the sign-in error, sent with the public key only", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    const response = yield* (yield* send("vendor/paid"))()
    expect(response.status).toBe(401)
    expect(yield* response.json).toMatchObject({
      error: {
        code: "PAID_MODEL_AUTH_REQUIRED",
        message: expect.stringContaining("You need to sign in to use this model"),
      },
    })
    expect(site.state.turns).toEqual([{ authorization: "Bearer anonymous", feature: expect.any(String), leaked: [] }])
  }),
)

scenario("refuses an anonymous turn after an account signs in", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    const turn = yield* send("kilo-auto/free")
    site.state.status = signedIn
    const exit = yield* turn().pipe(Effect.exit)
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain(ACCOUNT_CHANGED)
    expect(site.state.turns).toEqual([])
  }),
)

scenario("refuses an anonymous turn when an account signs in between the catalog read and the send", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    const turn = yield* send("kilo-auto/free")
    // The catalog read still sees the sign-out; only the read right before the send sees the account.
    site.state.afterStatus = () => {
      site.state.status = signedIn
    }
    const exit = yield* turn().pipe(Effect.exit)
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain(ACCOUNT_CHANGED)
    expect(site.state.turns).toEqual([])
  }),
)

scenario("never sends an anonymous turn outside the Gateway", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    for (const url of ["http://127.0.0.1:1/api/v1/chat/completions", `${site.server.url.origin}/api/v10/chat`]) {
      const exit = yield* (yield* send("kilo-auto/free", url))().pipe(Effect.exit)
      expect(Exit.isFailure(exit) && String(exit.cause)).toContain("unexpected endpoint")
    }
    expect(site.state.turns).toEqual([])
  }),
)

scenario("signing out replaces the account catalog with the public one", {}, (site) =>
  Effect.gen(function* () {
    site.state.status = signedIn
    const { rpc, models, send } = yield* site.start
    yield* rpc.models({})
    const turn = yield* send("kilo-auto/free")
    // Signing out returns, and the account's models are gone, while the public catalog is still loading.
    const gate = Promise.withResolvers<void>()
    site.state.gate = gate.promise
    yield* rpc["auth.logout"]({})
    expect((yield* models.all()).filter((model) => model.providerID === kilo)).toEqual([])
    gate.resolve()
    expect((yield* rpc.models({})).map((model) => model.id)).toContain("vendor/paid")
    expect(site.state.catalogs).toEqual(["Bearer minted", "Bearer anonymous"])
    // A turn prepared for the account is not downgraded to an anonymous one.
    const exit = yield* turn().pipe(Effect.exit)
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain(ACCOUNT_CHANGED)
    expect(site.state.turns).toEqual([])
  }),
)

for (const status of [
  { state: "signed_out", organizationID: null },
  { state: "pending", organizationID: null },
  { state: "failed", reason: "revocation_pending", organizationID: null },
] satisfies ManagedStatusSnapshot[])
  scenario(`does not fall back to anonymous for an unconfirmed ${status.state} account`, {}, (site) =>
    Effect.gen(function* () {
      site.state.status = status
      const { rpc } = yield* site.start
      expect(yield* rpc.models({})).toEqual([])
      expect(site.state.catalogs).toEqual([])
    }),
  )

const organization = "00000000-0000-4000-8000-000000000002"
const expectSignIn = Effect.fnUntraced(function* (site: ReturnType<typeof fixture>) {
  const { rpc } = yield* site.start
  expect(yield* rpc.models({}).pipe(Effect.flip)).toMatchObject({
    message: "Sign in to Kilo to use the configured organization.",
  })
  expect(yield* rpc["catalog.status"]({})).toEqual({ failure: { kind: "unauthenticated" } })
  expect(site.state.catalogs).toEqual([])
  return rpc
})

scenario("asks to sign in when KILO_ORG_ID selects an organization", { KILO_ORG_ID: organization }, (site) =>
  expectSignIn(site),
)

scenario("asks to sign in while the account driver requires an organization, and only until it stops", {}, (site) =>
  Effect.gen(function* () {
    site.state.organizationRequired = true
    const rpc = yield* expectSignIn(site)
    site.state.organizationRequired = false
    expect(yield* rpc.models({})).toHaveLength(3)
  }),
)

for (const [name, kilo] of Object.entries({
  "an organization setting": { settings: { kilocodeOrganizationId: organization } },
  "an organization URL": { settings: { baseURL: `https://api.kilo.ai/api/organizations/${organization}` } },
  "a v1 organization URL": { settings: { baseURL: `https://api.kilo.ai/api/v1/organizations/${organization}` } },
  "a Gateway organization URL": {
    settings: { baseURL: `https://api.kilo.ai/api/gateway/v1/organizations/${organization}` },
  },
  "a malformed organization URL": { settings: { baseURL: "https://api.kilo.ai/api/organizations/%" } },
  "a provider header": { headers: { "X-KiloCode-OrganizationId": organization } },
  "a model header": { models: { "vendor/free": { headers: { "x-kilocode-organizationid": organization } } } },
}))
  scenario(`asks to sign in when ${name} selects an organization`, {}, (site) =>
    Effect.gen(function* () {
      const config = yield* Config.Test
      yield* config.setEntries([
        new Document({ type: "document", info: Schema.decodeUnknownSync(Info)({ providers: { kilo } }) }),
      ])
      yield* expectSignIn(site)
    }),
  )

scenario("a project can reset the organization of the global config", {}, (site) =>
  Effect.gen(function* () {
    const config = yield* Config.Test
    yield* config.setEntries(
      [organization, null].map(
        (kilocodeOrganizationId) =>
          new Document({
            type: "document",
            info: Schema.decodeUnknownSync(Info)({ providers: { kilo: { settings: { kilocodeOrganizationId } } } }),
          }),
      ),
    )
    const { rpc } = yield* site.start
    expect(yield* rpc.models({})).toHaveLength(3)
  }),
)

scenario("work with the user's own provider belongs to the organization too", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    const hooks = yield* PluginHooks.Service
    const own = (sessionID: string) =>
      hooks.trigger("session", "model.request", {
        sessionID: Session.ID.make(sessionID),
        agent: Agent.ID.make("code"),
        model: Model.Ref.make({ providerID: Provider.ID.make("byok"), id: Model.ID.make("echo") }),
        kind: "primary",
        baseURL: undefined,
        headers: {},
      })
    const turn = Effect.fnUntraced(function* (sessionID: string) {
      const headers = { "x-opencode-session-id": sessionID }
      return yield* (yield* send("kilo-auto/free", undefined, headers))().pipe(Effect.exit)
    })
    yield* own("ses_before")
    site.state.status = signedIn
    yield* own("ses_organization")
    site.state.status = signedOut
    yield* rpc.models({})
    const refused = yield* turn("ses_organization")
    expect(Exit.isFailure(refused) && String(refused.cause)).toContain(ORGANIZATION_SESSION)
    expect(Exit.isSuccess(yield* turn("ses_before"))).toBe(true)
    expect(site.state.turns).toHaveLength(1)
  }),
)

scenario("image generation needs an account", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, host, models } = yield* site.start
    yield* rpc.models({})
    expect(yield* rpc["models.images"]({})).toEqual([])
    const stamp = (yield* models.get(kilo, Model.ID.make("kilo-auto/free")))?.settings?.[ACCOUNT_VERSION_SETTING]
    const exit = yield* ManagedGatewaySend.send(
      {
        location: host.location,
        ref: Model.Ref.make({ providerID: kilo, id: Model.ID.make("kilo-auto/free") }),
        outboundModelID: "kilo-auto/free",
        media: "image",
        accountVersion: String(stamp),
      },
      new Request(`${site.server.url.origin}/api/v1/chat/completions`, { method: "POST", body: "{}" }),
    ).pipe(Effect.exit)
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain("Sign in to Kilo to generate images")
    expect(site.state.turns).toEqual([])
    site.state.status = signedIn
    yield* rpc.models({})
    expect((yield* rpc["models.images"]({})).map((model) => model.id)).toEqual(["vendor/image"])
  }),
)

scenario("refuses an anonymous turn that a model or variant binds to an organization", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    const base = `${site.server.url.origin}/api/v1`
    for (const turn of [
      yield* send("kilo-auto/free", `${base}/organizations/${organization}/chat/completions`),
      yield* send("kilo-auto/free", `${base}/chat/completions`, { "x-kilocode-organizationid": organization }),
    ]) {
      const exit = yield* turn().pipe(Effect.exit)
      expect(Exit.isFailure(exit) && String(exit.cause)).toContain("Sign in to Kilo to use the configured organization")
    }
    expect(site.state.turns).toEqual([])
  }),
)

scenario("requests outside an execution follow the live account", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    yield* (yield* send("kilo-auto/free"))()
    site.state.status = signedIn
    yield* rpc.models({})
    yield* (yield* send("kilo-auto/free"))()
    expect(site.state.turns.map((turn) => turn.authorization)).toEqual(["Bearer anonymous", "Bearer minted"])
  }),
)

scenario("signing out drops the account catalog in every Location", {}, (site) =>
  Effect.gen(function* () {
    site.state.status = signedIn
    const { rpc, account, host } = yield* site.start
    yield* rpc.models({})
    const other = { ...host.location, directory: AbsolutePath.make("/fixture/other") }
    yield* KiloManagedGatewayPlugin.effect({
      ...host,
      location: other,
      rpc: Object.assign(() => host.rpc(KiloGatewayRpc.Definition), {
        register: () => Effect.succeed({ events: { emit: () => Effect.void } }),
      }) as unknown as typeof host.rpc,
    }).pipe(Effect.provideService(ManagedAccount, account))
    for (let i = 0; i < 100 && !managedCatalogSnapshot(other); i++) yield* Effect.sleep("10 millis")
    expect(managedCatalogSnapshot(other)?.version).toBe("version-one")
    yield* rpc["auth.logout"]({})
    expect(managedCatalogSnapshot(other)).toBeUndefined()
  }),
)
