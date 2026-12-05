import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { fileCredentials } from "@/kilocode/account/file"
import { accountLocation, accountVersionStamp } from "@/kilocode/account/local"
import { withAccountStore } from "@/kilocode/account/store"
import { admit, catalog, context, resolve, sessionOrganization } from "@/kilocode/permission/managed-context"
import { check } from "@/kilocode/provider/managed-inference"
import * as Optional from "@/kilocode/telemetry"
import { Server } from "@/server/server"
import { SessionID } from "@/session/schema"
import { Telemetry } from "@kilocode/kilo-telemetry"
import { Client } from "../../../../kilo-telemetry/src/client"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import * as mode from "@opencode-ai/core/kilocode/managed-account-mode"
import { expect, spyOn } from "bun:test"
import { Effect, Fiber, Layer } from "effect"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import * as os from "node:os"
import path from "node:path"
import fixtures from "../../../../kilo-gateway/test/fixtures/permission-policy-v1.json"
import { TestConfig } from "../../fixture/config"
import { TestInstance, tmpdir } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const it = testEffect(Layer.mergeAll(Auth.defaultLayer, AppNodeBuilder.build(Config.node)))
const org = "3b359483-18de-4a46-adcf-ae11a609810c"
const other = "fa973648-1258-4037-907a-d99830df96b8"
const denied = "4e204f6c-622e-4dc8-b2f0-aa55f6c71f52"
const route = (organization: string) => `/api/organizations/${organization}/policy/permission`
const policy = {
  schema_version: 1,
  organization_id: org,
  revision: 1,
  max_age_seconds: 300,
  managed: true,
  policy: {},
}

const env = (values: Record<string, string | undefined>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }),
  )

// Exercise the preserved selector in isolation without adding a production legacy-mode switch.
const legacy = (values: Parameters<typeof env>[0]) =>
  Effect.acquireRelease(
    Effect.sync(() => spyOn(mode, "usesManagedKiloAccount").mockReturnValue(false)),
    (spy) => Effect.sync(() => spy.mockRestore()),
  ).pipe(Effect.andThen(env(values)))

const serve = (handler: (pathname: string, bearer: string | null, request: Request) => Response | Promise<Response>) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          return handler(new URL(request.url).pathname, request.headers.get("authorization"), request)
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )

const profile = (id = "oauth/member", ids = [org, other, denied], managed = true, allowed = ids) =>
  Response.json({
    user: { id, email: "test@example.com" },
    hasPersonalAccount: true,
    organizations: allowed.map((id) => ({ id, name: "Fixture organization", role: "member" })),
    clientContext: {
      status: "available",
      lockedOrganizationId: null,
      organizations: ids.map((id) => ({ id, managed })),
    },
  })
const response = (value: object = policy, etag = '"opaque"') =>
  Response.json(value, { headers: { etag, "Content-Type": "application/vnd.kilo.permission-policy+json" } })

it.live("rejects switching and work for an enrolled organization excluded from Cloud's access list", () =>
  Effect.gen(function* () {
    const hits: string[] = []
    const server = yield* serve((url) => {
      hits.push(url)
      return url === "/api/profile" ? profile("oauth/member", [org, denied], false, [org]) : response()
    })
    yield* legacy({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: undefined,
      KILO_API_KEY: "member",
      KILO_AUTH_CONTENT: JSON.stringify({ kilo: { type: "oauth", access: "member", refresh: "", expires: 0 } }),
    })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    expect((yield* context(auth, cfg, { organization: denied })).denial?.reason).toBe("organization_unknown")
    process.env.KILO_ORG_ID = denied
    expect(yield* admit(auth, cfg).pipe(Effect.flip)).toMatchObject({ reason: "organization_unknown" })
    process.env.KILO_ORG_ID = org
    expect((yield* admit(auth, cfg))?.organization).toBe(org)
    expect(hits).toEqual(["/api/profile"])
  }),
)

