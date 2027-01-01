import { describe, expect, setSystemTime } from "bun:test"
import { Plugin } from "@opencode/core/plugin"
import { accountVersion, lookup } from "@opencode/core/kilocode/managed-gateway-transport"
import { ManagedPolicy } from "@opencode/core/managed-policy"
import { Model } from "@opencode/core/model"
import { PluginHost } from "@opencode/core/plugin/host"
import { Rpc } from "@opencode/core/rpc"
import { Integration } from "@opencode/core/integration"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { KiloOrganizationPolicyRpc } from "@opencode/schema/kilocode/organization-policy"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { Effect, Exit, Fiber, Layer, Option, Queue, Stream } from "effect"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { PermissionSaved } from "@opencode/core/permission/saved"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTable } from "@opencode/core/session/sql"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { location } from "../../core/test/fixture/location"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { KiloGatewayAccounts } from "../src/gateway/accounts"
import { KiloManagedGatewayPlugin, ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import { managedRouterAccount } from "../src/gateway/managed-helpers"
import { GatewayRouters } from "../src/gateway/routers"
import {
  KiloOrganizationPolicyPlugin,
  byokBlocked,
  evaluate,
  flagsOf,
  organizationPolicySnapshot,
  organizationPolicyState,
  publicPolicyState,
  refreshOrganizationPolicy,
  shellKind,
  subscribeOrganizationPolicy,
  statements,
  telemetryAllowed,
  verifyOrganizationMember,
  visibilityFor,
  type OrganizationPolicySnapshot,
} from "../src/gateway/organization-policy"
import { readSessionOrganization, registerSessionOrganization, sessionScope } from "../src/gateway/session-scope"
import { KiloPermissionPolicy } from "@kilocode/gateway-core"

const it = testEffect(PluginTestLayer)

// A real Permission service under the policy plugin's evaluate hook: the approval tests need the actual assert/reply
// path, which the PluginTestLayer permission stub does not model.
const approvalDirectory = "/tmp/kilo-managed-organization-approval"
const permissionIt = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      SessionStore.node,
      PermissionSaved.node,
      Agent.node,
      PluginHooks.node,
      Permission.node,
    ]),
    [
      Location.node.replace(
        Layer.succeed(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make(approvalDirectory) })),
        ),
      ),
    ],
  ),
)
const orgA = "11111111-1111-4111-8111-111111111111"
const orgB = "22222222-2222-4222-8222-222222222222"
const model = {
  id: "fixture/managed",
  name: "Managed",
  context_length: 100_000,
  max_completion_tokens: 4096,
  supported_parameters: ["tools"],
}

