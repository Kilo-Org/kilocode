import { expect } from "bun:test"
import * as ManagedGatewaySend from "@opencode/core/kilocode/managed-gateway-send"
import { ACCOUNT_VERSION_SETTING } from "@opencode/core/kilocode/managed-gateway-transport"
import { Model as ModelService } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { Rpc } from "@opencode/core/rpc"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Effect, Exit, type Layer, type Scope } from "effect"
import { withEnv } from "../../core/test/fixture/env"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { ACCOUNT_CHANGED, type ManagedStatusSnapshot } from "../src/gateway/managed-helpers"
import { KiloManagedGatewayPlugin, ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"

const it = testEffect(PluginTestLayer)
const kilo = Provider.ID.make("kilo")
const personal = { KILO_ORG_ID: undefined, KILO_ORGANIZATION_SCOPE: undefined, KILO_ORGANIZATION_ID: undefined }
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
    catalogs: new Array<string | null>(),
    turns: new Array<{ authorization: string | null; organization: string | null; key: string | null }>(),
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const authorization = request.headers.get("authorization")
      if (new URL(request.url).pathname === "/api/v1/models") {
        state.catalogs.push(authorization)
        return Response.json({
          data: [row("vendor/paid", false), row("vendor/free", true), row("kilo-auto/free", true)],
        })
      }
      state.turns.push({
        authorization,
        organization: request.headers.get("x-kilocode-organizationid"),
        key: request.headers.get("x-api-key"),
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
      status: unexpected,
      statusSnapshot: async () => state.status,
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
    const send = Effect.fnUntraced(function* (id: string, url = `${baseURL}/chat/completions`) {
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
              "x-api-key": "configured-secret",
              "x-kilocode-organizationid": "configured-org",
            },
            body: JSON.stringify({ model }),
          }),
        )
    })
    return { rpc, models, send }
  })
  return { server, state, start }
}

const scenario = (
  name: string,
  env: Record<string, string | undefined>,
  run: (site: ReturnType<typeof fixture>) => Effect.Effect<void, unknown, Layer.Success<typeof PluginTestLayer> | Scope.Scope>,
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
    expect(site.state.turns).toEqual([{ authorization: "Bearer anonymous", organization: null, key: null }])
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

scenario("never sends an anonymous turn outside the Gateway", {}, (site) =>
  Effect.gen(function* () {
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    const exit = yield* (yield* send("kilo-auto/free", "http://127.0.0.1:1/api/v1/chat/completions"))().pipe(
      Effect.exit,
    )
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain("unexpected endpoint")
  }),
)

scenario("signing out replaces the account catalog with the public one", {}, (site) =>
  Effect.gen(function* () {
    site.state.status = signedIn
    const { rpc, send } = yield* site.start
    yield* rpc.models({})
    const turn = yield* send("kilo-auto/free")
    yield* rpc["auth.logout"]({})
    expect((yield* rpc.models({})).map((model) => model.id)).toContain("vendor/paid")
    expect(site.state.catalogs).toEqual(["Bearer minted", "Bearer anonymous"])
    // A turn prepared for the account is not downgraded to an anonymous one.
    expect(Exit.isFailure(yield* turn().pipe(Effect.exit))).toBe(true)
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
for (const env of [
  { KILO_ORG_ID: organization },
  { KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: organization },
])
  scenario(`asks to sign in when ${Object.keys(env)[0]} selects an organization`, env, (site) =>
    Effect.gen(function* () {
      const { rpc } = yield* site.start
      expect(yield* rpc.models({}).pipe(Effect.flip)).toMatchObject({
        message: "Sign in to Kilo to use the configured organization.",
      })
      expect(yield* rpc["catalog.status"]({})).toEqual({ failure: { kind: "unauthenticated" } })
      expect(site.state.catalogs).toEqual([])
    }),
  )

scenario("a window on the personal account stays anonymous", {
  KILO_ORGANIZATION_SCOPE: "window",
  KILO_ORGANIZATION_ID: "personal",
}, (site) =>
  Effect.gen(function* () {
    const { rpc } = yield* site.start
    expect(yield* rpc.models({})).toHaveLength(3)
  }),
)