it.live("keeps the selected organization on a third-party model and invalidates scope after an account switch", () =>
  Effect.gen(function* () {
    const hits: Array<[string, string | null]> = []
    const server = yield* serve((url, bearer, request) => {
      hits.push([url, bearer])
      if (url === "/api/profile") {
        expect(new URL(request.url).search).toBe("?client_context=v1")
        expect(request.headers.get("x-kilocode-organizationid")).toBeNull()
        return profile()
      }
      const backend = new Map([
        ["darwin", "macos"],
        ["win32", "windows"],
        ["linux", "linux"],
      ])
      expect(new URL(request.url).search).toBe(`?os=${backend.get(process.platform) ?? "other"}`)
      return response()
    })
    yield* legacy({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: org.toUpperCase(),
      KILO_API_KEY: "first",
      KILO_AUTH_CONTENT: "{}",
      KILO_EXECUTION_OS: "forged-client-os",
    })
    const auth = yield* Auth.Service
    let model = "kilo/first-model"
    const cfg = TestConfig.make({ get: () => Effect.succeed({ model }) })
    const first = yield* resolve(auth, cfg)
    if (first.status !== "active") throw new Error(JSON.stringify(first))
    expect(first.organization).toBe(org)
    expect(first.matchesBearer("first")).toBe(true)
    expect(first.matchesBearer("second")).toBe(false)
    expect(yield* sessionOrganization(auth, cfg)).toBe(org)
    model = "another/third-party"
    expect(yield* resolve(auth, cfg)).toEqual(first)
    expect(hits).toEqual([
      ["/api/profile", "Bearer first"],
      [route(org), "Bearer first"],
    ])

    process.env.KILO_API_KEY = "second"
    const second = yield* resolve(auth, cfg)
    if (second.status !== "active") throw new Error(JSON.stringify(second))
    expect(second.scope).not.toBe(first.scope)
    expect(second.stamp).not.toBe(first.stamp)
    expect(hits.slice(2)).toEqual([
      ["/api/profile", "Bearer second"],
      [route(org), "Bearer second"],
    ])

    process.env.KILO_API_KEY = "first"
    const third = yield* resolve(auth, cfg)
    if (third.status !== "active") throw new Error(JSON.stringify(third))
    expect(third.scope).toBe(first.scope)
    expect(third.stamp).not.toBe(first.stamp)
    expect(hits.slice(4)).toEqual([["/api/profile", "Bearer first"]])
  }),
)

it.live("rejects conflicting scoped organization IDs and mismatched accounts on an environment bearer override", () =>
  Effect.gen(function* () {
    const hits: Array<[string, string | null]> = []
    const server = yield* serve((url, bearer) => {
      hits.push([url, bearer])
      return url === "/api/profile"
        ? profile(`oauth/${bearer === "Bearer original" ? "selected" : "other"}`)
        : response()
    })
    yield* legacy({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: other,
      KILO_API_KEY: "override",
      KILO_AUTH_CONTENT: JSON.stringify({
        kilo: { type: "oauth", access: "original", refresh: "unused", expires: 0, accountId: org },
      }),
    })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    expect(yield* resolve(auth, cfg)).toMatchObject({ status: "unavailable", organization: other, reason: "invalid" })
    expect(hits).toEqual([["/api/profile", "Bearer override"]])
    process.env.KILO_ORG_ID = org
    expect(yield* resolve(auth, cfg)).toMatchObject({
      status: "unavailable",
      organization: org,
      denial: { reason: "credential_scope_mismatch" },
    })
    expect(hits).toEqual([
      ["/api/profile", "Bearer override"],
      ["/api/profile", "Bearer original"],
    ])
  }),
)

it.live(
  "recognizes an organization-scoped gateway bearer and does not send a bearer to an unrelated model origin",
  () =>
    Effect.gen(function* () {
      const hits: Array<[string, string | null]> = []
      const server = yield* serve((url, bearer, request) => {
        hits.push([url, bearer])
        expect(request.headers.get("x-kilocode-organizationid")).toBe(org)
        expect(url).toBe("/api/profile")
        return profile("oauth/member", [org], false)
      })
      const unrelated = yield* serve((url, bearer) => {
        hits.push([url, bearer])
        return response()
      })
      const key = `${server.url.origin}/api/organizations/${org}:exact-key`
      yield* legacy({
        KILO_API_URL: server.url.origin,
        KILO_ORG_ID: undefined,
        KILO_API_KEY: key,
        KILO_AUTH_CONTENT: "{}",
      })
      const auth = yield* Auth.Service
      const cfg = TestConfig.make({
        get: () => Effect.succeed({ provider: { kilo: { options: { baseURL: unrelated.url.origin } } } }),
      })
      expect(yield* resolve(auth, cfg)).toMatchObject({ status: "disabled", organization: org, unrestricted: true })
      expect(hits).toEqual([["/api/profile", `Bearer ${key}`]])

      process.env.KILO_API_KEY = `${unrelated.url.origin}/api/organizations/${org}:unrelated-key`
      expect(yield* resolve(auth, cfg)).toEqual({ status: "unavailable", organization: org, reason: "invalid" })
      expect(hits).toHaveLength(1)
    }),
)