function fixture(input?: { auth?: "authorize" | "reconnect"; stepped?: boolean }) {
  const state = {
    version: "v-personal",
    org: null as string | null,
    locked: false,
    rejected: false,
    signedIn: true,
    purposes: [] as string[],
    gatewayPaths: [] as string[],
    gatewayMints: 0,
    revocationPending: false,
    catalogFailure: false,
    policyOrg: undefined as string | undefined,
    expected: undefined as string | undefined,
    detail: undefined as string | undefined,
    refusal: undefined as { reason: string; detail?: string } | undefined,
    challenge: false,
    flows: [] as (string | undefined)[],
    approval: undefined as PromiseWithResolvers<void> | undefined,
    completeEntered: undefined as PromiseWithResolvers<void> | undefined,
    cancelled: [] as (string | undefined)[],
    holdBeforeCommit: undefined as
      | { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }
      | undefined,
    holdAfterCommit: undefined as
      | { committed: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }
      | undefined,
    hits: [] as { path: string; authorization: string | null }[],
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      state.hits.push({ path, authorization: request.headers.get("authorization") })
      if (path === "/api/v1/models")
        return state.catalogFailure ? new Response(null, { status: 500 }) : Response.json({ data: [model] })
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
  const authorization = () => ({
    url: `${origin}/device`,
    instructions: "Approve the fixture sign-in",
    complete: async () => {
      state.signedIn = true
      state.version = input?.auth === "reconnect" ? "v-reconnected" : "v-published"
      return { displayName: "Fixture", accountVersion: state.version }
    },
    cancel: () => {},
  })
  const setOrganization: NonNullable<ManagedAccountController["setOrganization"]> = async (org, signal, expectedVersion) => {
    state.expected = expectedVersion
    if (expectedVersion !== undefined && expectedVersion !== state.version)
      throw Object.assign(new Error("stale"), { reason: "account_mismatch" })
    if (state.detail) throw Object.assign(new Error("refused"), { reason: "denied", detail: state.detail })
    if (state.refusal) throw Object.assign(new Error("refused"), state.refusal)
    if (state.locked && org !== orgA)
      throw Object.assign(new Error("locked"), { reason: "denied", detail: "organization_locked" })
    if (state.holdBeforeCommit) {
      state.holdBeforeCommit.entered.resolve()
      await state.holdBeforeCommit.release.promise
      signal?.throwIfAborted()
    }
    state.org = org
    state.version = `v-${org ?? "personal"}`
    if (state.holdAfterCommit) {
      state.holdAfterCommit.committed.resolve()
      await state.holdAfterCommit.release.promise
    }
    return {
      organization: org,
      accountVersion: state.version,
      ...(state.revocationPending ? { revocationPending: true as const } : {}),
    }
  }
  let pendingSwitch: Promise<{ organization: string | null; accountVersion: string }> | undefined
  const account: ManagedAccountController = {
    gatewayBase: () => `${origin}/api/v1`,
    managedApiBase: () => origin,
    managedAutoRoutingBase: () => origin,
    managedGatewayBase: () => `${origin}/api/v1`,
    status: async () =>
      state.signedIn
        ? { state: "signed_in", displayName: "Fixture", version: state.version }
        : { state: "signed_out", version: null },
    legacyAccountPresent: Effect.succeed(input?.auth === "reconnect"),
    authorize: input ? async () => authorization() : unexpected,
    reconnect: input === undefined ? unexpected : async () => authorization(),
    profile: async () => ({ email: "fixture@example.invalid", name: "Fixture", accountVersion: state.version }),
    balance: unexpected,
    logout: async () => {
      state.signedIn = false
      state.org = null
    },
    authorizeGateway: async (version, request) => {
      if (version !== state.version) throw new Error("Unexpected account version")
      state.gatewayMints++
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
      // The CLI driver reports no personal account for an unavailable (here: rejected) issuer context.
      hasPersonalAccount: !state.locked && !state.rejected,
      lockedOrganizationId: state.locked ? orgA : null,
      ...(state.locked ? { lockedOrganization: { name: "Acme", status: "available" as const } } : {}),
      ...(state.rejected ? { contextStatus: "credential_rejected" as const } : {}),
    }),
    setOrganization,
    // A switch to an SSO organization waits for a device approval; any other switch completes at once.
    ...(input?.stepped === false
      ? {}
      : {
    startOrganization: async (org, expectedVersion, options, signal) => {
      state.flows.push(options?.flow)
      if (!state.challenge) return { status: "completed", result: await setOrganization(org, signal, expectedVersion) }
      state.approval = Promise.withResolvers<void>()
      const approval = state.approval
      pendingSwitch = approval.promise.then(() => setOrganization(org, undefined, expectedVersion))
      return {
        status: "pending",
        attemptID: "attempt-1",
        kind: "device",
        url: `${origin}/device`,
        completeUrl: `${origin}/device#user_code=ABCD-EFGH`,
        code: "ABCD-EFGH",
        expiresAt: Date.now() + 600_000,
      }
    },
    completeOrganization: async (attemptID, signal) => {
      state.completeEntered?.resolve()
      if (attemptID !== "attempt-1" || !pendingSwitch)
        throw Object.assign(new Error("expired"), { reason: "expired" })
      if (!signal) return pendingSwitch
      const { promise, reject } = Promise.withResolvers<never>()
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true })
      return Promise.race([pendingSwitch, promise])
    },
    cancelOrganization: (attemptID) => {
      state.cancelled.push(attemptID)
      pendingSwitch = undefined
    },
        }),
    policyToken: async () => ({
      access: "policy-token",
      expiresAt: Date.now() + 60_000,
      origin,
      organization: state.policyOrg ?? state.org ?? orgA,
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
    // Settle the catalog (and with it the synchronous account snapshot the routers read). A blocked personal
    // account answers with its remedy instead, which still settles the catalog.
    yield* rpc.models({}).pipe(Effect.ignore)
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
  it.live("the first request in a warm worktree uses the organization selected in another location", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { directory } = yield* site.start
        const models = yield* Model.Service
        const ref = Model.Ref.make({ providerID: Provider.ID.make("kilo"), id: Model.ID.make(model.id) })
        const read = models.get(ref.providerID, ref.id)
        expect(accountVersion((yield* read)?.settings)).toBe("v-personal")
        yield* models.available()
        const catalogLoads = () => site.state.hits.filter((hit) => hit.path === "/api/v1/models").length
        const before = catalogLoads()
        yield* site.start.pipe(
          Effect.tap((other) => Effect.sync(() => expect(other.directory).not.toBe(directory))),
          Effect.flatMap(({ rpc }) => rpc["organization.set"]({ organizationID: orgB })),
          Effect.provide(Layer.fresh(PluginTestLayer)),
        )
        // Only the switching location loads its initial and selected catalogs. The worktree stays idle.
        expect(catalogLoads() - before).toBe(2)
        const prepare = lookup({ directory }, ref.providerID)
        if (!prepare) throw new Error("Missing worktree transport")
        // A warm picker hit bypasses explicit discovery in SessionRunnerModel.select.
        const available = yield* models.available()
        const selected = available.find((item) => item.providerID === ref.providerID && item.id === ref.id) ?? (yield* read)
        yield* prepare(
          { ref, outboundModelID: model.id, accountVersion: accountVersion(selected?.settings) },
          new Request(`${site.server.url.origin}/api/v1/chat/completions`, {
            method: "POST",
            body: JSON.stringify({ model: model.id }),
          }),
        )
        expect(accountVersion(selected?.settings)).toBe(`v-${orgB}`)
        expect(catalogLoads() - before).toBe(3)
      }),
    ),
  )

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

  it.live("interrupting organization.set publishes only after a durable commit and never before commit", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc, directory } = yield* site.start
        const catalogHits = () => site.state.hits.filter((hit) => hit.path === "/api/v1/models").length
        const beforePre = catalogHits()
        let changes = 0
        const unsubscribe = KiloGatewayAccounts.subscribe(directory, () => changes++)
        // 1. Interrupting BEFORE durable commit does not publish or reload the catalog.
        const pre = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }
        site.state.holdBeforeCommit = pre
        const preFiber = yield* Effect.forkChild(
          rpc["organization.set"]({ organizationID: orgB, accountVersion: site.state.version }),
        )
        yield* Effect.promise(() => pre.entered.promise)
        yield* Fiber.interrupt(preFiber)
        pre.release.resolve()
        site.state.holdBeforeCommit = undefined
        expect(site.state.org).toBeNull()
        expect(changes).toBe(0)
        expect(catalogHits() - beforePre).toBe(0)

        // 2. Interrupting AFTER durable commit still publishes the account change and reloads the catalog once.
        const beforePost = catalogHits()
        const post = { committed: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }
        site.state.holdAfterCommit = post
        const postFiber = yield* Effect.forkChild(
          rpc["organization.set"]({ organizationID: orgB, accountVersion: site.state.version }),
        )
        yield* Effect.promise(() => post.committed.promise)
        yield* Fiber.interrupt(postFiber)
        post.release.resolve()
        unsubscribe()
        expect(site.state.org).toBe(orgB)
        expect(changes).toBe(1)
        expect(catalogHits() - beforePost).toBe(1)
        const found = yield* KiloGatewayAccounts.read(directory)
        expect(found).toMatchObject({ state: "signed_in", account: { organizationID: orgB, key: `v-${orgB}` } })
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
        expect(personal).toMatchObject({
          type: "failed",
          message: "This account is restricted to its required organization.",
        })
        const other = yield* rpc["organization.set"]({ organizationID: orgB }).pipe(Effect.flip)
        expect(other).toMatchObject({
          type: "failed",
          message: "This account is restricted to its required organization.",
        })
        expect(site.state.org).toBe(orgA)
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgA })
      }),
    ),
  )

  it.live("an allowlisted refusal detail carries its own message and an unknown one does not", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc } = yield* site.start
        site.state.detail = "personal_account_disabled"
        const disabled = yield* rpc["organization.set"]({ organizationID: null }).pipe(Effect.flip)
        expect(disabled).toMatchObject({ type: "failed", message: "Personal account access is disabled." })
        // A detail outside the allowlist never becomes copy; the closed reason's fixed message stays.
        site.state.detail = "issuer said: try later"
        const unknown = yield* rpc["organization.set"]({ organizationID: null }).pipe(Effect.flip)
        expect(unknown).toMatchObject({ type: "failed", message: "The Kilo sign-in was denied." })
        expect(site.state.org).toBeNull()
      }),
    ),
  )

  it.live("a stale account version is rejected without switching the account", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.org = orgA
        site.state.version = `v-${orgA}`
        const { rpc } = yield* site.start
        const stale = yield* rpc["organization.set"]({ organizationID: orgB, accountVersion: "v-stale" }).pipe(
          Effect.flip,
        )
        expect(stale).toMatchObject({ type: "failed", data: { reason: "account_mismatch" } })
        expect(site.state.expected).toBe("v-stale")
        expect(site.state.org).toBe(orgA)
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgA })
        yield* rpc["organization.set"]({ organizationID: orgB, accountVersion: `v-${orgA}` })
        expect(site.state.org).toBe(orgB)
      }),
    ),
  )

  it.live("organization.start completes a switch that needs no approval in one call", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc } = yield* site.start
        expect(yield* rpc["organization.start"]({ organizationID: orgB })).toEqual({ status: "completed" })
        expect(site.state.org).toBe(orgB)
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgB })
      }),
    ),
  )

  it.live("organization.start returns the device challenge; complete commits and publishes the switch", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc, directory } = yield* site.start
        site.state.challenge = true
        let changes = 0
        const unsubscribe = KiloGatewayAccounts.subscribe(directory, () => changes++)
        try {
          const started = yield* rpc["organization.start"]({ organizationID: orgB, flow: "device" })
          expect(site.state.flows).toEqual(["device"])
          expect(started).toMatchObject({
            status: "pending",
            attemptID: "attempt-1",
            kind: "device",
            code: "ABCD-EFGH",
            completeUrl: `${site.server.url.origin}/device#user_code=ABCD-EFGH`,
          })
          // Nothing committed while the approval is pending: the current account stays active.
          expect(site.state.org).toBeNull()
          expect(changes).toBe(0)
          site.state.approval?.resolve()
          expect(yield* rpc["organization.complete"]({ attemptID: "attempt-1" })).toEqual({})
        } finally {
          unsubscribe()
        }
        expect(site.state.org).toBe(orgB)
        expect(changes).toBeGreaterThan(0)
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgB })
      }),
    ),
  )

  it.live("organization.cancel abandons the attempt and a late complete is expired", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc, directory } = yield* site.start
        site.state.challenge = true
        yield* rpc["organization.start"]({ organizationID: orgB })
        expect(yield* rpc["organization.cancel"]({ attemptID: "attempt-1" })).toEqual({})
        expect(site.state.cancelled).toEqual(["attempt-1"])
        // Interrupting organization.complete after commit still publishes the committed change via committedLate.
        let lateChanges = 0
        const unsubscribe = KiloGatewayAccounts.subscribe(directory, () => lateChanges++)
        try {
          const hold = {
            committed: Promise.withResolvers<void>(),
            release: Promise.withResolvers<void>(),
          }
          site.state.holdAfterCommit = hold
          const entered = Promise.withResolvers<void>()
          site.state.completeEntered = entered
          yield* rpc["organization.start"]({ organizationID: orgB })
          const fiber = yield* Effect.forkChild(rpc["organization.complete"]({ attemptID: "attempt-1" }))
          yield* Effect.promise(() => entered.promise)
          site.state.approval?.resolve()
          yield* Effect.promise(() => hold.committed.promise)
          yield* Fiber.interrupt(fiber)
          hold.release.resolve()
          expect(lateChanges).toBeGreaterThan(0)
          expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgB })
        } finally {
          unsubscribe()
          site.state.completeEntered = undefined
        }
        site.state.holdAfterCommit = undefined
        site.state.org = null
        site.state.version = "v-personal"
        yield* rpc["organization.start"]({ organizationID: orgB })
        expect(yield* rpc["organization.cancel"]({ attemptID: "attempt-1" })).toEqual({})
        const late = yield* rpc["organization.complete"]({ attemptID: "attempt-1" }).pipe(Effect.flip)
        expect(late).toMatchObject({ type: "failed", data: { reason: "expired" } })
        expect(late.message.length).toBeGreaterThan(0)
        expect(site.state.org).toBeNull()
      }),
    ),
  )

  it.live("organization.start, complete, and cancel refuse when the controller omits stepped methods", () =>
    withSite(() => fixture({ stepped: false }), (site) =>
      Effect.gen(function* () {
        const { rpc } = yield* site.start
        expect(
          yield* rpc["organization.start"]({ organizationID: orgB }).pipe(Effect.flip),
        ).toMatchObject({ type: "not_available_in_this_mode" })
        expect(
          yield* rpc["organization.complete"]({ attemptID: "attempt-1" }).pipe(Effect.flip),
        ).toMatchObject({ type: "not_available_in_this_mode" })
        expect(
          yield* rpc["organization.cancel"]({ attemptID: "attempt-1" }).pipe(Effect.flip),
        ).toMatchObject({ type: "not_available_in_this_mode" })
      }),
    ),
  )

  it.live("organization switch refusals carry an actionable message and a reason", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc } = yield* site.start
        site.state.refusal = { reason: "unavailable", detail: "browser_unavailable" }
        const browser = yield* rpc["organization.start"]({ organizationID: orgB }).pipe(Effect.flip)
        expect(browser).toMatchObject({
          type: "failed",
          message:
            "Could not open your browser to confirm the organization change. Retry or run `kilo account select-organization <id> --device`.",
          data: { reason: "browser_unavailable" },
        })
        const legacy = yield* rpc["organization.set"]({ organizationID: orgB }).pipe(Effect.flip)
        expect(legacy).toMatchObject({ type: "failed", data: { reason: "browser_unavailable" } })
        for (const reason of ["denied", "expired", "rate_limited", "account_busy", "revocation_pending"]) {
          site.state.refusal = { reason }
          const refused = yield* rpc["organization.start"]({ organizationID: orgB }).pipe(Effect.flip)
          expect(refused).toMatchObject({ type: "failed", data: { reason } })
          expect(refused.message.trim().length).toBeGreaterThan(0)
        }
        site.state.refusal = { reason: "inactive" }
        expect(yield* rpc["organization.start"]({ organizationID: orgB }).pipe(Effect.flip)).toMatchObject({
          type: "unauthorized",
        })
        expect(site.state.org).toBeNull()
      }),
    ),
  )

  it.live("a published legacy reconnect marks its generation, and logout clears it", () =>
    withSite(
      () => fixture({ auth: "reconnect" }),
      (site) =>
        Effect.gen(function* () {
          const { rpc } = yield* site.start
          const integrations = yield* Integration.Service
          const attempt = yield* integrations.oauth.connect({
            integrationID: Integration.ID.make("kilo"),
            methodID: Integration.MethodID.make("device"),
            reconnect: true,
          })
          for (let tick = 0; tick < 200; tick++) {
            const status = yield* integrations.oauth.status({
              integrationID: Integration.ID.make("kilo"),
              attemptID: attempt.attemptID,
            })
            if (status.status !== "pending") break
            yield* Effect.sleep(10)
          }
          expect(yield* rpc.authStatus({})).toMatchObject({
            authenticated: true,
            uts: { state: "signed_in", version: "v-reconnected", reconnected: true },
          })
          yield* rpc["auth.logout"]({})
          const out = yield* rpc.authStatus({})
          expect(out).toMatchObject({ authenticated: false })
          expect(out.uts?.state === "signed_in" ? out.uts.reconnected : undefined).toBeUndefined()
        }),
    ),
  )

  it.live("a normal publish is not marked as a reconnect", () =>
    withSite(
      () => fixture({ auth: "authorize" }),
      (site) =>
        Effect.gen(function* () {
          const { rpc } = yield* site.start
          const integrations = yield* Integration.Service
          const attempt = yield* integrations.oauth.connect({
            integrationID: Integration.ID.make("kilo"),
            methodID: Integration.MethodID.make("device"),
          })
          for (let tick = 0; tick < 200; tick++) {
            const status = yield* integrations.oauth.status({
              integrationID: Integration.ID.make("kilo"),
              attemptID: attempt.attemptID,
            })
            if (status.status !== "pending") break
            yield* Effect.sleep(10)
          }
          const status = yield* rpc.authStatus({})
          expect(status).toMatchObject({ authenticated: true, uts: { state: "signed_in", version: "v-published" } })
          expect(status.uts?.state === "signed_in" ? status.uts.reconnected : undefined).toBeUndefined()
        }),
    ),
  )

  it.live("a committed switch with an unavailable catalog still reports the commit", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.catalogFailure = true
        const { rpc } = yield* site.start
        const settled = yield* rpc["organization.set"]({ organizationID: orgB }).pipe(Effect.flip)
        expect(settled).toMatchObject({ type: "failed", data: { committed: true, accountVersion: `v-${orgB}` } })
        expect(site.state.org).toBe(orgB)
        expect(yield* rpc.authStatus({})).toMatchObject({ organizationID: orgB })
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

  it.live("a locked organization on a fresh personal sign-in fails closed until it is selected", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.locked = true
        const { rpc, directory } = yield* site.start
        // The account is signed in, but nothing personal may run: no catalog fetch, no registry identity,
        // no mint of any purpose, and no router account.
        expect(yield* rpc.authStatus({})).toMatchObject({ authenticated: true, organizationID: null })
        const models = yield* rpc.models({}).pipe(Effect.flip)
        expect(models).toMatchObject({ type: "failed" })
        expect(site.state.hits.filter((hit) => hit.path === "/api/v1/models")).toEqual([])
        expect(yield* KiloGatewayAccounts.read(directory)).toEqual({ state: "signed_out" })
        expect(yield* KiloGatewayAccounts.mint(directory, "gateway")).toBeUndefined()
        expect(yield* KiloGatewayAccounts.mint(directory, "pages")).toBeUndefined()
        expect(site.state.gatewayMints).toBe(0)
        const routers = yield* rpc["routers.list"]({}).pipe(Effect.flip)
        expect(routers).toMatchObject({ type: "unauthorized" })
        // Selecting the locked organization unblocks the account.
        yield* rpc["organization.set"]({ organizationID: orgA })
        expect(yield* KiloGatewayAccounts.read(directory)).toMatchObject({
          state: "signed_in",
          account: { organizationID: orgA },
        })
        expect(yield* rpc.models({})).not.toEqual([])
      }),
    ),
  )

  // #16995: a signed-in account that must select its organization is not a rejected credential.
  it.live("a signed-in locked account without a selection asks for an organization, not a new sign-in", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.locked = true
        const { rpc } = yield* site.start
        const status = yield* rpc["catalog.status"]({})
        expect(status).toEqual({ failure: { kind: "personal_unavailable" } })
        expect(status.failure && KiloGatewayRpc.catalogFailureMessage(status.failure)).toBe(
          "Select an organization to continue - use /teams",
        )
        expect(yield* rpc.models({}).pipe(Effect.flip)).toMatchObject({
          type: "failed",
          message: "Select your organization to use Kilo Gateway.",
          data: { kind: "personal_unavailable" },
        })
      }),
    ),
  )

  it.live("a rejected issuer credential still asks for a new sign-in", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.rejected = true
        const { rpc } = yield* site.start
        const status = yield* rpc["catalog.status"]({})
        expect(status).toEqual({ failure: { kind: "unauthorized" } })
        expect(status.failure && KiloGatewayRpc.catalogFailureMessage(status.failure)).toBe(
          "Credentials rejected - sign in again",
        )
        expect(yield* rpc.models({}).pipe(Effect.flip)).toMatchObject({
          type: "failed",
          message: "Kilo rejected your sign-in. Sign out of Kilo and sign in again.",
        })
      }),
    ),
  )

  it.live("pages never mints, and a mint is bound to the identity the consumer read", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        site.state.org = orgA
        site.state.version = `v-${orgA}`
        const { directory } = yield* site.start
        const expected = { key: `v-${orgA}`, organizationID: orgA }
        site.state.gatewayMints = 0
        // `pages` must never receive (or even mint) a Gateway inference bearer.
        expect(yield* KiloGatewayAccounts.mint(directory, "pages", expected)).toBeUndefined()
        expect(yield* KiloGatewayAccounts.mint(directory, "pages")).toBeUndefined()
        expect(site.state.gatewayMints).toBe(0)
        // A stale expected identity mints nothing.
        expect(
          yield* KiloGatewayAccounts.mint(directory, "gateway", { key: "v-stale", organizationID: orgA }),
        ).toBeUndefined()
        expect(
          yield* KiloGatewayAccounts.mint(directory, "gateway", { key: `v-${orgA}`, organizationID: orgB }),
        ).toBeUndefined()
        expect(site.state.gatewayMints).toBe(0)
        expect(yield* KiloGatewayAccounts.mint(directory, "gateway", expected)).toBe("gateway-token")
        expect(site.state.gatewayMints).toBe(1)
        // A policy token minted for another organization is dropped, never handed to the browser policy.
        site.state.policyOrg = orgB
        expect(yield* KiloGatewayAccounts.mint(directory, "browser-policy", expected)).toBeUndefined()
        site.state.policyOrg = undefined
        expect(yield* KiloGatewayAccounts.mint(directory, "browser-policy", expected)).toBe("policy-token")
      }),
    ),
  )

  it.live("a committed switch with a pending revocation still notifies consumers before surfacing it", () =>
    withSite(fixture, (site) =>
      Effect.gen(function* () {
        const { rpc, directory } = yield* site.start
        site.state.revocationPending = true
        const catalogHits = () => site.state.hits.filter((hit) => hit.path === "/api/v1/models").length
        const before = catalogHits()
        let changes = 0
        const unsubscribe = KiloGatewayAccounts.subscribe(directory, () => changes++)
        const settled = yield* rpc["organization.set"]({ organizationID: orgB }).pipe(Effect.flip)
        unsubscribe()
        // The pending revocation surfaces as a failure, but only after the registry moved and the catalog
        // reloaded for the new organization.
        expect(settled).toMatchObject({ type: "failed", data: { committed: true, accountVersion: `v-${orgB}` } })
        expect(changes).toBeGreaterThan(0)
        expect(catalogHits()).toBeGreaterThan(before)
        expect(site.state.org).toBe(orgB)
        expect(yield* rpc.profile({})).toMatchObject({ organizationID: orgB, accountVersion: `v-${orgB}` })
        expect(yield* KiloGatewayAccounts.read(directory)).toMatchObject({
          state: "signed_in",
          account: { organizationID: orgB, key: `v-${orgB}` },
        })
      }),
    ),
  )
})

