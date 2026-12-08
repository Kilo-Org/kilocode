import { describe, expect } from "bun:test"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { Rpc } from "@opencode/core/rpc"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Session } from "@opencode/schema/session"
import { Effect, Stream } from "effect"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { KiloGatewayAccounts } from "../src/gateway/accounts"
import { KiloManagedGatewayPlugin, ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import {
  KiloOrganizationPolicyPlugin,
  evaluate,
  organizationPolicySnapshot,
  statements,
} from "../src/gateway/organization-policy"
import { KiloPermissionPolicy } from "@kilocode/gateway-core"

const it = testEffect(PluginTestLayer)
const orgA = "11111111-1111-4111-8111-111111111111"
const orgB = "22222222-2222-4222-8222-222222222222"
const model = {
  id: "fixture/managed",
  name: "Managed",
  context_length: 100_000,
  max_completion_tokens: 4096,
  supported_parameters: ["tools"],
}

function fixture() {
  const state = {
    version: "v-personal",
    org: null as string | null,
    locked: false,
    signedIn: true,
    purposes: [] as string[],
    gatewayPaths: [] as string[],
    hits: [] as { path: string; authorization: string | null }[],
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      state.hits.push({ path, authorization: request.headers.get("authorization") })
      if (path === "/api/v1/models") return Response.json({ data: [model] })
      if (path === "/api/auto-routing/custom-routers") return Response.json({ routers: [] })
      if (path === "/v1/eval/plan")
        return Response.json({ baseRouter: "efficient", engineIdentity: "engine-1", repetitions: 1, items: [] })
      return new Response(null, { status: 404 })
    },
  })
  const origin = server.url.origin
  const unexpected = () => {
    throw new Error("Unexpected managed account operation")
  }
  const account: ManagedAccountController = {
    gatewayBase: () => `${origin}/api/v1`,
    managedApiBase: () => origin,
    managedAutoRoutingBase: () => origin,
    managedGatewayBase: () => `${origin}/api/v1`,
    status: async () =>
      state.signedIn
        ? { state: "signed_in", displayName: "Fixture", version: state.version }
        : { state: "signed_out", version: null },
    authorize: unexpected,
    reconnect: unexpected,
    profile: async () => ({ email: "fixture@example.invalid", name: "Fixture", accountVersion: state.version }),
    balance: unexpected,
    logout: async () => {
      state.signedIn = false
      state.org = null
    },
    authorizeGateway: async (version, request) => {
      if (version !== state.version) throw new Error("Unexpected account version")
      request.headers.set("authorization", "Bearer gateway-token")
      return { refuse: async () => {} }
    },
    organization: async () => state.org,
    organizations: async () => ({
      accountVersion: state.version,
      profile: { email: "fixture@example.invalid", name: "Fixture", accountVersion: state.version },
      organizations: [
        { id: orgA, name: "Acme", role: "admin", managed: true },
        { id: orgB, name: "Beta" },
      ],
      selectedOrganizationId: state.org,
      hasPersonalAccount: !state.locked,
      lockedOrganizationId: state.locked ? orgA : null,
      ...(state.locked ? { lockedOrganization: { name: "Acme", status: "available" as const } } : {}),
    }),
    setOrganization: async (org) => {
      if (state.locked && org !== orgA) throw Object.assign(new Error("locked"), { reason: "denied" })
      state.org = org
      state.version = `v-${org ?? "personal"}`
      return { organization: org, accountVersion: state.version }
    },
    policyToken: async () => ({
      access: "policy-token",
      expiresAt: Date.now() + 60_000,
      origin,
      organization: state.org ?? orgA,
      accountVersion: state.version,
    }),
    autoRoutingToken: async (version, purpose) => {
      if (version !== state.version) throw new Error("Unexpected account version")
      state.purposes.push(purpose)
      return { access: `token-${purpose}`, expiresAt: Date.now() + 60_000, accountVersion: version }
    },
    gatewayFetch: async (version, url) => {
      if (version !== state.version) throw new Error("Unexpected account version")
      const path = new URL(url).pathname
      state.gatewayPaths.push(path)
      if (path === "/api/v1/embedding-models")
        return Response.json({
          defaultModel: "embed-1",
          models: [{ id: "embed-1", name: "Embed", dimension: 4, scoreThreshold: 0.1 }],
          aliases: {},
        })
      if (path === "/api/v1/transcription-models") return Response.json({ data: [{ id: "hear-1", name: "Hear" }] })
      return new Response(null, { status: 404 })
    },
  }
  const start = Effect.gen(function* () {
    const host = yield* PluginHost.make(yield* Plugin.Service, "managed-organization")
    yield* KiloManagedGatewayPlugin.effect(host).pipe(Effect.provideService(ManagedAccount, account))
    const rpc = (yield* Rpc.Service).client(KiloGatewayRpc.Definition)
    // Settle the catalog (and with it the synchronous account snapshot the routers read).
    yield* rpc.models({})
    return { rpc, directory: host.location.directory }
  })
  return { server, state, start }
}