it.live("reports unavailable reason codes without treating a rejected policy as disabled", () =>
  Effect.gen(function* () {
    const server = yield* serve((url, bearer) => {
      if (url === "/api/profile") return profile()
      switch (bearer) {
        case "Bearer unauthorized":
          return new Response(null, { status: 403 })
        case "Bearer invalid":
          return response({ ...policy, organization_id: other })
        case "Bearer update-required":
          return response({ ...policy, schema_version: 2 })
        case "Bearer contradictory":
          return response({ ...policy, managed: false })
        case "Bearer neutral":
          return response()
        case "Bearer legacy-client-access":
          return response({
            ...policy,
            policy: {
              client_access: {
                layers: [{ schema_version: 1, mode: "allowlist", clients: [{ feature: "cli", min_version: "2.0.0" }] }],
              },
            },
          })
        default:
          return new Response(null, { status: 503 })
      }
    })
    yield* legacy({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: org,
      KILO_API_KEY: "",
      KILO_AUTH_CONTENT: "{}",
      KILOCODE_FEATURE: "cli",
      KILOCODE_VERSION: "1.0.0",
    })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    for (const reason of ["unavailable", "unauthorized", "invalid", "update-required"] as const) {
      process.env.KILO_API_KEY = reason
      expect(yield* resolve(auth, cfg)).toMatchObject({ status: "unavailable", organization: org, reason })
    }
    process.env.KILO_API_KEY = "legacy-client-access"
    expect(yield* resolve(auth, cfg)).toMatchObject({ status: "unavailable", organization: org, reason: "invalid" })
    process.env.KILO_API_KEY = "contradictory"
    expect(yield* admit(auth, cfg).pipe(Effect.flip)).toMatchObject({ reason: "policy_invalid" })
    process.env.KILO_API_KEY = "neutral"
    const first = yield* resolve(auth, cfg)
    if (first.status !== "active") throw new Error(JSON.stringify(first))
    process.env.KILOCODE_VERSION = "2.0.0"
    process.env.KILOCODE_FEATURE = "another-client"
    expect(yield* resolve(auth, cfg)).toEqual(first)
  }),
)

it.live("rejects a late policy result after a selection switch without caching it for re-selection", () =>
  Effect.gen(function* () {
    const ready = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const tags: Array<string | null> = []
    const server = yield* serve(async (url, _bearer, request) => {
      if (url === "/api/profile") return profile()
      if (url === route(org)) {
        tags.push(request.headers.get("if-none-match"))
        ready.resolve()
        await gate.promise
        return response()
      }
      return response({ ...policy, organization_id: other })
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => gate.resolve()))
    yield* legacy({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: org,
      KILO_API_KEY: "pinned",
      KILO_AUTH_CONTENT: "{}",
    })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    const pending = yield* resolve(auth, cfg).pipe(Effect.forkChild)
    yield* Effect.promise(() => ready.promise)
    process.env.KILO_ORG_ID = other
    expect(yield* resolve(auth, cfg)).toMatchObject({ status: "active", organization: other })
    gate.resolve()
    expect(yield* Fiber.join(pending)).toMatchObject({
      status: "unavailable",
      organization: org,
      reason: "unavailable",
    })
    process.env.KILO_ORG_ID = org
    expect(yield* resolve(auth, cfg)).toMatchObject({ status: "active", organization: org })
    expect(tags).toEqual([null, null])
  }),
)

