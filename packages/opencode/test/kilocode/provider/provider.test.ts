import { afterEach, expect, spyOn, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProviderV2 } from "@opencode-ai/core/provider"
import * as AccountMode from "@opencode-ai/core/kilocode/managed-account-mode"
import { HEADER_ORGANIZATIONID } from "@kilocode/kilo-gateway"
import { Effect } from "effect"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Env } from "@/env"
import { resolveScope } from "@/kilocode/provider/catalog"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import { Plugin } from "@/plugin/index"
import { ModelsDev } from "@/provider/models"
import { Provider } from "@/provider/provider"
import fixtures from "../../../../kilo-gateway/test/fixtures/permission-policy-v1.json"
import { disposeAllInstances } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { profilePath } from "../fixture/client-context"

const originalEnv = new Map<string, string | undefined>()

const rememberEnv = (key: string) => {
  if (!originalEnv.has(key)) originalEnv.set(key, process.env[key])
}

const clearEnv = (key: string) =>
  Effect.gen(function* () {
    rememberEnv(key)
    delete process.env[key]
    yield* Env.use.remove(key)
  })

afterEach(async () => {
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
  await disposeAllInstances()
})

const it = testEffect(
  LayerNode.compile(LayerNode.group([Provider.node, Env.node, Plugin.node, Auth.node, Config.node, ModelsDev.node])),
)

test("an explicit organization cannot override a configured gateway scope or model header", () => {
  const org = "fa973648-1258-4037-907a-d99830df96b8"
  const other = "6e968b5b-f622-4739-a93b-37e01b6236dd"
  const provider = {
    options: { baseURL: `https://gateway.kilo.ai/api/v1/organizations/${org}` },
    models: { fixture: { headers: { [HEADER_ORGANIZATIONID.toUpperCase()]: org } } },
  }
  expect(resolveScope({ override: other })).toMatchObject({ kind: "selected", organization: other })
  expect(resolveScope({ env: org, provider, override: org })).toMatchObject({ kind: "selected", organization: org })
  expect(resolveScope({ env: org, provider, override: other })).toMatchObject({
    kind: "unavailable",
    current: org,
    organization: other,
  })
})

it.instance("a locked inference guard verifies the exact legacy credential and organization catalog", () =>
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(AccountMode, "usesManagedKiloAccount").mockReturnValue(false)),
      (mode) => Effect.sync(() => mode.mockRestore()),
    )
    const policy = fixtures.byok_clear.after
    const org = policy.body.organization_id
    const member = "guard-fixture"
    const model = "fixture/locked"
    const catalog = `/api/gateway/v1/organizations/${org}/models`
    const paths: string[] = []
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const url = new URL(req.url)
            paths.push(url.pathname + url.search)
            if (req.headers.get("authorization") !== `Bearer ${member}`) return new Response(null, { status: 401 })
            if (url.pathname + url.search === profilePath)
              return Response.json({
                user: { id: "oauth/locked" },
                hasPersonalAccount: true,
                organizations: [{ id: org, name: "Fixture", role: "member" }],
                clientContext: {
                  status: "available",
                  lockedOrganizationId: org,
                  lockedOrganization: { name: "Fixture", status: "available" },
                  organizations: [{ id: org, managed: true }],
                },
              })
            if (url.pathname === `/api/organizations/${org}/policy/permission`)
              return Response.json(policy.body, { headers: { etag: policy.etag } })
            if (url.pathname === catalog)
              return Response.json({ data: [{ id: model, name: "Locked", context_length: 32000 }] })
            return new Response(null, { status: 404 })
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    for (const key of ["KILO_API_KEY", "KILO_API_URL", "KILO_AI_GATEWAY_URL", "KILO_AUTH_CONTENT", "KILO_ORG_ID"]) {
      yield* clearEnv(key)
    }
    process.env.KILO_API_KEY = member
    process.env.KILO_API_URL = server.url.origin
    process.env.KILO_AI_GATEWAY_URL = `${server.url.origin}/api/gateway/v1`
    process.env.KILO_AUTH_CONTENT = "{}"
    process.env.KILO_ORG_ID = org

    const models = yield* ModelsDev.Service
    expect(yield* models.member()).toMatchObject({ status: "member", models: { [model]: { id: model } } })
    expect(paths).toEqual([profilePath, catalog])

    const check = ManagedInference.check(yield* Auth.Service, yield* Config.Service)
    const verify = ManagedInference.verify(models, model)
    const scope = yield* check({ verify })
    const url = URL.parse(`${server.url.origin}/api/gateway/v1/organizations/${org}`)
    const credential = ManagedInference.kilo(member, org, url)
    expect(yield* check({ credential, scope, verify })).toBe(scope)
    const wrong = yield* check({ credential: ManagedInference.kilo("other-bearer", org, url), scope, verify }).pipe(
      Effect.flip,
    )
    expect(wrong.denial?.reason).toBe("organization_locked")
    const personal = yield* check({ credential: ManagedInference.kilo(member, undefined, url), scope, verify }).pipe(
      Effect.flip,
    )
    expect(personal.reason).toBe("scope")
    expect(paths).toEqual([profilePath, catalog, expect.stringMatching(/\/policy\/permission\?os=/)])
  }),
)

it.instance(
  "getSmallModel returns undefined without kilo credentials when model IDs lack family metadata",
  Effect.gen(function* () {
    for (const key of ["KILO_API_KEY", "KILO_AUTH_CONTENT", "KILO_CONFIG_CONTENT"]) {
      yield* clearEnv(key)
    }
    const model = yield* Provider.use.getSmallModel(ProviderV2.ID.make("test-provider"))
    expect(model).toBeUndefined()
  }),
  {
    config: {
      provider: {
        "test-provider": {
          name: "Test Provider",
          npm: "@ai-sdk/openai-compatible",
          models: {
            "gpt-5-nano": { release_date: "2026-01-01" },
          },
          options: { apiKey: "test-key" },
        },
        kilo: null,
      },
    },
  },
)