function withSite<S extends { readonly server: { stop(force?: boolean): unknown } }, A, E, R>(
  make: () => S,
  use: (site: S) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(Effect.sync(make), use, (site) =>
    Effect.sync(() => {
      site.server.stop(true)
    }),
  )
}

describe("managed organizations", () => {
  it.live("profile and authStatus report the real organizations and selection", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.org = orgA
        site.state.version = `v-${orgA}`
        const { rpc } = yield* site.start
        const profile = yield* rpc.profile({})
        expect(profile).toMatchObject({
          email: "fixture@example.invalid",
          organizationID: orgA,
          hasPersonalAccount: true,
          accountVersion: `v-${orgA}`,
        })
        expect(profile.organizations).toEqual([
          { id: orgA, name: "Acme", role: "admin" },
          { id: orgB, name: "Beta" },
        ])
        expect(yield* rpc.authStatus({})).toMatchObject({ authenticated: true, organizationID: orgA })
      }),
    ),
  )

  it.live("organization.set switches, notifies the account registry and reloads the catalog", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc, directory } = yield* site.start
        const catalogHits = () => site.state.hits.filter((hit) => hit.path === "/api/v1/models").length
        const before = catalogHits()
        let changes = 0
        const unsubscribe = KiloGatewayAccounts.subscribe(directory, () => changes++)
        try {
          yield* rpc["organization.set"]({ organizationID: orgB })
        } finally {
          unsubscribe()
        }
        expect(changes).toBeGreaterThan(0)
        expect(catalogHits()).toBeGreaterThan(before)
        expect(yield* rpc.profile({})).toMatchObject({ organizationID: orgB, accountVersion: `v-${orgB}` })
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgB })
        const found = yield* KiloGatewayAccounts.read(directory)
        expect(found).toMatchObject({ state: "signed_in", account: { organizationID: orgB, key: `v-${orgB}` } })
        // Clearing back to personal works for an unlocked account.
        yield* rpc["organization.set"]({ organizationID: null })
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: null })
      }),
    ),
  )

  it.live("a locked organization refuses personal and another organization through the RPC", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.org = orgA
        site.state.version = `v-${orgA}`
        site.state.locked = true
        const { rpc } = yield* site.start
        const personal = yield* rpc["organization.set"]({ organizationID: null }).pipe(Effect.flip)
        expect(personal).toMatchObject({ type: "failed" })
        const other = yield* rpc["organization.set"]({ organizationID: orgB }).pipe(Effect.flip)
        expect(other).toMatchObject({ type: "failed" })
        expect(site.state.org).toBe(orgA)
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgA })
      }),
    ),
  )

  it.live("models.embeddings and models.transcriptions run over the managed gateway fetch", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc } = yield* site.start
        expect(yield* rpc["models.embeddings"]({})).toMatchObject({ defaultModel: "embed-1" })
        expect(yield* rpc["models.transcriptions"]({})).toEqual([{ id: "hear-1", name: "Hear" }])
        expect(site.state.gatewayPaths).toEqual(["/api/v1/embedding-models", "/api/v1/transcription-models"])
      }),
    ),
  )

  it.live("routers.list mints an API read token and routers.evalPlan a worker eval-plan token", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc } = yield* site.start
        expect(yield* rpc["routers.list"]({})).toEqual({ routers: [] })
        expect(yield* rpc["routers.evalPlan"]({ routerID: "router-1" })).toMatchObject({ engineIdentity: "engine-1" })
        expect(site.state.purposes).toEqual(["read", "evalPlan"])
        const list = site.state.hits.find((hit) => hit.path === "/api/auto-routing/custom-routers")
        const plan = site.state.hits.find((hit) => hit.path === "/v1/eval/plan")
        expect(list?.authorization).toBe("Bearer token-read")
        expect(plan?.authorization).toBe("Bearer token-evalPlan")
        // The eval container config is refused instead of exporting a scoped mint as a static key.
        const refused = yield* rpc["routers.evalConfig"]({ entry: { kind: "gateway", model: "fixture/managed" } }).pipe(
          Effect.flip,
        )
        expect(refused).toMatchObject({ type: "not_available_in_this_mode" })
      }),
    ),
  )

  it.live("the managed account registers with the registry and managed logout wins over the router handlers", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.org = orgA
        site.state.version = `v-${orgA}`
        const { rpc, directory } = yield* site.start
        expect(KiloGatewayAccounts.registered(directory)).toBe(true)
        const found = yield* KiloGatewayAccounts.read(directory)
        expect(found.state).toBe("signed_in")
        if (found.state !== "signed_in") throw new Error("expected a signed-in managed account")
        expect(found.account.key).toBe(`v-${orgA}`)
        expect(found.account.key).not.toContain("token")
        expect(yield* KiloGatewayAccounts.mint(directory, "gateway")).toBe("gateway-token")
        expect(yield* KiloGatewayAccounts.mint(directory, "browser-policy")).toBe("policy-token")
        // `routers.*` handlers carry a legacy logout refusal; the managed handler spread after them wins.
        yield* rpc["auth.logout"]({})
        expect(site.state.signedIn).toBe(false)
        expect(yield* KiloGatewayAccounts.read(directory)).toEqual({ state: "signed_out" })
      }),
    ),
  )
})