it.live("authorizes an explicit session org with the same account without changing the current org", () =>
  Effect.gen(function* () {
    const hits: Array<[string, string | null]> = []
    const server = yield* serve((url, bearer) => {
      hits.push([url, bearer])
      if (url === "/api/profile") return profile(bearer === "Bearer wrong-account" ? "oauth/other" : "oauth/same")
      if (url === route(other)) return response({ ...policy, organization_id: other })
      if (url === route(denied)) return new Response(null, { status: 403 })
      return response()
    })
    yield* legacy({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: org,
      KILO_API_KEY: "override",
      KILO_AUTH_CONTENT: JSON.stringify({
        kilo: { type: "oauth", access: "stored", refresh: "unused", expires: 0, accountId: org },
      }),
    })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    const current = yield* resolve(auth, cfg)
    const session = yield* resolve(auth, cfg, other.toUpperCase())
    expect(current).toMatchObject({ status: "active", organization: org })
    expect(session).toMatchObject({ status: "active", organization: other })
    if (session.status !== "active") throw new Error(JSON.stringify(session))
    expect(session.matchesBearer("override")).toBe(true)
    expect(session.matchesBearer("stored")).toBe(false)
    expect(yield* resolve(auth, cfg, denied)).toMatchObject({
      status: "unavailable",
      organization: denied,
      reason: "unauthorized",
    })
    expect(yield* resolve(auth, cfg)).toEqual(current)
    expect(hits.filter(([url]) => url === route(other))).toEqual([[route(other), "Bearer override"]])

    const bound = TestConfig.make({
      get: () => Effect.succeed({ provider: { kilo: { options: { kilocodeOrganizationId: org } } } }),
    })
    expect(yield* resolve(auth, bound, other)).toMatchObject({
      status: "unavailable",
      organization: other,
      reason: "invalid",
    })
    process.env.KILO_ORG_ID = other
    expect(yield* resolve(auth, cfg, other)).toMatchObject({
      status: "unavailable",
      organization: other,
      reason: "invalid",
    })
    expect(yield* sessionOrganization(auth, cfg)).toBeUndefined()

    delete process.env.KILO_ORG_ID
    process.env.KILO_AUTH_CONTENT = JSON.stringify({ kilo: { type: "api", key: "stored" } })
    expect(yield* sessionOrganization(auth, cfg)).toBeNull()
    expect(yield* resolve(auth, cfg, other)).toMatchObject({ status: "active", organization: other })
    expect(yield* resolve(auth, cfg)).toMatchObject({ status: "personal", binding: { organization: null } })
    process.env.KILO_API_KEY = "wrong-account"
    expect(yield* resolve(auth, cfg, other)).toMatchObject({
      status: "unavailable",
      organization: other,
      denial: { reason: "credential_scope_mismatch" },
    })
    expect(hits.filter(([url]) => url === route(other))).toHaveLength(1)
  }),
)

it.live("does not use legacy account configuration or credentials in UTS personal mode", () =>
  Effect.gen(function* () {
    const server = yield* serve(() => {
      throw new Error("UTS personal mode must not call legacy policy transport")
    })
    yield* env({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: undefined,
      KILO_API_KEY: "legacy",
      KILO_CLI_TOKEN_ISSUER: "uts",
      KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
    })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    expect(yield* sessionOrganization(auth, cfg)).toBeNull()
    expect(yield* resolve(auth, cfg)).toEqual({ status: "personal" })
    expect(yield* resolve(auth, cfg, org)).toEqual({ status: "unavailable", organization: org, reason: "unauthorized" })
    process.env.KILO_ORG_ID = org
    expect(yield* resolve(auth, cfg)).toEqual({ status: "unavailable", organization: org, reason: "unauthorized" })
  }),
)

const portable = process.platform === "linux" || process.platform === "darwin" ? it.instance : it.instance.skip