const policyDocument = (organizationID: string) => ({
  schema_version: 2,
  organization_id: organizationID,
  revision: 1,
  max_age_seconds: 300,
  managed: true,
  policy: {
    agent_permissions: {
      layers: [{ schema_version: 2, tools: { bash: "deny", webfetch: { rules: [{ pattern: "*", action: "ask" }] } } }],
    },
    client_configuration: { disable_auto_approve: true, disable_telemetry: true },
  },
})

describe("organization permission policy", () => {
  const unexpected = () => {
    throw new Error("Unexpected managed account operation")
  }

  /** A managed controller whose reads a test overrides; every other driver call is a test bug. */
  function controller(overrides: Partial<ManagedAccountController> = {}): ManagedAccountController {
    return {
      gatewayBase: () => "https://gateway.example.invalid/api/v1",
      status: async () => ({ state: "signed_out", version: null }),
      authorize: unexpected,
      reconnect: unexpected,
      profile: unexpected,
      balance: unexpected,
      logout: unexpected,
      authorizeGateway: unexpected,
      ...overrides,
    }
  }

  /** The plugin's stand-in context, recording each registered hook and provider transform. */
  function policyContext(directory: string, options: { rpc?: boolean } = {}) {
    const hooks: ((event: never) => Effect.Effect<void>)[] = []
    const requests: ((event: never) => Effect.Effect<void>)[] = []
    const transforms: ((editor: never) => void)[] = []
    const registrations: {
      definition: unknown
      handlers: Record<string, (input: never) => Effect.Effect<unknown>>
      emitted: { name: string; data: unknown }[]
    }[] = []
    const ctx: Record<string, unknown> = {
      location: { directory },
      provider: {
        transform: (fn: (editor: never) => void) => {
          transforms.push(fn)
          return Effect.void
        },
        reload: () => Effect.void,
      },
      permission: {
        hook: (_name: string, fn: (event: never) => Effect.Effect<void>) => {
          hooks.push(fn)
          return Effect.void
        },
      },
      session: {
        hook: (_name: string, fn: (event: never) => Effect.Effect<void>) => {
          requests.push(fn)
          return Effect.void
        },
      },
      event: { subscribe: () => Stream.never },
    }
    if (options.rpc) {
      ctx.rpc = {
        register: (
          definition: unknown,
          handlers: Record<string, (input: never) => Effect.Effect<unknown>>,
        ) => {
          const registration = { definition, handlers, emitted: [] as { name: string; data: unknown }[] }
          registrations.push(registration)
          return Effect.succeed({
            events: {
              emit: (name: string, data: unknown) => Effect.sync(() => registration.emitted.push({ name, data })),
            },
          })
        },
      }
    }
    return { ctx, hooks, requests, transforms, registrations }
  }

  const read = (effect: "allow" | "ask" | "deny" = "allow") => ({
    sessionID: Session.ID.make("ses_org_policy"),
    action: "read",
    resources: ["/tmp/file"],
    effect,
  })

  const request = (providerID: string) => ({
    sessionID: "ses_org_dispatch",
    agent: "code",
    kind: "primary",
    model: { providerID: Provider.ID.make(providerID), id: Model.ID.make("fixture/model") },
    headers: {},
  })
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
              session: { hook: () => Effect.void },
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
            expect(statements(snapshot.policy)).toEqual([
              { action: "tool.use", resource: "shell:*", effect: "deny" },
              { action: "tool.use", resource: "bash:*", effect: "deny" },
            ])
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
            // The v2 shell tool is the cloud policy's `bash` tool: the real `shell` action is denied too.
            expect((yield* run("shell", ["git status"], "allow")).effect).toBe("deny")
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

  it.effect("denies an approval-requiring action when unattended, and everything once the policy expires", () =>
    Effect.sync(() => {
      const policy = KiloPermissionPolicy.parse(policyDocument(orgA))
      if (!policy) throw new Error("expected the policy document to parse")
      const snapshot = {
        state: "active" as const,
        organizationID: orgA,
        accountVersion: "v-org",
        policy,
        flags: flagsOf(policy),
        unrestricted: false,
        validatedAt: 1_000,
        expiresAt: 301_000,
      }
      type PermissionEffect = "allow" | "ask" | "deny"
      const event = (action: string, resources: string[], extra: { unattended?: [] } = {}) => ({
        sessionID: Session.ID.make("ses_org_policy_unattended"),
        action,
        resources,
        effect: "allow" as PermissionEffect,
        ...extra,
      })
      // `webfetch` asks under this policy; attended it stays a question, unattended nobody can answer it.
      const attended = event("webfetch", ["example.test"])
      evaluate(snapshot, attended, 2_000)
      expect(attended.effect).toBe("ask")
      const unattended = event("webfetch", ["example.test"], { unattended: [] })
      evaluate(snapshot, unattended, 2_000)
      expect(unattended.effect).toBe("deny")
      // Past `max_age_seconds` the verified policy no longer proves anything: even a read is denied.
      const expired = event("read", ["/tmp/file"])
      evaluate(snapshot, expired, 301_000)
      expect(expired.effect).toBe("deny")
    }),
  )

  it.effect("projects statements() to deny everything for valid v2 sections the evaluator does not enforce yet", () =>
    Effect.sync(() => {
      const parsed = (...layers: Record<string, unknown>[]) => {
        const policy = KiloPermissionPolicy.parse({
          schema_version: 2,
          organization_id: orgA,
          revision: 1,
          max_age_seconds: 300,
          managed: true,
          policy: { agent_permissions: { layers: layers.map((layer) => ({ schema_version: 2, ...layer })) } },
        })
        if (!policy) throw new Error("expected the policy document to parse")
        return policy
      }
      const wildcard: ReturnType<typeof statements> = [{ action: "tool.use", resource: "*", effect: "deny" }]
      const toolsOnly = statements(parsed({ tools: { bash: "deny" } }))
      expect(toolsOnly).toEqual([
        { action: "tool.use", resource: "shell:*", effect: "deny" },
        { action: "tool.use", resource: "bash:*", effect: "deny" },
      ])
      expect(ManagedPolicy.decision(toolsOnly, "tool.use", "read:/tmp/file")).toBe("allow")
      for (const section of [
        { shell: { allowed_shells: ["bash"], fallback: "allow", rules: [] } },
        { mcp_tools: { fallback: "allow", rules: [] } },
        { custom_tools: { fallback: "allow", rules: [] } },
      ]) {
        const projected = statements(parsed({ tools: { webfetch: "ask" }, ...section }))
        expect(projected).toEqual(wildcard)
        for (const action of ["shell", "bash", "read", "webfetch"]) {
          expect(ManagedPolicy.decision(projected, "tool.use", `${action}:anything`)).toBe("deny")
        }
      }
      // A single layer with such a section denies the whole policy, matching decide().
      expect(
        statements(
          parsed({ tools: { bash: "deny" } }, { shell: { allowed_shells: ["bash"], fallback: "deny", rules: [] } }),
        ),
      ).toEqual(wildcard)
    }),
  )

  it.live("a transient status failure fails closed and removes every BYOK provider", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = `/tmp/kilo-org-policy-transient-${crypto.randomUUID()}`
        const unexpected = () => {
          throw new Error("Unexpected managed account operation")
        }
        const account: ManagedAccountController = {
          gatewayBase: () => "https://gateway.example.invalid/api/v1",
          status: async () => {
            throw new Error("store briefly unavailable")
          },
          authorize: unexpected,
          reconnect: unexpected,
          profile: unexpected,
          balance: unexpected,
          logout: unexpected,
          authorizeGateway: unexpected,
          organization: async () => orgA,
        }
        let transform: ((editor: never) => void) | undefined
        const ctx = {
          location: { directory },
          provider: {
            transform: (fn: (editor: never) => void) => {
              transform = fn
              return Effect.void
            },
            reload: () => Effect.void,
          },
          permission: { hook: () => Effect.void },
          session: { hook: () => Effect.void },
          event: { subscribe: () => Stream.never },
        }
        yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(Effect.provideService(ManagedAccount, account))
        expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "unavailable" })
        if (!transform) throw new Error("expected a provider transform")
        const removed: string[] = []
        const editor = {
          list: () => [{ provider: { id: "openai" } }, { provider: { id: "kilo" } }, { provider: { id: "ollama" } }],
          remove: (id: string) => removed.push(id),
        }
        transform(editor as never)
        expect(removed).toEqual(["openai", "ollama"])
      }),
    ),
  )

  it.live("settles a concurrent load before the permission hook evaluates, never the previous selection", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = `/tmp/kilo-org-policy-serial-${crypto.randomUUID()}`
        let organization: string | null = orgA
        const hits: string[] = []
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const path = new URL(request.url).pathname
            hits.push(path)
            const id = path.split("/").at(-3) ?? orgA
            return Response.json(policyDocument(id), { headers: { etag: `"${id}-${hits.length}"` } })
          },
        })
        try {
          const account = controller({
            status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
            organization: async () => organization,
            policyToken: async () => ({
              access: "policy-read-token",
              expiresAt: Date.now() + 60_000,
              origin: server.url.origin,
              organization: organization ?? orgA,
              accountVersion: "v-org",
            }),
          })
          const site = policyContext(directory)
          yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
          // Switch the selection and announce it twice, so two loads overlap; the permission hook that follows
          // must await a load settled for the new selection and evaluate its policy.
          organization = orgB
          KiloGatewayAccounts.changed(directory)
          KiloGatewayAccounts.changed(directory)
          const hook = site.hooks.at(0)
          if (!hook) throw new Error("expected a permission hook")
          const event = read()
          yield* hook(event as never)
          const settled = organizationPolicySnapshot(directory)
          expect(settled).toMatchObject({ organizationID: orgB })
          expect(hits.some((path) => path.includes(orgB))).toBe(true)
          expect(event.effect).toBe("ask")
        } finally {
          server.stop(true)
        }
      }),
    ),
  )

  it.live("lifts every restriction only on a certified sign-out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = `/tmp/kilo-org-policy-signout-${crypto.randomUUID()}`
        let status: () => Promise<{ state: "signed_out"; version?: null }> = async () => ({ state: "signed_out" })
        const account = controller({ status: () => status() })
        const site = policyContext(directory)
        yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
          Effect.provideService(ManagedAccount, account),
        )
        const hook = site.hooks.at(0)
        if (!hook) throw new Error("expected a permission hook")
        // A handle exists but its durable read failed (`version` omitted): fail closed, never `personal`.
        yield* hook(read() as never)
        expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "unavailable" })
        const blocked = read()
        yield* hook(blocked as never)
        expect(blocked.effect).toBe("deny")
        // The driver's certified empty store answers `version: null`: the explicit sign-out lifts the policy.
        status = async () => ({ state: "signed_out", version: null })
        yield* hook(read() as never)
        expect(organizationPolicySnapshot(directory)).toEqual({ state: "personal" })
        expect(byokBlocked(organizationPolicySnapshot(directory))).toBe(false)
      }),
    ),
  )

  it.live("rejects a non-Kilo model request while policy forbids BYOK and allows a managed Kilo request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = `/tmp/kilo-org-policy-dispatch-${crypto.randomUUID()}`
        let status: () => Promise<{ state: "signed_out"; version?: null }> = async () => ({ state: "signed_out" })
        const account = controller({ status: () => status() })
        const site = policyContext(directory)
        yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
          Effect.provideService(ManagedAccount, account),
        )
        const hook = site.requests.at(0)
        if (!hook) throw new Error("expected a model request hook")
        // Unverified policy: a BYOK provider request is rejected at dispatch, the Gateway transport passes.
        expect(Exit.isFailure(yield* hook(request("openai") as never).pipe(Effect.exit))).toBe(true)
        yield* hook(request("kilo") as never)
        // A certified sign-out makes the same request legal again.
        status = async () => ({ state: "signed_out", version: null })
        yield* hook(request("openai") as never)
        expect(organizationPolicySnapshot(directory)).toEqual({ state: "personal" })
      }),
    ),
  )

  it.live("rereads the live policy before a non-Kilo request after an out-of-process switch", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = `/tmp/kilo-org-policy-switch-${crypto.randomUUID()}`
        const hits: string[] = []
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const path = new URL(request.url).pathname
            hits.push(path)
            const id = path.split("/").at(-3) ?? orgB
            return Response.json({
              ...policyDocument(id),
              policy: {
                ...policyDocument(id).policy,
                client_configuration: { disable_client_byok: true },
              },
            }, { headers: { etag: '"policy-switch"' } })
          },
        })
        try {
          let organization: string | null = null
          let status: ManagedAccountController["status"] = async () => ({ state: "signed_out", version: null })
          const account = controller({
            status: (signal) => status(signal),
            organization: async () => organization,
            policyToken: async () => ({
              access: "policy-token",
              expiresAt: Date.now() + 60_000,
              origin: server.url.origin,
              organization: organization ?? orgB,
              accountVersion: "v-org",
            }),
          })
          const site = policyContext(directory)
          yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          expect(organizationPolicySnapshot(directory)).toEqual({ state: "personal" })
          const hook = site.requests.at(0)
          if (!hook) throw new Error("expected a model request hook")
          // An out-of-process `kilo account select-organization` writes the store; no in-process event fires. The
          // next non-Kilo request must revalidate instead of trusting the cached personal snapshot.
          organization = orgB
          status = async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" })
          expect(Exit.isFailure(yield* hook(request("openai") as never).pipe(Effect.exit))).toBe(true)
          expect(organizationPolicySnapshot(directory)).toMatchObject({
            state: "active",
            organizationID: orgB,
            flags: { disableClientByok: true },
          })
          expect(hits).toEqual([`/api/organizations/${orgB}/policy/permission`])
          // The managed Kilo transport stays exempt from its own BYOK restriction.
          yield* hook(request("kilo") as never)
        } finally {
          server.stop(true)
        }
      }),
    ),
  )
  it.live("reads status and organization from the atomic snapshot when the driver provides one", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = `/tmp/kilo-org-policy-snapshot-${crypto.randomUUID()}`
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () => Response.json(policyDocument(orgA), { headers: { etag: '"policy-snap"' } }),
        })
        try {
          let snaps = 0
          let statuses = 0
          let orgs = 0
          const account = controller({
            statusSnapshot: async () => {
              snaps++
              return { state: "signed_in", displayName: "Fixture", version: "v-org", organizationID: orgA }
            },
            status: async () => {
              statuses++
              return { state: "signed_out", version: null }
            },
            organization: async () => {
              orgs++
              return null
            },
            policyToken: async () => ({
              access: "policy-read-token",
              expiresAt: Date.now() + 60_000,
              origin: server.url.origin,
              organization: orgA,
              accountVersion: "v-org",
            }),
          })
          yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory).ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          expect(statuses).toBe(0)
          expect(orgs).toBe(0)
          expect(snaps).toBeGreaterThanOrEqual(2)
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
        } finally {
          server.stop(true)
        }
      }),
    ),
  )

  function captureRenewalTimers() {
    const start = Date.now()
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    const pending: { fn: () => void; ms: number }[] = []
    const fakeTimers = new Set<object>()
    setSystemTime(start)
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      if (typeof ms === "number" && ms >= 1_000 && new Error().stack?.includes("organization-policy")) {
        pending.push({ fn, ms })
        const handle = { unref() {} }
        fakeTimers.add(handle)
        return handle as unknown as ReturnType<typeof setTimeout>
      }
      return realSetTimeout(fn, ms)
    }) as typeof setTimeout
    globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      if (typeof id === "object" && id !== null && fakeTimers.has(id)) return
      realClearTimeout(id)
    }) as typeof clearTimeout
    return {
      start,
      pending,
      fireNext() {
        const next = pending.shift()
        expect(next).toBeDefined()
        setSystemTime(Date.now() + next!.ms)
        next!.fn()
        return next!.ms
      },
      [Symbol.dispose]() {
        globalThis.setTimeout = realSetTimeout
        globalThis.clearTimeout = realClearTimeout
        setSystemTime()
      },
    }
  }

  it.live("refreshes a verified policy before expiry without dropping BYOK, keeps valid policy on transient error, and fails closed on 401", () =>
    Effect.scoped(
      Effect.gen(function* () {
        using timers = captureRenewalTimers()
        const directory = `/tmp/kilo-org-policy-refresh-${crypto.randomUUID()}`
        let hits = 0
        let statusAfterThird = 0
        const thirdSettled = Promise.withResolvers<void>()
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch() {
            hits++
            if (hits === 1) return Response.json(policyDocument(orgA), { headers: { etag: '"policy-r1"' } })
            if (hits === 2) return Response.json(policyDocument(orgA), { headers: { etag: '"policy-r1"' } })
            if (hits === 3) return new Response("transient", { status: 500 })
            return new Response("denied", { status: 401 })
          },
        })
        try {
          let reloads = 0
          const ctx = {
            location: { directory },
            provider: {
              transform: () => Effect.void,
              reload: () => Effect.sync(() => reloads++),
            },
            permission: { hook: () => Effect.void },
            session: { hook: () => Effect.void },
            event: { subscribe: () => Stream.never },
          }
          const account = controller({
            status: async () => {
              if (hits === 3 && ++statusAfterThird >= 2) thirdSettled.resolve()
              return { state: "signed_in", displayName: "Fixture", version: "v-org" }
            },
            organization: async () => orgA,
            policyToken: async () => ({
              access: "policy-read-token",
              expiresAt: Date.now() + 600_000,
              origin: server.url.origin,
              organization: orgA,
              accountVersion: "v-org",
            }),
          })
          yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          const initial = organizationPolicySnapshot(directory)
          expect(initial).toMatchObject({ state: "active", organizationID: orgA })
          expect(timers.pending.length).toBe(1)
          const baseline = reloads

          // 1. Pre-expiry renewal advances expiresAt without dropping BYOK or reloading providers.
          const renewed = Promise.withResolvers<OrganizationPolicySnapshot>()
          const unsubRenew = subscribeOrganizationPolicy(directory, (snap) => renewed.resolve(snap))
          timers.fireNext()
          const next = yield* Effect.promise(() => renewed.promise)
          unsubRenew()
          expect(next).toMatchObject({ state: "active", organizationID: orgA })
          if (initial.state !== "active" || next.state !== "active") throw new Error("expected active")
          expect(next.expiresAt!).toBeGreaterThan(initial.expiresAt!)
          expect(reloads).toBe(baseline)
          expect(timers.pending.length).toBe(1)

          // 2. Transient 500 before expiry preserves the still-valid snapshot and rearms a bounded retry timer.
          timers.fireNext()
          yield* Effect.promise(() => thirdSettled.promise)
          yield* refreshOrganizationPolicy(directory)
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
          expect(reloads).toBe(baseline)
          expect(timers.pending.length).toBe(1)

          // 3. Rearmed retry hitting definitive 401 before expiry fails closed immediately and reloads providers.
          const denied = Promise.withResolvers<OrganizationPolicySnapshot>()
          const unsubDenied = subscribeOrganizationPolicy(directory, (snap) => denied.resolve(snap))
          timers.fireNext()
          const blocked = yield* Effect.promise(() => denied.promise)
          unsubDenied()
          expect(blocked).toMatchObject({ state: "unavailable", organizationID: orgA })
          expect(reloads).toBeGreaterThan(baseline)
        } finally {
          server.stop(true)
        }
      }),
    ),
  )

  it.live("keeps a valid policy and rearms retry when pre-expiry renewal mint hits transient account_busy, then fails closed on inactive", () =>
    Effect.scoped(
      Effect.gen(function* () {
        using timers = captureRenewalTimers()
        const directory = `/tmp/kilo-org-policy-revoked-${crypto.randomUUID()}`
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () => Response.json(policyDocument(orgA), { headers: { etag: '"policy-r1"' } }),
        })
        try {
          let mints = 0
          let reloads = 0
          const busyChecked = Promise.withResolvers<void>()
          const ctx = {
            location: { directory },
            provider: { transform: () => Effect.void, reload: () => Effect.sync(() => reloads++) },
            permission: { hook: () => Effect.void },
            session: { hook: () => Effect.void },
            event: { subscribe: () => Stream.never },
          }
          const account = controller({
            status: async () => {
              if (mints === 2) busyChecked.resolve()
              return { state: "signed_in", displayName: "Fixture", version: "v-org" }
            },
            organization: async () => orgA,
            policyToken: async () => {
              mints++
              if (mints === 2) throw Object.assign(new Error("busy"), { reason: "account_busy" })
              if (mints > 2) throw Object.assign(new Error("revoked"), { reason: "inactive" })
              return {
                access: "policy-read-token",
                expiresAt: Date.now() + 600_000,
                origin: server.url.origin,
                organization: orgA,
                accountVersion: "v-org",
              }
            },
          })
          yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
          const baseline = reloads
          // Transient account_busy mint preserves the unexpired snapshot and rearms retry.
          timers.fireNext()
          yield* Effect.promise(() => busyChecked.promise)
          yield* refreshOrganizationPolicy(directory)
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
          expect(reloads).toBe(baseline)
          expect(timers.pending.length).toBe(1)
          // Definitive inactive mint on the rearmed retry fails closed immediately.
          const denied = Promise.withResolvers<OrganizationPolicySnapshot>()
          const unsub = subscribeOrganizationPolicy(directory, (snap) => denied.resolve(snap))
          timers.fireNext()
          const blocked = yield* Effect.promise(() => denied.promise)
          unsub()
          expect(blocked).toMatchObject({ state: "unavailable", organizationID: orgA })
          expect(reloads).toBeGreaterThan(baseline)
        } finally {
          server.stop(true)
        }
      }),
    ),
  )

  it.live("reloads providers when an out-of-band transform ran during expiry before a successful renewal settles", () =>
    Effect.scoped(
      Effect.gen(function* () {
        using timers = captureRenewalTimers()
        const directory = `/tmp/kilo-org-policy-oob-${crypto.randomUUID()}`
        let hits = 0
        const entered = Promise.withResolvers<void>()
        const gate = Promise.withResolvers<void>()
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch() {
            hits++
            if (hits === 1) return Response.json(policyDocument(orgA), { headers: { etag: '"policy-r1"' } })
            entered.resolve()
            await gate.promise
            return Response.json(policyDocument(orgA), { headers: { etag: '"policy-r1"' } })
          },
        })
        try {
          let reloads = 0
          let transform: ((editor: never) => void) | undefined
          const ctx = {
            location: { directory },
            provider: {
              transform: (fn: (editor: never) => void) => {
                transform = fn
                return Effect.void
              },
              reload: () => Effect.sync(() => reloads++),
            },
            permission: { hook: () => Effect.void },
            session: { hook: () => Effect.void },
            event: { subscribe: () => Stream.never },
          }
          const account = controller({
            status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
            organization: async () => orgA,
            policyToken: async () => ({
              access: "policy-read-token",
              expiresAt: Date.now() + 600_000,
              origin: server.url.origin,
              organization: orgA,
              accountVersion: "v-org",
            }),
          })
          yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          const renewed = Promise.withResolvers<OrganizationPolicySnapshot>()
          const unsub = subscribeOrganizationPolicy(directory, (snap) => renewed.resolve(snap))
          timers.fireNext()
          yield* Effect.promise(() => entered.promise)
          // Cross expiry and run an out-of-band provider transform (e.g. catalog refresh) removing BYOK.
          const snap = organizationPolicySnapshot(directory)
          if (snap.state !== "active" || !snap.expiresAt) throw new Error("expected active snapshot")
          setSystemTime(snap.expiresAt + 1_000)
          const removed: string[] = []
          transform?.({
            list: () => [{ provider: { id: "openai" } }, { provider: { id: "kilo" } }],
            remove: (id: string) => removed.push(id),
          } as never)
          expect(removed).toEqual(["openai"])
          const baseline = reloads
          gate.resolve()
          const settled = yield* Effect.promise(() => renewed.promise)
          unsub()
          expect(settled).toMatchObject({ state: "active", organizationID: orgA })
          expect(reloads).toBeGreaterThan(baseline)
        } finally {
          gate.resolve()
          server.stop(true)
        }
      }),
    ),
  )

  it.live("retries once with a fresh mint when a demand load joins an older stale-bearer 401 flight", () =>
    Effect.scoped(
      Effect.gen(function* () {
        using timers = captureRenewalTimers()
        const directory = `/tmp/kilo-org-policy-retry-${crypto.randomUUID()}`
        const entered = Promise.withResolvers<void>()
        const gate = Promise.withResolvers<void>()
        const seen: string[] = []
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            const auth = request.headers.get("authorization") ?? ""
            seen.push(auth)
            if (auth === "Bearer stale-token") {
              entered.resolve()
              await gate.promise
              return new Response("expired", { status: 401 })
            }
            return Response.json(policyDocument(orgA), { headers: { etag: '"policy-r1"' } })
          },
        })
        try {
          let mints = 0
          const ctx = {
            location: { directory },
            provider: { transform: () => Effect.void, reload: () => Effect.void },
            permission: { hook: () => Effect.void },
            session: { hook: () => Effect.void },
            event: { subscribe: () => Stream.never },
          }
          const demandMinted = Promise.withResolvers<void>()
          const freshFlags: (boolean | undefined)[] = []
          const account = controller({
            status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
            organization: async () => orgA,
            policyToken: async (_signal, options) => {
              mints++
              freshFlags.push(options?.fresh)
              if (mints === 3) demandMinted.resolve()
              return {
                access: mints === 2 ? "stale-token" : "fresh-token",
                expiresAt: Date.now() + 600_000,
                origin: server.url.origin,
                organization: orgA,
                accountVersion: "v-org",
              }
            },
          })
          yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          // Fire background renewal with stale-token, then expire snapshot and run foreground demand load.
          timers.fireNext()
          yield* Effect.promise(() => entered.promise)
          const snap = organizationPolicySnapshot(directory)
          if (snap.state !== "active" || !snap.expiresAt) throw new Error("expected active snapshot")
          setSystemTime(snap.expiresAt + 1_000)
          const demand = Effect.runPromise(refreshOrganizationPolicy(directory))
          yield* Effect.promise(() => demandMinted.promise)
          gate.resolve()
          yield* Effect.promise(() => demand)
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
          expect(seen).toContain("Bearer stale-token")
          expect(seen.at(-1)).toBe("Bearer fresh-token")
          expect(freshFlags).toContain(true)
        } finally {
          gate.resolve()
          server.stop(true)
        }
      }),
    ),
  )

  it.live("fails closed when a background 403 policy refusal is followed by a 503 retry failure", () =>
    Effect.scoped(
      Effect.gen(function* () {
        using timers = captureRenewalTimers()
        const directory = `/tmp/kilo-org-policy-403-503-${crypto.randomUUID()}`
        let hits = 0
        const retryEntered = Promise.withResolvers<void>()
        const retryGate = Promise.withResolvers<void>()
        const retrySettled = Promise.withResolvers<void>()
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch() {
            hits++
            if (hits === 1) return Response.json(policyDocument(orgA), { headers: { etag: '"policy-r1"' } })
            if (hits === 2) return new Response("forbidden", { status: 403 })
            retryEntered.resolve()
            await retryGate.promise
            return new Response("overloaded", { status: 503 })
          },
        })
        try {
          let reloads = 0
          let transform: ((editor: never) => void) | undefined
          const ctx = {
            location: { directory },
            provider: {
              transform: (fn: (editor: never) => void) => {
                transform = fn
                return Effect.void
              },
              reload: () => Effect.sync(() => reloads++),
            },
            permission: { hook: () => Effect.void },
            session: { hook: () => Effect.void },
            event: { subscribe: () => Stream.never },
          }
          const account = controller({
            status: async () => {
              if (hits >= 3) retrySettled.resolve()
              return { state: "signed_in", displayName: "Fixture", version: "v-org" }
            },
            organization: async () => orgA,
            policyToken: async (_signal, options) => ({
              access: options?.fresh ? "fresh-retry-token" : "initial-token",
              expiresAt: Date.now() + 600_000,
              origin: server.url.origin,
              organization: orgA,
              accountVersion: "v-org",
            }),
          })
          yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          const baseline = reloads
          timers.fireNext()
          // While the fresh-bearer retry is still pending, guards must already fail closed and remove BYOK.
          yield* Effect.promise(() => retryEntered.promise)
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "unavailable", organizationID: orgA })
          const removedDuringRetry: string[] = []
          transform?.({
            list: () => [{ provider: { id: "openai" } }, { provider: { id: "kilo" } }],
            remove: (id: string) => removedDuringRetry.push(id),
          } as never)
          expect(removedDuringRetry).toEqual(["openai"])
          expect(reloads).toBeGreaterThan(baseline)
          // Completing the retry with 503 keeps the policy unavailable.
          retryGate.resolve()
          yield* Effect.promise(() => retrySettled.promise)
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "unavailable", organizationID: orgA })
        } finally {
          retryGate.resolve()
          server.stop(true)
        }
      }),
    ),
  )

  it.live("publishes to subscribers and reports an unsettled policy as undefined", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = `/tmp/kilo-org-policy-subscribe-${crypto.randomUUID()}`
        expect(organizationPolicyState(directory)).toBeUndefined()
        expect(organizationPolicySnapshot(directory)).toEqual({ state: "personal" })
        const seen: string[] = []
        const unsubscribe = subscribeOrganizationPolicy(directory, (snapshot) => seen.push(snapshot.state))
        yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory).ctx as never).pipe(
          Effect.provideService(ManagedAccount, controller()),
        )
        expect(seen).toEqual(["personal"])
        expect(organizationPolicyState(directory)).toEqual({ state: "personal" })
        unsubscribe()
        yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory).ctx as never).pipe(
          Effect.provideService(
            ManagedAccount,
            controller({
              status: async () => {
                throw new Error("store briefly unavailable")
              },
            }),
          ),
        )
        expect(seen).toEqual(["personal"])
        expect(organizationPolicyState(directory)).toMatchObject({ state: "unavailable" })
      }),
    ),
  )

  permissionIt.live("denies a tool approval prompted under one organization after an out-of-process switch", () =>
    Effect.gen(function* () {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const id = new URL(request.url).pathname.split("/").at(-3) ?? orgA
          if (id === orgB)
            return Response.json(
              {
                ...policyDocument(orgB),
                policy: {
                  ...policyDocument(orgB).policy,
                  agent_permissions: { layers: [{ schema_version: 2, tools: { webfetch: "deny" } }] },
                },
              },
              { headers: { etag: '"policy-b"' } },
            )
          return Response.json(policyDocument(id), { headers: { etag: '"policy-a"' } })
        },
      })
      const sessionID = Session.ID.make("ses_org_approval")
      let organization = orgA
      let status: ManagedAccountController["status"] = async () => ({
        state: "signed_in",
        displayName: "Fixture",
        version: "v-org-a",
      })
      const account = controller({
        status: (signal) => status(signal),
        organization: async () => organization,
        policyToken: async () => ({
          access: "policy-token",
          expiresAt: Date.now() + 60_000,
          origin: server.url.origin,
          organization,
          accountVersion: organization === orgA ? "v-org-a" : "v-org-b",
        }),
      })
      try {
        const site = policyContext(approvalDirectory)
        yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
          Effect.provideService(ManagedAccount, account),
        )
        expect(organizationPolicySnapshot(approvalDirectory)).toMatchObject({ state: "active", organizationID: orgA })
        const evaluate = site.hooks.at(0)
        if (!evaluate) throw new Error("expected a permission evaluate hook")
        yield* (yield* PluginHooks.Service).register("permission", "evaluate", evaluate as never)

        const { db } = yield* Database.Service
        yield* db
          .insert(ProjectTable)
          .values({ id: Project.ID.global, worktree: AbsolutePath.make("/tmp"), sandboxes: [] })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        yield* db
          .insert(SessionTable)
          .values({
            id: sessionID,
            project_id: Project.ID.global,
            slug: "test",
            directory: "/tmp",
            title: "test",
            version: "test",
            agent: Agent.ID.make("test"),
          })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)

        const agents = yield* Agent.Service
        yield* agents.transform((editor) =>
          editor.update(Agent.ID.make("test"), (agent) => {
            agent.permissions = []
          }),
        )

        const permission = yield* Permission.Service
        const id = Permission.ID.create("per_org_approval")
        const pending = yield* permission
          .assert({ id, sessionID, action: "webfetch", resources: ["example.test"] })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && !(yield* permission.get(id)); attempt++) yield* Effect.sleep(10)
        expect(yield* permission.get(id)).toBeDefined()

        // An out-of-process switch: the store now names org B and its policy denies the pending action. No event fires.
        organization = orgB
        status = async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org-b" })
        yield* permission.reply({ requestID: id, reply: "once" })

        const exit = yield* Fiber.await(pending)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toBeInstanceOf(Permission.BlockedError)
        expect(organizationPolicySnapshot(approvalDirectory)).toMatchObject({ state: "active", organizationID: orgB })
      } finally {
        server.stop(true)
      }
    }),
  )

  permissionIt.live("rejects an always reply after a switch without persisting or releasing its rule", () =>
    Effect.gen(function* () {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const id = new URL(request.url).pathname.split("/").at(-3) ?? orgA
          if (id === orgB)
            return Response.json(
              {
                ...policyDocument(orgB),
                policy: {
                  ...policyDocument(orgB).policy,
                  agent_permissions: { layers: [{ schema_version: 2, tools: { webfetch: "deny" } }] },
                },
              },
              { headers: { etag: '"policy-always-b"' } },
            )
          return Response.json(policyDocument(id), { headers: { etag: '"policy-always-a"' } })
        },
      })
      const sessionID = Session.ID.make("ses_org_always")
      let organization = orgA
      let status: ManagedAccountController["status"] = async () => ({
        state: "signed_in",
        displayName: "Fixture",
        version: "v-org-a",
      })
      const account = controller({
        status: (signal) => status(signal),
        organization: async () => organization,
        policyToken: async () => ({
          access: "policy-token",
          expiresAt: Date.now() + 60_000,
          origin: server.url.origin,
          organization,
          accountVersion: organization === orgA ? "v-org-a" : "v-org-b",
        }),
      })
      try {
        const site = policyContext(approvalDirectory)
        yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
          Effect.provideService(ManagedAccount, account),
        )
        expect(organizationPolicySnapshot(approvalDirectory)).toMatchObject({ state: "active", organizationID: orgA })
        const evaluate = site.hooks.at(0)
        if (!evaluate) throw new Error("expected a permission evaluate hook")
        yield* (yield* PluginHooks.Service).register("permission", "evaluate", evaluate as never)

        const { db } = yield* Database.Service
        yield* db
          .insert(ProjectTable)
          .values({ id: Project.ID.global, worktree: AbsolutePath.make("/tmp"), sandboxes: [] })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        yield* db
          .insert(SessionTable)
          .values({
            id: sessionID,
            project_id: Project.ID.global,
            slug: "test",
            directory: "/tmp",
            title: "test",
            version: "test",
            agent: Agent.ID.make("test"),
          })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        const agents = yield* Agent.Service
        yield* agents.transform((editor) =>
          editor.update(Agent.ID.make("test"), (agent) => {
            agent.permissions = []
          }),
        )

        const permission = yield* Permission.Service
        const first = Permission.ID.create("per_org_always")
        const second = Permission.ID.create("per_org_follower")
        const source = { type: "tool" as const, messageID: "msg_org_always", id: "call_org_always" }
        const firstFiber = yield* permission
          .assert({
            id: first,
            sessionID,
            action: "webfetch",
            resources: ["example.test"],
            save: ["example.test"],
            source,
          })
          .pipe(Effect.forkScoped)
        const secondFiber = yield* permission
          .assert({ id: second, sessionID, action: "webfetch", resources: ["example.test"], source })
          .pipe(Effect.forkScoped)
        for (let attempt = 0; attempt < 100 && (yield* permission.list()).length < 2; attempt++)
          yield* Effect.sleep(10)
        expect((yield* permission.list()).map((request) => request.id)).toEqual([first, second])

        // An out-of-process switch: org B's policy denies the action the prompt was raising. No event fires.
        organization = orgB
        status = async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org-b" })
        yield* permission.reply({ requestID: first, reply: "always" })

        const exit = yield* Fiber.await(firstFiber)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toBeInstanceOf(Permission.BlockedError)
        // The rule was never persisted and its sibling prompt was not released under it.
        const saved = yield* PermissionSaved.Service
        expect(yield* saved.list({ projectID: Project.ID.global })).toEqual([])
        expect(yield* permission.get(second)).toBeDefined()
        expect(secondFiber.pollUnsafe()).toBeUndefined()
        expect(organizationPolicySnapshot(approvalDirectory)).toMatchObject({ state: "active", organizationID: orgB })
        yield* permission.reply({ requestID: second, reply: "reject" })
      } finally {
        server.stop(true)
      }
    }),
  )

  it.effect("classifies the interpreter a shell evaluation runs under, including Windows paths", () =>
    Effect.sync(() => {
      const kind = (shell: string) => shellKind({ metadata: { shell } } as never)
      expect(kind("/bin/sh")).toBe("bash")
      expect(kind("/bin/zsh")).toBe("bash")
      expect(kind("C:\\Program Files\\Git\\bin\\bash.exe")).toBe("bash")
      expect(kind("pwsh.exe")).toBe("powershell")
      expect(kind("C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toBe("powershell")
      expect(kind("C:\\Windows\\System32\\cmd.exe")).toBe("unsupported")
      expect(kind("/usr/bin/fish")).toBe("unsupported")
      expect(kind("/usr/bin/nu")).toBe("unsupported")
    }),
  )

  it.live("keeps an organization custom model on Gateway dispatch without a client router account", () =>
    Effect.gen(function* () {
      const route = {
        sessionID: "ses_org_router",
        agent: "code",
        kind: "primary",
        model: { providerID: Provider.ID.make("kilo"), id: Model.ID.make("kilo-auto/custom/org/myrouter") },
        system: [],
        messages: [],
        tools: {},
      } as unknown as Parameters<typeof GatewayRouters.route>[0]
      const routes = new Map<string, { provider: string; model: string }>()
      routes.set("ses_org_router:primary", { provider: "ollama", model: "stale" })
      yield* GatewayRouters.route(route, {
        account: undefined,
        routes,
        models: Effect.succeed([
          Model.Info.default(Provider.ID.make("kilo"), Model.ID.make("kilo-auto/custom/org/myrouter")),
        ]),
        machineID: Effect.succeed("machine-1"),
      })
      // No client target, and the stale client pick of a previous personal selection is dropped.
      expect(route.target).toBeUndefined()
      expect(routes.size).toBe(0)
    }),
  )

  it.effect("enforces each client restriction alone and together at consumption boundaries", () =>
    Effect.sync(() => {
      const base = policyDocument(orgA)
      const parsePolicy = (catalog: Record<string, boolean>) => {
        const policy = KiloPermissionPolicy.parse({
          ...base,
          revision: 4,
          policy: { ...base.policy, client_configuration: catalog },
        })
        if (!policy) throw new Error("expected the policy document to parse")
        return policy
      }
      const active = (catalog: Record<string, boolean>) => {
        const policy = parsePolicy(catalog)
        const flags = flagsOf(policy)
        return {
          state: "active" as const,
          organizationID: orgA,
          accountVersion: "v-org",
          policy,
          flags,
          unrestricted: KiloPermissionPolicy.unrestricted(policy) && !flags.disableAutoApprove,
          validatedAt: 1_000,
          expiresAt: 301_000,
        }
      }
      const event = () => ({
        sessionID: Session.ID.make("ses_org_restrictions"),
        action: "read",
        resources: ["/tmp/file"],
        effect: "allow" as "allow" | "deny",
        unattended: [] as [],
      })
      const cases = [
        {
          wire: "disable_auto_approve",
          field: "disableAutoApprove",
          publicKey: "disableAutoApprove",
        },
        { wire: "disable_telemetry", field: "disableTelemetry", publicKey: "disableTelemetry" },
        {
          wire: "hide_session_dollar_values",
          field: "hideSessionDollarValues",
          publicKey: "hideSessionDollarValues",
        },
        { wire: "disable_client_byok", field: "disableClientByok", publicKey: "disableClientByok" },
      ] as const
      for (const item of cases) {
        const snapshot = active({ [item.wire]: true })
        expect(snapshot.flags).toEqual({
          disableAutoApprove: item.field === "disableAutoApprove",
          disableTelemetry: item.field === "disableTelemetry",
          hideSessionDollarValues: item.field === "hideSessionDollarValues",
          disableClientByok: item.field === "disableClientByok",
        })
        expect(byokBlocked(snapshot, 2_000)).toBe(item.field === "disableClientByok")
        expect(telemetryAllowed(snapshot, 2_000)).toBe(item.field !== "disableTelemetry")
        expect(telemetryAllowed(snapshot, 2_000, null)).toBeTrue()
        expect(telemetryAllowed(snapshot, 2_000, orgA)).toBe(item.field !== "disableTelemetry")
        expect(telemetryAllowed(snapshot, 2_000, orgB)).toBeFalse()
        expect(visibilityFor(snapshot, orgA, 2_000)).toEqual(
          item.field === "hideSessionDollarValues"
            ? { status: "restricted" }
            : { status: "visible", expiresAt: 301_000 },
        )
        expect(visibilityFor(snapshot, orgB, 2_000)).toEqual({ status: "unavailable" })
        expect(visibilityFor(snapshot, null, 2_000)).toEqual({ status: "visible" })
        expect(visibilityFor(snapshot, undefined, 2_000)).toEqual({ status: "unavailable" })
        const approval = event()
        evaluate(snapshot, approval, 2_000)
        expect(approval.effect).toBe(item.field === "disableAutoApprove" ? "deny" : "allow")
        expect(publicPolicyState(snapshot, 2_000)).toEqual({
          status: "active",
          organizationID: orgA,
          revision: 4,
          unrestricted: item.field !== "disableAutoApprove",
          flags: { [item.publicKey]: true },
        })
      }
      const all = active({
        disable_auto_approve: true,
        disable_telemetry: true,
        hide_session_dollar_values: true,
        disable_client_byok: true,
      })
      expect(byokBlocked(all, 2_000)).toBeTrue()
      expect(telemetryAllowed(all, 2_000)).toBeFalse()
      expect(visibilityFor(all, orgA, 2_000)).toEqual({ status: "restricted" })
      const denied = event()
      evaluate(all, denied, 2_000)
      expect(denied.effect).toBe("deny")
      expect(publicPolicyState(all, 2_000)).toEqual({
        status: "active",
        organizationID: orgA,
        revision: 4,
        unrestricted: false,
        flags: {
          disableAutoApprove: true,
          disableTelemetry: true,
          hideSessionDollarValues: true,
          disableClientByok: true,
        },
      })
      // Expired, unavailable and neutral states fail closed without inventing restrictions.
      expect(byokBlocked(all, 301_000)).toBeTrue()
      expect(telemetryAllowed(all, 301_000)).toBeFalse()
      expect(telemetryAllowed(all, 301_000, orgA)).toBeFalse()
      expect(telemetryAllowed(all, 301_000, null)).toBeTrue()
      expect(visibilityFor(all, orgA, 301_000)).toEqual({ status: "unavailable" })
      expect(publicPolicyState(all, 301_000)).toEqual({
        status: "unavailable",
        organizationID: orgA,
        reason: "unavailable",
      })
      const unavailable: OrganizationPolicySnapshot = {
        state: "unavailable",
        organizationID: orgA,
        accountVersion: "v-org",
        reason: "update-required",
      }
      expect(publicPolicyState(unavailable, 2_000)).toEqual({
        status: "unavailable",
        organizationID: orgA,
        reason: "update-required",
      })
      expect(telemetryAllowed(unavailable, 2_000)).toBeFalse()
      expect(telemetryAllowed(unavailable, 2_000, null)).toBeTrue()
      expect(visibilityFor(unavailable, orgA, 2_000)).toEqual({ status: "unavailable" })
      const disabled: OrganizationPolicySnapshot = {
        state: "disabled",
        organizationID: orgA,
        accountVersion: "v-org",
        flags: {
          disableAutoApprove: false,
          disableTelemetry: false,
          hideSessionDollarValues: false,
          disableClientByok: false,
        },
        unrestricted: true,
        expiresAt: 301_000,
      }
      expect(publicPolicyState(disabled, 2_000)).toEqual({
        status: "disabled",
        organizationID: orgA,
        revision: 0,
        unrestricted: true,
      })
      expect(byokBlocked(disabled, 2_000)).toBeFalse()
      expect(telemetryAllowed(disabled, 2_000)).toBeTrue()
      expect(visibilityFor(disabled, orgA, 2_000)).toEqual({ status: "visible", expiresAt: 301_000 })
      expect(visibilityFor(disabled, orgB, 2_000)).toEqual({ status: "unavailable" })
      expect(telemetryAllowed(disabled, 301_000)).toBeFalse()
      expect(telemetryAllowed(disabled, 301_000, orgA)).toBeFalse()
      expect(telemetryAllowed(disabled, 300_999)).toBeTrue()
      expect(visibilityFor(disabled, orgA, 301_000)).toEqual({ status: "unavailable" })
      expect(publicPolicyState(disabled, 301_000)).toEqual({
        status: "unavailable",
        organizationID: orgA,
        reason: "unavailable",
      })
      const personal: OrganizationPolicySnapshot = { state: "personal" }
      expect(publicPolicyState(personal)).toEqual({ status: "personal" })
      expect(telemetryAllowed(personal)).toBeTrue()
      expect(visibilityFor(personal, null)).toEqual({ status: "visible" })
      expect(visibilityFor(personal, orgA)).toEqual({ status: "unavailable" })
    }),
  )

  it.live("keeps a valid policy and rearms retry when a pre-expiry renewal member read fails transiently", () =>
    Effect.scoped(
      Effect.gen(function* () {
        using timers = captureRenewalTimers()
        const directory = `/tmp/kilo-org-policy-member-renewal-${crypto.randomUUID()}`
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () => Response.json(policyDocument(orgA), { headers: { etag: '"policy-member-renewal"' } }),
        })
        let memberState: "ok" | "transient" | "lost" = "ok"
        let reloads = 0
        const transientHit = Promise.withResolvers<void>()
        const member = (lost: boolean) => ({
          accountVersion: "v-org",
          profile: { email: "fixture@example.invalid", name: "Fixture", accountVersion: "v-org" },
          organizations: lost
            ? [{ id: orgB, name: "Beta", role: "member" }]
            : [{ id: orgA, name: "Acme", role: "admin", managed: true }],
          selectedOrganizationId: orgA,
          hasPersonalAccount: true,
          lockedOrganizationId: null,
          context: {
            state: { status: "available", lockedOrganizationId: null, hasPersonalAccount: true },
            profile: {
              organizations: lost
                ? [{ id: orgB, name: "Beta", role: "member" }]
                : [{ id: orgA, name: "Acme", role: "admin" }],
            },
            expiresAt: Date.now() + 30_000,
          },
        })
        try {
          const ctx = {
            location: { directory },
            provider: { transform: () => Effect.void, reload: () => Effect.sync(() => reloads++) },
            permission: { hook: () => Effect.void },
            session: { hook: () => Effect.void },
            event: { subscribe: () => Stream.never },
          }
          const account = controller({
            status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
            organization: async () => orgA,
            policyToken: async () => ({
              access: "policy-read-token",
              expiresAt: Date.now() + 600_000,
              origin: server.url.origin,
              organization: orgA,
              accountVersion: "v-org",
            }),
            organizations: async () => {
              if (memberState === "transient") {
                transientHit.resolve()
                throw Object.assign(new Error("rate limited"), { reason: "rate_limited", transient: true })
              }
              return member(memberState === "lost") as never
            },
          })
          yield* KiloOrganizationPolicyPlugin.effect(ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
          expect(timers.pending.length).toBe(1)
          const baseline = reloads

          // A transient member read before expiry preserves the still-valid snapshot and rearms retry.
          memberState = "transient"
          timers.fireNext()
          yield* Effect.promise(() => transientHit.promise)
          for (let attempt = 0; attempt < 100 && timers.pending.length !== 1; attempt++)
            yield* Effect.sleep(5)
          expect(organizationPolicySnapshot(directory)).toMatchObject({ state: "active", organizationID: orgA })
          expect(reloads).toBe(baseline)
          expect(timers.pending.length).toBe(1)

          // A definitive member loss on the rearmed retry fails closed immediately.
          memberState = "lost"
          const denied = Promise.withResolvers<OrganizationPolicySnapshot>()
          const unsub = subscribeOrganizationPolicy(directory, (snapshot) => denied.resolve(snapshot))
          timers.fireNext()
          const blocked = yield* Effect.promise(() => denied.promise)
          unsub()
          expect(blocked).toMatchObject({ state: "unavailable", organizationID: orgA })
          expect(reloads).toBeGreaterThan(baseline)
        } finally {
          server.stop(true)
        }
      }),
    ),
  )

  it.live("binds selected organization reloads and renewals to the verified member snapshot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => setSystemTime()))
        setSystemTime()
        const directory = `/tmp/kilo-org-policy-member-${crypto.randomUUID()}`
        let scenario = "available"
        let policyMode = "ok"
        let hits = 0
        let mints = 0
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch() {
            hits++
            if (policyMode === "unmanaged")
              return Response.json(
                {
                  schema_version: 1,
                  organization_id: orgA,
                  revision: 1,
                  max_age_seconds: 300,
                  managed: false,
                  policy: {},
                },
                { headers: { etag: '"policy-unmanaged"' } },
              )
            if (policyMode === "future")
              return Response.json(
                {
                  schema_version: 3,
                  organization_id: orgA,
                  revision: 1,
                  max_age_seconds: 300,
                  managed: true,
                  policy: {},
                },
                { headers: { etag: '"policy-future"' } },
              )
            return Response.json(policyDocument(orgA), { headers: { etag: '"policy-ok"' } })
          },
        })
        const member = () => {
          const profile = { organizations: [{ id: orgA, name: "Acme", role: "admin" }, { id: orgB, name: "Beta", role: "member" }] }
          const base = {
            accountVersion: "v-org",
            profile: { email: "fixture@example.invalid", name: "Fixture", accountVersion: "v-org" },
            organizations: [
              { id: orgA, name: "Acme", role: "admin", managed: true },
              { id: orgB, name: "Beta", role: "member" },
            ],
            selectedOrganizationId: orgA,
            hasPersonalAccount: true,
            lockedOrganizationId: null as string | null,
            context: {
              state: {
                status: "available",
                lockedOrganizationId: null as string | null,
                hasPersonalAccount: true,
              },
              profile,
              expiresAt: Date.now() + 30_000,
            },
          }
          if (scenario === "locked") {
            const lockedOrganizationId = orgB
            return {
              ...base,
              lockedOrganizationId,
              context: {
                ...base.context,
                state: {
                  ...base.context.state,
                  lockedOrganizationId,
                  lockedOrganization: { name: "Beta", status: "available" as const },
                },
              },
            }
          }
          if (scenario === "blocked") {
            const lockedOrganizationId = orgA
            return {
              ...base,
              lockedOrganizationId,
              context: {
                ...base.context,
                state: {
                  ...base.context.state,
                  lockedOrganizationId,
                  lockedOrganization: { name: "Acme", status: "access_blocked" as const },
                },
              },
            }
          }
          if (scenario === "lost")
            return {
              ...base,
              organizations: [{ id: orgB, name: "Beta", role: "member" }],
              context: { ...base.context, profile: { organizations: [{ id: orgB, name: "Beta", role: "member" }] } },
            }
          if (scenario === "expired") return { ...base, context: { ...base.context, expiresAt: Date.now() - 1 } }
          if (scenario === "unenrolled")
            return {
              ...base,
              organizations: [{ id: orgA, name: "Acme", role: "admin", managed: false }],
            }
          return base
        }
        try {
          const account = controller({
            status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
            organization: async () => orgA,
            policyToken: async () => {
              mints++
              return {
                access: "policy-read-token",
                expiresAt: Date.now() + 600_000,
                origin: server.url.origin,
                organization: orgA,
                accountVersion: "v-org",
              }
            },
            organizations: async () => {
              if (scenario === "offline") throw new Error("issuer context unavailable")
              return member() as never
            },
          })
          const site = policyContext(directory)
          yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
            Effect.provideService(ManagedAccount, account),
          )
          const initial = organizationPolicySnapshot(directory)
          expect(initial).toMatchObject({ state: "active", organizationID: orgA })
          if (initial.state !== "active") throw new Error("expected an active policy")
          expect(initial.expiresAt!).toBeLessThanOrEqual(Date.now() + 30_001)
          expect(hits).toBe(1)

          const refreshFailClosed = Effect.fnUntraced(function* (expected: "unavailable" | "disabled" | "active") {
            setSystemTime(Date.now() + 60_000)
            const snapshot = yield* refreshOrganizationPolicy(directory)
            expect(snapshot.state).toBe(expected)
            expect(organizationPolicySnapshot(directory)).toEqual(snapshot)
            return snapshot
          })

          scenario = "locked"
          const locked = yield* refreshFailClosed("unavailable")
          expect(hits).toBe(1)
          expect(locked).toMatchObject({ state: "unavailable", organizationID: orgA, reason: "unavailable" })
          expect(byokBlocked(locked)).toBeTrue()
          expect(telemetryAllowed(locked)).toBeFalse()
          expect(visibilityFor(locked, orgA)).toEqual({ status: "unavailable" })
          const lockedEvent = read("allow")
          evaluate(locked, lockedEvent)
          expect(lockedEvent.effect).toBe("deny")

          scenario = "available"
          yield* refreshFailClosed("active")
          expect(hits).toBe(2)

          for (const blocked of ["blocked", "lost", "expired", "offline"] as const) {
            scenario = blocked
            const before = hits
            const snapshot = yield* refreshFailClosed("unavailable")
            expect(snapshot).toMatchObject({ state: "unavailable", organizationID: orgA })
            expect(hits).toBe(before)
            scenario = "available"
            yield* refreshFailClosed("active")
          }

          scenario = "available"
          policyMode = "unmanaged"
          const disagreement = yield* refreshFailClosed("unavailable")
          expect(disagreement).toMatchObject({
            state: "unavailable",
            organizationID: orgA,
            reason: "invalid",
          })
          policyMode = "future"
          const future = yield* refreshFailClosed("unavailable")
          expect(publicPolicyState(future)).toEqual({
            status: "unavailable",
            organizationID: orgA,
            reason: "update-required",
          })
          policyMode = "ok"
          scenario = "unenrolled"
          const mintsBefore = mints
          const hitsBefore = hits
          const neutral = yield* refreshFailClosed("disabled")
          expect(neutral).toMatchObject({ state: "disabled", organizationID: orgA })
          expect(neutral.state === "disabled" && neutral.policy).toBeFalsy()
          expect(hits).toBe(hitsBefore)
          expect(mints).toBe(mintsBefore)
          expect(publicPolicyState(neutral)).toMatchObject({ status: "disabled", unrestricted: true })
          const neutralEvent = read("allow")
          evaluate(neutral, neutralEvent)
          expect(neutralEvent.effect).toBe("allow")
          expect(telemetryAllowed(neutral)).toBeTrue()
          expect(visibilityFor(neutral, orgA)).toMatchObject({ status: "visible" })

          scenario = "available"
          yield* refreshFailClosed("active")
        } finally {
          server.stop(true)
        }
      }),
    ),
  )

  it.live("exposes policy state, session visibility and the telemetry gate through the plugin RPC", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () =>
            Response.json(
              {
                ...policyDocument(orgA),
                policy: {
                  ...policyDocument(orgA).policy,
                  client_configuration: {
                    disable_auto_approve: true,
                    disable_telemetry: true,
                    hide_session_dollar_values: true,
                    disable_client_byok: true,
                  },
                },
              },
              { headers: { etag: '"policy-all"' } },
            ),
        })
        return server
      }),
      (server) =>
        Effect.gen(function* () {
          const directory = `/tmp/kilo-org-policy-rpc-${crypto.randomUUID()}`
          const account = controller({
            status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
            organization: async () => orgA,
            policyToken: async () => ({
              access: "policy-read-token",
              expiresAt: Date.now() + 600_000,
              origin: server.url.origin,
              organization: orgA,
              accountVersion: "v-org",
            }),
            organizations: async () =>
              ({
                accountVersion: "v-org",
                profile: { email: "fixture@example.invalid", name: "Fixture", accountVersion: "v-org" },
                organizations: [{ id: orgA, name: "Acme", role: "admin", managed: true }],
                selectedOrganizationId: orgA,
                hasPersonalAccount: true,
                lockedOrganizationId: null,
                context: {
                  state: { status: "available", lockedOrganizationId: null, hasPersonalAccount: true },
                  profile: { organizations: [{ id: orgA, name: "Acme", role: "admin" }] },
                  expiresAt: Date.now() + 30_000,
                },
              }) as never,
          })
          const unregister = registerSessionOrganization(directory, (sessionID) =>
            Effect.succeed(
              sessionID === "personal"
                ? null
                : sessionID === "org"
                  ? orgA
                  : sessionID === "other"
                    ? orgB
                    : undefined,
            ),
          )
          try {
            const site = policyContext(directory, { rpc: true })
            yield* KiloOrganizationPolicyPlugin.effect(site.ctx as never).pipe(
              Effect.provideService(ManagedAccount, account),
            )
            expect(site.registrations).toHaveLength(1)
            expect((site.registrations[0].definition as { id: string }).id).toBe("kilocode.organization-policy")
            const handlers = site.registrations[0].handlers
            const call = (name: string, input: unknown) =>
              (handlers[name]!(input as never) as unknown as Effect.Effect<unknown>)
            expect(site.registrations[0].emitted).toContainEqual({
              name: "changed",
              data: {
                state: {
                  status: "active",
                  organizationID: orgA,
                  revision: 1,
                  unrestricted: false,
                  flags: {
                    disableAutoApprove: true,
                    disableTelemetry: true,
                    hideSessionDollarValues: true,
                    disableClientByok: true,
                  },
                },
              },
            })
            expect(yield* call("state", {})).toMatchObject({
              status: "active",
              organizationID: orgA,
              revision: 1,
              flags: { disableTelemetry: true, disableClientByok: true },
            })
            for (const [sessionID, expected] of [
              ["personal", { status: "visible" }],
              ["org", { status: "restricted" }],
              ["other", { status: "unavailable" }],
              ["unknown", { status: "unavailable" }],
            ] as const) {
              expect(yield* call("visibility", { sessionID })).toEqual(expected)
            }
            expect(yield* call("telemetry", {})).toEqual({ allowed: false })
            expect(yield* call("telemetry", { sessionID: "org" })).toEqual({ allowed: false })
            expect(yield* call("telemetry", { sessionID: "personal" })).toEqual({ allowed: true })
            expect(yield* call("telemetry", { sessionID: "other" })).toEqual({ allowed: false })
            expect(yield* call("telemetry", { sessionID: "unknown" })).toEqual({ allowed: false })
          } finally {
            unregister()
          }
        }),
      (server) => Effect.sync(() => server.stop(true)),
    ),
  )

  it.live("records each session family's actual organization for scoped decisions", () =>
    Effect.scoped(Effect.gen(function* () {
      const directory = `/tmp/kilo-session-scope-${crypto.randomUUID()}`
      const values = new Map<string, unknown>()
      const hooks: Record<string, (event: never) => Effect.Effect<void>> = {}
      const sessions = new Map<string, unknown>()
      const storage = {
        get: (key: string) => Effect.sync(() => values.get(key)),
        set: (key: string, value: unknown) =>
          Effect.sync(() => {
            values.set(key, value)
          }),
        remove: (key: string) =>
          Effect.sync(() => {
            values.delete(key)
          }),
      }
      const deletionQueue = yield* Queue.unbounded<{ type: string; data: { sessionID: string } }>()
      const ctx = {
        session: {
          get: (input: { sessionID: string }) => Effect.sync(() => sessions.get(String(input.sessionID))),
          context: () => Effect.succeed([]),
          hook: (name: string, fn: (event: never) => Effect.Effect<void>) => {
            hooks[name] = fn
            return Effect.void
          },
        },
        storage,
        event: {
          subscribe: (options: { types: readonly string[] }) =>
            options.types.includes("session.deleted") ? Stream.fromQueue(deletionQueue) : Stream.never,
        },
      }
      let selected: string | null = null
      let hang = false
      const organization = Effect.gen(function* () {
        if (hang) return yield* Effect.never
        return selected
      })
      const scope = yield* sessionScope(ctx as never, organization)
      const unregister = registerSessionOrganization(directory, scope.organization)
      try {
        const prompt = (sessionID: string, organizationID: string | null) => {
          selected = organizationID
          return hooks.prompt!({ sessionID } as never)
        }
        yield* prompt("ses_org", orgA)
        expect(yield* readSessionOrganization(directory, "ses_org")).toBe(orgA)
        // A personal session stays visible; mixing organizations in one session becomes unknown.
        yield* prompt("ses_personal", null)
        expect(yield* readSessionOrganization(directory, "ses_personal")).toBeNull()
        yield* prompt("ses_mixed", null)
        yield* prompt("ses_mixed", orgA)
        expect(yield* readSessionOrganization(directory, "ses_mixed")).toBeUndefined()
        yield* prompt("ses_switched", orgA)
        yield* prompt("ses_switched", orgB)
        expect(yield* readSessionOrganization(directory, "ses_switched")).toBeUndefined()
        // Forks share the source family's scope, and unknown sessions stay unavailable.
        sessions.set("ses_fork", { id: "ses_fork", fork: { sessionID: "ses_org" } })
        selected = orgA
        yield* hooks.fork!({ sessionID: "ses_fork" } as never)
        expect(yield* readSessionOrganization(directory, "ses_fork")).toBe(orgA)
        expect(yield* readSessionOrganization(directory, "ses_unknown")).toBeUndefined()
        // Deleting a fork leaves the source family's scope; deleting the root clears it.
        yield* prompt("ses_delete_root", orgA)
        sessions.set("ses_delete_fork", { id: "ses_delete_fork", fork: { sessionID: "ses_delete_root" } })
        selected = orgA
        yield* hooks.fork!({ sessionID: "ses_delete_fork" } as never)
        yield* Queue.offer(deletionQueue, { type: "session.deleted", data: { sessionID: "ses_delete_fork" } })
        yield* Effect.sleep(20)
        expect(yield* readSessionOrganization(directory, "ses_delete_root")).toBe(orgA)
        expect(yield* readSessionOrganization(directory, "ses_delete_fork")).toBe(orgA)
        yield* Queue.offer(deletionQueue, { type: "session.deleted", data: { sessionID: "ses_delete_root" } })
        for (let attempt = 0; attempt < 100 && values.has("scope/ses_delete_root"); attempt++) yield* Effect.sleep(5)
        expect(yield* readSessionOrganization(directory, "ses_delete_root")).toBeUndefined()
        expect(values.has("scope/ses_delete_root")).toBeFalse()
        // A prompt whose organization read times out marks the scope uncertain and unresolved.
        hang = true
        yield* hooks.prompt!({ sessionID: "ses_timeout" } as never)
        expect(values.get("scope/ses_timeout")).toBe("uncertain")
        expect(values.get("unresolved/ses_timeout")).toBe(true)
        expect(yield* readSessionOrganization(directory, "ses_timeout")).toBeUndefined()
        hang = false
      } finally {
        unregister()
      }
    })),
  )

  it.effect("verifies member eligibility from the same issuer snapshot", () =>
    Effect.sync(() => {
      const base = {
        accountVersion: "v-org",
        profile: { email: "fixture@example.invalid", name: "Fixture", accountVersion: "v-org" },
        organizations: [{ id: orgA, name: "Acme", role: "admin", managed: true }],
        selectedOrganizationId: orgA,
        hasPersonalAccount: true,
        lockedOrganizationId: null,
        context: {
          state: { status: "available", lockedOrganizationId: null, hasPersonalAccount: true },
          profile: { organizations: [{ id: orgA, name: "Acme", role: "admin" }] },
          expiresAt: 2_000,
        },
      }
      expect(verifyOrganizationMember(base as never, orgA, "v-org", 1_000)).toEqual({
        ok: true,
        enrolled: true,
        expiresAt: 2_000,
      })
      expect(verifyOrganizationMember(base as never, orgB, "v-org", 1_000)).toMatchObject({
        ok: false,
        reason: "unavailable",
        detail: "organization_selected",
      })
      expect(
        verifyOrganizationMember(
          {
            ...base,
            lockedOrganizationId: orgB,
            context: {
              ...base.context,
              state: {
                status: "available",
                lockedOrganizationId: orgB,
                lockedOrganization: { status: "available" },
                hasPersonalAccount: true,
              },
            },
          } as never,
          orgA,
          "v-org",
          1_000,
        ),
      ).toMatchObject({ ok: false, detail: "organization_locked" })
      expect(
        verifyOrganizationMember(
          {
            ...base,
            context: {
              ...base.context,
              state: {
                status: "available",
                lockedOrganizationId: orgA,
                lockedOrganization: { status: "access_blocked" },
                hasPersonalAccount: true,
              },
            },
          } as never,
          orgA,
          "v-org",
          1_000,
        ),
      ).toMatchObject({ ok: false, detail: "locked_organization_access_blocked" })
      expect(verifyOrganizationMember(base as never, orgA, "v-org", 2_000)).toMatchObject({
        ok: false,
        detail: "context_expired",
      })
      expect(
        verifyOrganizationMember(
          { ...base, context: { ...base.context, state: { status: "unavailable", reason: "credential_rejected" } } } as never,
          orgA,
          "v-org",
          1_000,
        ),
      ).toMatchObject({ ok: false, reason: "unauthorized" })
      expect(
        verifyOrganizationMember(
          { ...base, organizations: [{ id: orgA, managed: false }] } as never,
          orgA,
          "v-org",
          1_000,
        ),
      ).toEqual({ ok: true, enrolled: false, expiresAt: 2_000 })
    }),
  )
})