const policyDocument = (organizationID: string) => ({
  schema_version: 1,
  organization_id: organizationID,
  revision: 1,
  max_age_seconds: 300,
  managed: true,
  policy: {
    agent_permissions: {
      layers: [{ schema_version: 1, tools: { bash: "deny", webfetch: { rules: [{ pattern: "*", action: "ask" }] } } }],
    },
    client_configuration: { disable_auto_approve: true, disable_telemetry: true },
  },
})

describe("organization permission policy", () => {
  it.live("loads the member policy with the policy token and enforces it at the permission boundary", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const hits: { path: string; authorization: string | null }[] = []
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            hits.push({ path: new URL(request.url).pathname, authorization: request.headers.get("authorization") })
            return Response.json(policyDocument(orgA), { headers: { etag: '"policy-1"' } })
          },
        })
        return { server, hits }
      }),
      ({ server, hits }) =>
        Effect.scoped(
          Effect.gen(function* () {
            const directory = `/tmp/kilo-org-policy-${crypto.randomUUID()}`
            const hooks: ((event: never) => Effect.Effect<void>)[] = []
            const unexpected = () => {
              throw new Error("Unexpected managed account operation")
            }
            const account: ManagedAccountController = {
              gatewayBase: () => `${server.url.origin}/api/v1`,
              status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
              authorize: unexpected,
              reconnect: unexpected,
              profile: unexpected,
              balance: unexpected,
              logout: unexpected,
              authorizeGateway: unexpected,
              organization: async () => orgA,
              policyToken: async () => ({
                access: "policy-read-token",
                expiresAt: Date.now() + 60_000,
                origin: server.url.origin,
                organization: orgA,
                accountVersion: "v-org",
              }),
            }
            const ctx = {
              location: { directory },
              provider: { transform: () => Effect.void, reload: () => Effect.void },
              permission: {
                hook: (_name: string, fn: (event: never) => Effect.Effect<void>) => Effect.sync(() => hooks.push(fn)),
              },
              event: { subscribe: () => Stream.never },
            }
            yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
              Effect.provideService(ManagedAccount, account),
            )
            expect(hits).toEqual([
              { path: `/api/organizations/${orgA}/policy/permission`, authorization: "Bearer policy-read-token" },
            ])
            const snapshot = organizationPolicySnapshot(directory)
            expect(snapshot).toMatchObject({
              state: "active",
              organizationID: orgA,
              flags: { disableAutoApprove: true, disableTelemetry: true, disableClientByok: false },
              unrestricted: false,
            })
            if (snapshot.state !== "active") throw new Error("expected an active policy")
            expect(statements(snapshot.policy)).toEqual([{ action: "tool.use", resource: "bash:*", effect: "deny" }])
            const hook = hooks.at(0)
            if (!hook) throw new Error("expected a permission hook")
            const run = (action: string, resources: string[], effect: "allow" | "ask" | "deny") =>
              Effect.gen(function* () {
                const event = {
                  sessionID: Session.ID.make("ses_org_policy"),
                  action,
                  resources,
                  effect,
                }
                yield* hook(event as never)
                return event
              })
            expect((yield* run("bash", ["git status"], "allow")).effect).toBe("deny")
            expect((yield* run("webfetch", ["example.test"], "allow")).effect).toBe("ask")
            // `disable_auto_approve` turns an otherwise allowed action back into a question.
            expect((yield* run("read", ["/tmp/file"], "allow")).effect).toBe("ask")
          }),
        ),
      ({ server }) => Effect.sync(() => server.stop(true)),
    ),
  )

  it.effect("fails closed while the organization policy is unavailable and leaves personal work alone", () =>
    Effect.sync(() => {
      const event = (effect: "allow" | "ask" | "deny") => ({
        sessionID: Session.ID.make("ses_org_policy_unit"),
        action: "read",
        resources: ["/tmp/file"],
        effect,
      })
      const blocked = event("allow")
      evaluate({ state: "unavailable", organizationID: orgA, accountVersion: "v" }, blocked)
      expect(blocked.effect).toBe("deny")
      const personal = event("allow")
      evaluate({ state: "personal" }, personal)
      expect(personal.effect).toBe("allow")
      const policy = KiloPermissionPolicy.parse(policyDocument(orgA))
      if (!policy) throw new Error("expected the policy document to parse")
      expect(KiloPermissionPolicy.unrestricted(policy)).toBe(true)
    }),
  )
})