portable("uses the scoped UTS grant only for policy reads and caps its policy lease", () =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(os, "homedir").mockReturnValue(test.directory)),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const sub = "fixture-account"
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url")
    const grant = () => {
      const sid = randomUUID()
      const refresh = `kilo_rt_${Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url")}${randomBytes(32).toString("base64url")}`
      return { key, sid, sub, refresh }
    }
    const personal = grant()
    const scoped = { ...grant(), org }
    const scope = "kilo-api:permission-policy.read"
    const requests: string[] = []
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    yield* Effect.addFinalizer(() => Effect.sync(() => release.resolve()))
    let waiting = false
    let bearer = ""
    let telemetry: "allow" | "restrict" | "unavailable" | undefined
    const batches: { event: string }[][] = []
    let clock = Math.ceil(Date.now() / 1000) * 1000
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(Date, "now").mockImplementation(() => clock)),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const server = yield* serve(async (url, auth, req) => {
      if (url === "/batch/") {
        batches.push((await req.json()).batch)
        return new Response(null, { status: 204 })
      }
      requests.push(url)
      if (url === "/token") {
        const form = new URLSearchParams(await req.text())
        expect(form.get("scope")).toBe(scope)
        expect(form.get("refresh_token")).toBe(scoped.refresh)
        expect(req.headers.has("DPoP")).toBe(true)
        const body = Buffer.from(
          JSON.stringify({
            iss: new URL(req.url).origin,
            env: "development",
            client_id: "kilo-cli",
            sid: scoped.sid,
            sub,
            org,
            aud: "kilo-api",
            scope,
            exp: clock / 1000 + 20,
          }),
        ).toString("base64url")
        bearer = `eyJ9.${body}.fixture`
        const access = { access_token: bearer, expires_in: 20, token_type: "Bearer", scope }
        return Response.json({ ...access, issued_tokens: [{ ...access, audience: "kilo-api" }] })
      }
      expect(url).toBe(route(org))
      expect(auth).toBe(`Bearer ${bearer}`)
      if (telemetry === "unavailable") return new Response(null, { status: 503 })
      if (telemetry === "restrict") {
        return response(
          { ...policy, revision: 2, policy: { client_configuration: { disable_telemetry: true } } },
          '"restricted"',
        )
      }
      if (telemetry === "allow") return response()
      expect(req.headers.get("if-none-match")).toBeNull()
      if (waiting) {
        ready.resolve()
        await release.promise
      }
      return response()
    })
    yield* env({
      XDG_DATA_HOME: test.directory,
      KILO_CLI_TOKEN_ISSUER: "uts",
      KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_CLI_UTS_DEV_ISSUER: server.url.origin,
      KILO_CLI_UTS_DEV_PROFILE: new URL("/api/profile", server.url).href,
      KILO_API_URL: server.url.origin,
      KILO_API_KEY: "legacy-canary",
      KILO_ORG_ID: undefined,
    })
    const location = accountLocation()
    expect(location.dir.startsWith(test.directory + path.sep)).toBe(true)
    const store = <T>(run: Parameters<typeof withAccountStore<T>>[2]) =>
      withAccountStore(location.dir, location.env, run, undefined, async () => ({
        name: "file",
        factory: fileCredentials(location.dir),
      }))
    const publish = () =>
      store(async (store) => {
        store.verify(sub)
        await store.write({ phase: "active", grant: personal, policy: scoped })
        return accountVersionStamp(store.version()!)
      })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    const version = yield* Effect.promise(publish)
    expect(yield* admit(auth, cfg)).toBeUndefined()
    expect(yield* context(auth, cfg)).toEqual({})
    expect(yield* catalog(auth, cfg)).toEqual({ status: "personal" })
    expect(yield* resolve(auth, cfg, other)).toMatchObject({ status: "unavailable", reason: "unauthorized" })
    expect(requests).toEqual([])

    const first = yield* resolve(auth, cfg)
    if (first.status !== "active") throw new Error(JSON.stringify(first))
    expect(first).toMatchObject({ organization: org, managedVersion: version, expiresAt: clock + 20_000 })
    expect(first.binding).toBeUndefined()
    expect(first.matchesBearer(bearer)).toBe(false)
    expect(requests).toEqual(["/token", route(org)])

    clock += 20_000
    expect(yield* resolve(auth, cfg)).toEqual({ ...first, expiresAt: clock + 20_000 })
    expect(requests).toEqual(["/token", route(org), "/token"])

    const next = yield* Effect.promise(publish)
    expect(next).not.toBe(version)
    waiting = true
    const pending = yield* resolve(auth, cfg).pipe(Effect.forkChild)
    yield* Effect.promise(() => ready.promise)
    const current = yield* Effect.promise(publish)
    release.resolve()
    expect(yield* Fiber.join(pending)).toMatchObject({ status: "unavailable", denial: { reason: "context_changed" } })

    const second = yield* resolve(auth, cfg)
    expect(second).toMatchObject({ status: "active", managedVersion: current })
    if (second.status !== "active") throw new Error(JSON.stringify(second))
    expect(second.stamp).not.toBe(first.stamp)
    expect(requests).toEqual(["/token", route(org), "/token", route(org), route(org)])

    telemetry = "restrict"
    expect(yield* resolve(auth, cfg)).toEqual(second)
    const reloaded = yield* resolve(auth, cfg, undefined, "reload")
    expect(reloaded).toMatchObject({
      status: "active",
      policy: { revision: 2, policy: { client_configuration: { disable_telemetry: true } } },
    })
    expect(yield* resolve(auth, cfg)).toEqual(reloaded)
    telemetry = "unavailable"
    expect(yield* resolve(auth, cfg, undefined, "reload")).toMatchObject({ status: "unavailable" })
    expect(yield* resolve(auth, cfg)).toMatchObject({ status: "unavailable" })

    // UTS selection is not proof of a session's actual billing organization.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        Client.init("", { host: server.url.origin, fetchRetryDelay: 0 })
        Client.setEnabled(true)
      }),
      () => Effect.promise(() => Client.shutdown()),
    )
    telemetry = "allow"
    const id = SessionID.descending()
    Optional.created(id)
    expect(yield* Optional.turn(auth, cfg, id, null, Optional.revision())).toBeNull()
    const permit = yield* Optional.account(auth, cfg)
    if (!permit) throw new Error("Expected a permit for the authorized organization grant")
    expect(permit.organization).toBe(org)
    expect(Telemetry.track("allowed before policy change", { kilocodeOrganizationId: other }, permit)).toBe(true)
    telemetry = "restrict"
    expect(yield* Optional.account(auth, cfg)).toBeNull()
    expect(Telemetry.track("already revoked before capture", undefined, permit)).toBe(false)
    telemetry = "allow"
    const stale = yield* Optional.account(auth, cfg)
    if (!stale) throw new Error("Expected the restored organization grant to allow telemetry")
    expect(Telemetry.track("unavailable during export", undefined, stale)).toBe(true)
    telemetry = "unavailable"
    expect(Telemetry.track("neutral", undefined, Telemetry.neutral)).toBe(true)
    yield* Effect.promise(() => Client.shutdown(2000))
    expect(batches.map((batch) => batch.map((entry) => entry.event))).toEqual([["neutral"]])

    // The CLI installs the account gate for every batch, including client lifecycle, IDE events and aliases.
    const ctx = yield* Effect.context()
    Client.init("", {
      host: server.url.origin,
      policy: (signal) => Effect.runPromiseWith(ctx)(Optional.posthog(auth, cfg), { signal }),
    })
    Client.setEnabled(true)
    const sink = Client.getClient()!
    telemetry = "allow"
    Telemetry.trackCliStart(Telemetry.neutral)
    yield* Effect.promise(() => sink.flush())
    expect(batches).toHaveLength(2)

    expect(Telemetry.track("queued before restriction", undefined, Telemetry.neutral)).toBe(true)
    telemetry = "restrict"
    Telemetry.trackCliExit(0, Telemetry.neutral)
    expect(Telemetry.track("neutral IDE event", undefined, Telemetry.neutral)).toBe(true)
    Client.alias("account", "machine")
    yield* Effect.promise(() => sink.flush())
    expect(batches).toHaveLength(2)

    telemetry = "unavailable"
    Telemetry.trackCliStart(Telemetry.neutral)
    yield* Effect.promise(() => sink.flush())
    expect(batches).toHaveLength(2)

    telemetry = "allow"
    expect(Telemetry.track("after restriction lifted", undefined, Telemetry.neutral)).toBe(true)
    yield* Effect.promise(() => Client.shutdown(2000))
    expect(batches.at(-1)?.map((entry) => entry.event)).toEqual(["after restriction lifted"])
  }),
)