describe("managed custom router dispatch", () => {
  it.live("session.route asks the decision worker through the managed access(decide) mint", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const hits: { path: string; authorization: string | null }[] = []
        const listing = {
          id: "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
          scope: "user",
          slug: "myrouter",
          name: "My Router",
          modelId: "kilo-auto/custom/myrouter",
          baseRouter: "efficient",
          mode: "cost_per_accuracy",
          defaultEntryKey: "client:ollama/qwen3",
          canEdit: true,
          entries: [
            {
              key: "client:ollama/qwen3",
              entry: {
                kind: "client",
                provider: "ollama",
                model: "qwen3",
                variants: [],
                capabilities: { contextLength: 128_000, inputModalities: ["text"], toolCall: true, reasoning: false },
                pricing: null,
              },
              needsClientEval: false,
              variants: [{ variant: null, status: "ready", failureReason: null }],
            },
          ],
        }
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const path = new URL(request.url).pathname
            hits.push({ path, authorization: request.headers.get("authorization") })
            if (path === "/api/auto-routing/custom-routers") return Response.json({ routers: [listing] })
            if (path === "/v1/decide")
              return Response.json({
                decision: {
                  entry: { kind: "client", provider: "ollama", model: "qwen3" },
                  model: "client:ollama/qwen3",
                  variant: null,
                  stale: false,
                  fallback: false,
                  sticky: false,
                  taskType: null,
                  subtaskType: null,
                  tableVersion: null,
                },
                decisionId: "decision-1",
              })
            return new Response(null, { status: 404 })
          },
        })
        return { server, hits }
      }),
      ({ server, hits }) =>
        Effect.gen(function* () {
          const purposes: string[] = []
          // The exact account factory the managed plugin registers its `session.route` hook with.
          const account = managedRouterAccount({
            mint: async (version, purpose) => {
              if (version !== "v-route") throw new Error("Unexpected account version")
              purposes.push(purpose)
              return { access: `token-${purpose}`, expiresAt: Date.now() + 60_000, accountVersion: version }
            },
            version: "v-route",
            apiBase: server.url.origin,
            worker: server.url.origin,
            appVersion: "1.0.0",
          })
          const info = (providerID: string, id: string) =>
            Model.Info.default(Provider.ID.make(providerID), Model.ID.make(id))
          const event = {
            sessionID: "ses_route",
            agent: "code",
            kind: "primary",
            model: { providerID: Provider.ID.make("kilo"), id: Model.ID.make("kilo-auto/custom/myrouter") },
            system: [],
            messages: [],
            tools: {},
          } as unknown as Parameters<typeof GatewayRouters.route>[0]
          yield* GatewayRouters.route(event, {
            account,
            routes: new Map(),
            models: Effect.succeed([info("kilo", "kilo-auto/custom/myrouter"), info("ollama", "qwen3")]),
            machineID: Effect.succeed("machine-1"),
          })
          expect(purposes).toEqual(["read", "decide"])
          expect(hits.find((hit) => hit.path === "/v1/decide")?.authorization).toBe("Bearer token-decide")
          expect(event.target?.model.id).toBe(Model.ID.make("qwen3"))
          expect(event.target?.model.providerID).toBe(Provider.ID.make("ollama"))
        }),
      ({ server }) => Effect.sync(() => server.stop(true)),
    ),
  )
})