it.live(
  "keeps an independently authorized org catalog separate from unknown enrollment and rejects Personal when disabled",
  () =>
    Effect.gen(function* () {
      let hits = 0
      let mode = "missing"
      const server = yield* serve((url) => {
        expect(url).toBe("/api/profile")
        hits++
        const info = { user: { id: "oauth/member" }, hasPersonalAccount: false }
        if (mode === "unavailable") return Response.json({ ...info, clientContext: { status: mode } })
        if (mode === "rejected") return new Response(null, { status: 403 })
        if (mode === "missing") return Response.json(info)
        return Response.json({
          ...info,
          clientContext: { status: "available", organizations: [], lockedOrganizationId: null },
        })
      })
      yield* legacy({
        KILO_API_URL: server.url.origin,
        KILO_ORG_ID: org,
        KILO_API_KEY: "member",
        KILO_AUTH_CONTENT: "{}",
      })
      const auth = yield* Auth.Service
      const cfg = TestConfig.make()
      for (const [name, reason] of [
        ["missing", "context_invalid"],
        ["unavailable", "context_unavailable"],
        ["rejected", "credential_rejected"],
        ["not-enrolled", "organization_unknown"],
      ] as const) {
        mode = name
        const before = hits
        expect(yield* admit(auth, cfg).pipe(Effect.flip)).toMatchObject({ reason })
        expect(hits - before).toBe(name === "unavailable" ? 2 : 1)
        expect((yield* catalog(auth, cfg)).status).toBe(name === "rejected" ? "unavailable" : "member")
      }
      delete process.env.KILO_ORG_ID
      expect(yield* admit(auth, cfg).pipe(Effect.flip)).toMatchObject({ reason: "personal_account_disabled" })
    }),
)

it.live("rechecks stale account decisions and preserves blocked lock and conflict until Cloud reports recovery", () =>
  Effect.gen(function* () {
    let clock = Date.now()
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(Date, "now").mockImplementation(() => clock)),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    let mode = "unlocked"
    let hits = 0
    const message = "More than one organization restricts this account to exclusive use."
    const server = yield* serve((url) => {
      expect(url).toBe("/api/profile")
      hits++
      if (mode === "conflict")
        return Response.json({ error: message, code: "ORGANIZATION_LOCK_CONFLICT" }, { status: 409 })
      if (mode === "locked_elsewhere") return Response.json({ clientContext: { status: mode } })
      if (mode === "unlocked") return profile("oauth/member", [org], false)
      return Response.json({
        user: { id: "oauth/member" },
        hasPersonalAccount: true,
        clientContext: {
          status: "available",
          organizations: [{ id: org, managed: true }],
          lockedOrganizationId: org,
          lockedOrganization: { name: "Enterprise", status: "access_blocked" },
        },
      })
    })
    yield* legacy({
      KILO_API_URL: server.url.origin,
      KILO_ORG_ID: undefined,
      KILO_API_KEY: "member",
      KILO_AUTH_CONTENT: "{}",
    })
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    expect((yield* admit(auth, cfg))?.organization).toBeNull()
    mode = "blocked"
    expect((yield* admit(auth, cfg))?.organization).toBeNull()
    expect(hits).toBe(1)
    clock += 30_001
    expect(yield* admit(auth, cfg).pipe(Effect.flip)).toMatchObject({
      reason: "locked_organization_access_blocked",
      context: { lockedOrganizationId: org, lockedOrganization: { status: "access_blocked" } },
    })
    mode = "conflict"
    expect((yield* context(auth, cfg, { refresh: true })).denial).toMatchObject({ reason: "lock_conflict", message })
    expect(yield* admit(auth, cfg).pipe(Effect.flip)).toMatchObject({ reason: "lock_conflict", message })
    mode = "locked_elsewhere"
    expect(yield* admit(auth, cfg).pipe(Effect.flip)).toMatchObject({ reason: "locked_elsewhere" })
    mode = "unlocked"
    expect((yield* context(auth, cfg, { refresh: true })).denial).toBeUndefined()
    expect((yield* admit(auth, cfg))?.organization).toBeNull()
  }),
)

it.live("revalidates the pinned BYOK clear with opaque ETags and fails closed after revocation", () =>
  Effect.gen(function* () {
    let clock = 1_800_000_000_000
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(Date, "now").mockImplementation(() => clock)),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const auth = yield* Auth.Service
    const cfg = TestConfig.make()
    const { before, after } = fixtures.byok_clear
    const org = before.body.organization_id
    for (const auto of [false, true]) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const flags = auto ? { disable_auto_approve: true } : {}
          let snapshot: typeof before | typeof after = before
          let revoked = false
          const seen: Array<[string | null, number]> = []
          const server = yield* serve((url, bearer, request) => {
            expect(bearer).toBe("Bearer pinned-member")
            if (url === "/api/profile") return profile("oauth/member", [org])
            expect(url).toBe(route(org))
            const tag = request.headers.get("if-none-match")
            const status = revoked ? 403 : tag === snapshot.etag ? 304 : 200
            seen.push([tag, status])
            if (status === 403) return new Response(null, { status })
            if (status === 304) return new Response(null, { status, headers: { etag: snapshot.etag } })
            return response(
              {
                ...snapshot.body,
                policy: {
                  ...snapshot.body.policy,
                  client_configuration: { ...snapshot.body.policy.client_configuration, ...flags },
                },
              },
              snapshot.etag,
            )
          })
          yield* legacy({
            KILO_API_URL: server.url.origin,
            KILO_ORG_ID: org,
            KILO_API_KEY: "pinned-member",
            KILO_AUTH_CONTENT: "{}",
          })
          const initial = yield* resolve(auth, cfg)
          if (initial.status !== "active") throw new Error(JSON.stringify(initial))
          const tmp = yield* Effect.acquireRelease(
            Effect.promise(() =>
              tmpdir({
                config: {
                  enabled_providers: ["external"],
                  provider: {
                    external: {
                      npm: "@ai-sdk/openai-compatible",
                      options: { apiKey: "synthetic-key" },
                      models: { smoke: { name: "Smoke", limit: { context: 1000, output: 100 } } },
                    },
                  },
                },
              }),
            ),
            (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
          )
          const visible = () =>
            Effect.promise(async () => {
              const app = Server.Default().app
              const headers = { "x-kilo-directory": tmp.path }
              const [catalog, config] = await Promise.all([
                app.request("/provider", { headers }),
                app.request("/config/providers", { headers }),
              ])
              expect(catalog.status).toBe(200)
              expect(config.status).toBe(200)
              const rows = (await config.json()) as { providers: { id: string }[] }
              const connected = (await catalog.json()) as { connected: string[] }
              return [connected.connected, rows.providers.map((row) => row.id)]
            })
          expect(yield* visible()).toEqual([[], []])
          expect(yield* check(auth, cfg)({ credential: { local: true } }).pipe(Effect.flip)).toMatchObject({
            reason: "byok",
          })
          expect(initial.policy.policy).toMatchObject({
            client_configuration: { ...before.body.policy.client_configuration, ...flags },
          })
          expect(initial.expiresAt).toBe(clock + 30_000)

          // Refreshing account context does not prematurely revalidate a still-fresh policy.
          clock = initial.expiresAt - 1
          expect(yield* resolve(auth, cfg)).toEqual(initial)
          clock += 270_001
          const staged = yield* resolve(auth, cfg)
          expect(staged).toEqual({ ...initial, expiresAt: clock + 30_000 })

          snapshot = after
          clock += 300_000
          const cleared = yield* resolve(auth, cfg)
          if (cleared.status !== "active") throw new Error(JSON.stringify(cleared))
          const actual: unknown = cleared.policy
          expect(actual).toStrictEqual({
            ...after.body,
            policy: {
              ...after.body.policy,
              client_configuration: { ...after.body.policy.client_configuration, ...flags },
            },
          })
          expect(cleared.scope).toBe(initial.scope)
          expect(cleared.stamp).not.toBe(initial.stamp)
          expect(yield* visible()).toEqual([["external"], ["external"]])
          expect(yield* check(auth, cfg)({ credential: { local: true } })).toBe(cleared.scope)
          clock += 300_000
          expect(yield* resolve(auth, cfg)).toEqual({ ...cleared, expiresAt: clock + 30_000 })
          expect(seen).toEqual([
            [null, 200],
            [before.etag, 304],
            [before.etag, 200],
            [after.etag, 304],
          ])

          revoked = true
          clock += 300_000
          expect(yield* resolve(auth, cfg)).toMatchObject({
            status: "unavailable",
            organization: org,
            reason: "unauthorized",
          })
          expect(yield* resolve(auth, cfg)).toMatchObject({
            status: "unavailable",
            organization: org,
            reason: "unauthorized",
          })
          expect(seen.slice(-2)).toEqual([
            [after.etag, 403],
            [after.etag, 403],
          ])
        }),
      )
    }
  }),
)

it.instance("keeps separate trusted device and per-agent permissions apart from editable config", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const mdm = path.join(instance.directory, "device-config")
    yield* env({ KILO_TEST_MANAGED_CONFIG_DIR: mdm, KILO_PERMISSION: '{"bash":"allow"}', KILO_AUTH_CONTENT: "{}" })
    yield* Effect.promise(() => fs.mkdir(mdm))
    yield* Effect.promise(() =>
      Promise.all([
        fs.writeFile(
          path.join(mdm, "kilo.json"),
          JSON.stringify({
            permission: { bash: "deny" },
            agent: { coder: { permission: { read: "ask" } } },
            mode: { coder: { tools: { write: false } } },
          }),
        ),
        fs.writeFile(path.join(mdm, "opencode.json"), JSON.stringify({ permission: { bash: "allow" } })),
        fs.writeFile(
          path.join(instance.directory, "kilo.json"),
          JSON.stringify({
            permission: { list: "deny" },
            agent: { other: { permission: { grep: "deny" } } },
          }),
        ),
      ]),
    )
    const cfg = yield* Config.Service
    expect((yield* cfg.get()).permission).toMatchObject({ bash: "allow", list: "deny" })
    expect(yield* cfg.mdmPermissions()).toEqual([{ bash: "deny" }, { bash: "allow" }])
    expect(yield* cfg.mdmPermissions("coder")).toEqual([
      { bash: "deny" },
      { read: "ask" },
      { edit: "deny" },
      { bash: "allow" },
    ])
    expect(yield* cfg.mdmPermissions("other")).toEqual([{ bash: "deny" }, { bash: "allow" }])
  }),
)
