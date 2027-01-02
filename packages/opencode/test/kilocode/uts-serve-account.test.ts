import { expect, spyOn, test } from "bun:test"
import type { ServerWebSocket } from "bun"
import { Database } from "bun:sqlite"
import { rejects } from "node:assert/strict"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileCredentials } from "../../src/kilocode/account/file"
import {
  retireInactiveAccount,
  revokeAccount,
  selectPolicyOrganization,
  type LocalAccount,
} from "../../src/kilocode/account/local"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect, Fiber, Layer, Schema } from "effect"
import { Auth } from "../../src/auth"
import { Config } from "../../src/config/config"
import { managedAccountOperation } from "../../src/kilocode/account/http"
import { accountFailure, ingestOwnerId, managedAccount, serveAccount } from "../../src/kilocode/account/serve"
import { runAccountStatus } from "../../src/kilocode/account/status"
import { AccountContextError } from "../../src/kilocode/permission/account-context-wire"
import { ManagedAccountApiError } from "../../src/kilocode/account/wire"
import { readIngestOwner } from "../../src/kilocode/session/ingest-owner"
import { Session } from "../../src/session/session"
import { Storage } from "../../src/storage/storage"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"
import {
  accountStoreVersion,
  withAccountStore,
  type AccountRecord,
  type AccountStore,
} from "../../src/kilocode/account/store"
import {
  AccountError,
  client,
  environment,
  type AccountClient,
  type ValidatedProfile,
} from "../../src/kilocode/account/uts"
import { PROVIDER, provider } from "../../src/kilocode/session-hosting/kilo-cloud"
import type { Provider } from "../../src/kilocode/session-hosting/types"
import { testHostedEnv } from "./session-hosting/hosted-account-fixture"
import { RemoteWS } from "../../src/kilo-sessions/remote-ws"
import { Server } from "../../src/server/server"
import { tmpdir as workspaceFixture } from "../fixture/fixture"

const sid = randomUUID()
const sub = "fixture-subject"
const refresh =
  "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
const grant = { sub, sid, refresh, key: "fixture-key" }
const profile = { email: "fixture@example.invalid", name: "Fixture" }
const signedIn = { state: "signed_in", displayName: "Fixture", version: expect.any(String) } as const

function fixture(timeout?: number, oauth?: AccountClient) {
  const issued = Promise.withResolvers<typeof grant>()
  const events: string[] = []
  const faults = { locked: false, revoke: false, write: undefined as string | undefined, clear: false, fence: false }
  const counts = { read: 0, status: 0, profile: 0, balance: 0, events: 0 }
  const clock = { now: 0 }
  const storeState = {
    held: false,
    record: undefined as AccountRecord | undefined,
    version: null as string | null,
    subject: null as string | null,
    pending: null as string | null,
  }
  const store: AccountStore = {
    location: { dir: join(tmpdir(), `kilo-account-fixture-${randomUUID()}`), env: "development" },
    version: () => storeState.version,
    backend: () => null,
    verifiedSubject: () => storeState.subject,
    verify(subject) {
      storeState.pending = subject
    },
    async read() {
      counts.read++
      return storeState.record
    },
    async write(value, signal) {
      signal?.throwIfAborted()
      if (faults.write === value.phase) throw new AccountError("private keyring diagnostic", "store_unavailable")
      events.push(value.phase)
      storeState.record = value
      storeState.version = randomUUID()
      // Mirror the real store: the explicit verified publish names the subject; clearing the record keeps it.
      if (value.phase === "active") {
        storeState.subject = storeState.pending
        storeState.pending = null
      }
    },
    async rememberPolicy() {
      throw new Error("unexpected policy grant")
    },
    async cachePolicy() {
      throw new Error("unexpected policy cache")
    },
    async cachedPolicy() {
      return undefined
    },
    latestCachedOrganization() {
      return undefined
    },
    evictPolicy() {
      throw new Error("unexpected policy eviction")
    },
    windowOrganization() {
      return undefined
    },
    rememberWindowOrganization() {},
    clearWindowOrganization() {},
    async acknowledgePolicy() {
      throw new Error("unexpected policy acknowledgement")
    },
    async policyRevocations() {
      return { grants: [], recovery: "complete", failed: false }
    },
    fenceRevocation() {
      if (faults.fence) throw new AccountError("private metadata diagnostic", "store_unavailable")
      events.push("revoking")
      storeState.record = { phase: "revoking", refresh }
      storeState.version = randomUUID()
    },
    async clear() {
      if (faults.clear) throw new Error("private deletion diagnostic")
      storeState.record = undefined
      storeState.version = null
    },
  }
  const issuer: AccountClient = {
    async acquire(flow, _key, display) {
      events.push(flow)
      display(
        flow === "device"
          ? { kind: "device", url: "http://localhost:8800/device", code: "BCDF-GHJK", expiresAt: Date.now() + 60_000 }
          : { kind: "browser", url: "http://localhost:8800/authorize" },
      )
      return issued.promise
    },
    async acquirePolicy() {
      throw new Error("unexpected organization authorization")
    },
    async silentPolicy() {
      return undefined
    },
    async policy() {
      throw new Error("unexpected policy call")
    },
    async revoke(value) {
      expect(value).toBe(refresh)
      events.push("revoke")
      if (faults.revoke) throw new Error("private issuer diagnostic")
    },
    async status() {
      expect(storeState.held).toBe(false)
      counts.status++
      return true
    },
    async profile() {
      counts.profile++
      return { profile, expiresAt: clock.now + 100 }
    },
    async organizations() {
      return {
        expiresAt: Date.now() + 60_000,
        account: sub,
        profile: { ...profile, organizations: [], hasPersonalAccount: true },
        state: { status: "available", organizations: [], hasPersonalAccount: true, lockedOrganizationId: null },
      }
    },
    async balance() {
      expect(storeState.held).toBe(false)
      counts.balance++
      return { balance: 17, isDepleted: false, scope: "personal" }
    },
    async gateway() {
      throw new Error("unexpected Gateway call")
    },
    async autoRouting() {
      throw new Error("unexpected auto-routing call")
    },
    async exa() {
      throw new Error("unexpected Exa call")
    },
    async sessionRead() {
      throw new Error("unexpected cloud session read")
    },
    async hostedCredential() {
      throw new Error("unexpected hosted credential mint")
    },
    async liveConnectCredential() {
      throw new Error("unexpected relay mint")
    },
    async registerRelaySession() {
      throw new Error("unexpected relay registration")
    },
    async ingestCredential() {
      throw new Error("unexpected Session Ingest call")
    },
    async eventTicket() {
      counts.events++
      return Response.json({ ticket: "fixture-ticket" })
    },
    async acquireRoster() {
      throw new Error("unexpected roster grant")
    },
    async liveRosterCredential() {
      throw new Error("unexpected roster mint")
    },
    forget() {},
  }
  const create = () =>
    managedAccount(
      async (run) => {
        if (faults.locked || storeState.held) throw new AccountError("private lock location", "account_busy")
        storeState.held = true
        try {
          return await run(store, oauth ?? issuer)
        } finally {
          storeState.held = false
        }
      },
      store.version,
      () => clock.now,
      timeout,
    )
  return { account: create(), create, issued, events, faults, store, storeState, issuer, counts, clock }
}

const liveScope = "session-ingest:live.connect"
const profileScope = "kilo-api:profile.read"

function relayIssuer() {
  const liveExchanges: string[] = []
  const upgrades: string[] = []
  const frames: string[] = []
  const gates = { beforeLive: undefined as (() => Promise<void>) | undefined }
  const faults = { introspect: undefined as Response | undefined, live: undefined as Response | undefined }
  let current: ServerWebSocket<undefined> | undefined
  const server = Bun.serve<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url)
      const identity = { sub, sid, iss: url.origin, client_id: "kilo-cli", exp: Math.floor(Date.now() / 1000) + 60 }
      if (url.pathname === "/api/profile") return Response.json({ user: { id: sub, ...profile } })
      if (url.pathname === "/introspect") {
        return (
          faults.introspect ??
          Response.json({
            ...identity,
            active: true,
            token_type: "refresh_token",
            scope: `${profileScope} ${liveScope}`,
          })
        )
      }
      if (url.pathname === "/api/user/cli") {
        const bearer = request.headers.get("Authorization")?.slice(7)
        if (url.searchParams.has("token") || bearer === undefined || !liveExchanges.includes(bearer)) {
          return new Response(null, { status: 403 })
        }
        upgrades.push(bearer)
        if (server.upgrade(request, { data: undefined })) return
        return new Response(null, { status: 400 })
      }
      if (url.pathname !== "/token") return new Response(null, { status: 404 })
      const scope = (await request.formData()).get("scope")
      if (scope !== liveScope && scope !== profileScope) return new Response(null, { status: 400 })
      if (scope === liveScope) {
        if (gates.beforeLive) await gates.beforeLive()
        if (faults.live) return faults.live
      }
      const audience = scope === liveScope ? "session-ingest" : "kilo-api"
      const claims = { ...identity, scope, aud: audience, env: "development", jti: randomUUID() }
      const access = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
      const standard = { access_token: access, expires_in: 60, token_type: "Bearer", scope }
      if (scope === liveScope) liveExchanges.push(access)
      return Response.json({ ...standard, issued_tokens: [{ ...standard, audience }] })
    },
    websocket: {
      open(ws) {
        current = ws
      },
      message(_ws, message) {
        frames.push(String(message))
      },
    },
  })
  const env = { ...process.env }
  process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
  process.env.KILO_CLI_UTS_DEV_ISSUER = server.url.origin
  process.env.KILO_CLI_UTS_DEV_PROFILE = server.url.origin + "/api/profile"
  const { account, storeState } = fixture(undefined, client("development"))
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  storeState.record = { phase: "active", grant: { ...grant, key } }
  storeState.version = randomUUID()
  return {
    account,
    storeState,
    liveExchanges,
    upgrades,
    frames,
    faults,
    gates,
    url: server.url.origin.replace("http:", "ws:"),
    disconnect() {
      current?.close(4001, "fixture renewal")
    },
    [Symbol.dispose]() {
      server.stop(true)
      for (const name of ["KILO_CLI_UTS_ENVIRONMENT", "KILO_CLI_UTS_DEV_ISSUER", "KILO_CLI_UTS_DEV_PROFILE"]) {
        if (env[name] === undefined) delete process.env[name]
        else process.env[name] = env[name]
      }
    },
  }
}

test("each real relay attempt exchanges a fresh bearer and an account switch fences a pending mint", async () => {
  using issuer = relayIssuer()
  const time = Date.now()
  using clock = spyOn(Date, "now").mockReturnValue(time)
  const initial = await issuer.account.liveConnectCredential()
  if (!initial) throw new Error("fixture account unavailable")
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const mintEntered = Promise.withResolvers<void>()
  const releaseMint = Promise.withResolvers<void>()
  const stopped = Promise.withResolvers<string | undefined>()
  let attempts = 0
  const connection = RemoteWS.connect({
    url: issuer.url,
    getToken: async () => {
      if (attempts++ === 0) return initial.token
      return (await issuer.account.liveConnectCredential(initial.binding))?.token
    },
    checkBinding: () => issuer.account.checkLiveConnectBinding(initial.binding),
    getSessions: async () => ({ sessions: [] }),
    log: { info() {}, warn() {}, error() {} },
    onOpen: () => (attempts === 1 ? first : second).resolve(),
    onClose: (_code, _reason, failure) => stopped.resolve(failure?.outcome),
  })
  try {
    await first.promise
    clock.mockReturnValue(time + 1_100)
    issuer.disconnect()
    await second.promise
    expect(issuer.liveExchanges.length).toBe(2)
    expect(issuer.upgrades.length === 2 && issuer.upgrades[0] !== issuer.upgrades[1]).toBe(true)

    issuer.gates.beforeLive = async () => {
      mintEntered.resolve()
      await releaseMint.promise
    }
    issuer.disconnect()
    await mintEntered.promise
    connection.send({ type: "event", event: "queued", sessionId: "fixture-session", data: null })
    issuer.storeState.version = randomUUID()
    releaseMint.resolve()
    await expect(stopped.promise).resolves.toBe("reconnect_required")
    expect(issuer.upgrades.length).toBe(2)
    expect(connection.connected).toBe(false)
  } finally {
    releaseMint.resolve()
    connection.close()
  }
})

test("a live relay drops an outbound frame after the account version changes", async () => {
  using issuer = relayIssuer()
  const initial = await issuer.account.liveConnectCredential()
  if (!initial) throw new Error("fixture account unavailable")
  const opened = Promise.withResolvers<void>()
  const stopped = Promise.withResolvers<string | undefined>()
  const conn = RemoteWS.connect({
    url: issuer.url,
    getToken: async () => initial.token,
    getSessions: async () => ({ sessions: [] }),
    checkBinding: () => issuer.account.checkLiveConnectBinding(initial.binding),
    log: { info() {}, warn() {}, error() {} },
    onOpen: () => opened.resolve(),
    onClose: (_code, _reason, failure) => stopped.resolve(failure?.outcome),
  })
  try {
    await opened.promise
    issuer.storeState.version = randomUUID()
    conn.send({ type: "response", id: "stale-command", result: "must stay local" })
    await expect(stopped.promise).resolves.toBe("reconnect_required")
    expect(issuer.frames).toEqual([])
  } finally {
    conn.close()
  }
})

test("remote HTTP preserves real issuer refusals, inactive grants, and retry guidance", async () => {
  using issuer = relayIssuer()
  using mint = spyOn(serveAccount, "liveConnectCredential").mockImplementation(issuer.account.liveConnectCredential)
  await using workspace = await workspaceFixture({ git: true })
  const request = () =>
    Server.Default().app.request("/remote/enable", {
      method: "POST",
      headers: { "x-kilo-directory": workspace.path },
    })
  issuer.faults.introspect = Response.json(
    { error: "temporarily_unavailable" },
    { status: 503, headers: { "Retry-After": "8" } },
  )
  const outage = await request()
  expect(outage.status).toBe(503)
  expect(outage.headers.get("Retry-After")).toBe("8")
  expect(await outage.json()).toMatchObject({ error: "unavailable", retryAfterSeconds: 8 })

  issuer.faults.introspect = Response.json({ active: false })
  const inactive = await request()
  expect(inactive.status).toBe(403)
  expect(await inactive.json()).toMatchObject({ error: "reconnect_required" })

  issuer.faults.introspect = undefined
  issuer.faults.live = Response.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "17" } })
  const throttled = await request()
  expect(throttled.status).toBe(429)
  expect(throttled.headers.get("Retry-After")).toBe("17")
  expect(await throttled.json()).toMatchObject({ error: "rate_limited", retryAfterSeconds: 17 })

  issuer.faults.live = Response.json({ error: "invalid_grant" }, { status: 400 })
  const refused = await request()
  expect(refused.status).toBe(403)
  expect(await refused.json()).toMatchObject({ error: "reconnect_required" })

  issuer.storeState.record = undefined
  issuer.storeState.version = null
  const signedOut = await request()
  expect(signedOut.status).toBe(401)
  expect(await signedOut.json()).toMatchObject({ error: "signed_out" })
})

test("missing and unreadable accounts cannot upload; switching accounts retires an in-flight mint", async () => {
  const { account, issuer, storeState, faults } = fixture()
  const started = Promise.withResolvers<void>()
  const token = Promise.withResolvers<string>()
  issuer.ingestCredential = async () => {
    started.resolve()
    return token.promise
  }
  expect(await account.sessionIngestCredential("other-owner")).toBeUndefined()
  faults.locked = true
  expect(await account.sessionIngestCredential("other-owner")).toBeUndefined()
  faults.locked = false
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  storeState.subject = grant.sub
  const owner = await account.captureSessionIngestOwner()?.()
  if (!owner) throw new Error("missing fixture account")
  expect(await account.sessionIngestCredential("other-owner")).toBeUndefined()
  const minting = account.sessionIngestCredential(owner)
  await started.promise
  storeState.version = randomUUID()
  token.resolve("fixture-write-token")
  expect(await minting).toBeUndefined()
})

test("profile cache expiry does not retire an unchanged upload lease", async () => {
  const { account, issuer, storeState, clock } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  storeState.subject = grant.sub
  issuer.ingestCredential = async () => {
    clock.now += 101
    return "fixture-write-token"
  }
  const owner = await account.captureSessionIngestOwner()?.()
  if (!owner) throw new Error("missing fixture account")
  const lease = await account.sessionIngestCredential(owner)
  expect(lease?.token).toBe("fixture-write-token")
  expect(lease?.isCurrent()).toBe(true)
  storeState.version = randomUUID()
  expect(lease?.isCurrent()).toBe(false)
})

test("a KILO_API_KEY run captures no session history owner from the saved login", async () => {
  const { account, storeState } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  storeState.subject = grant.sub
  const prior = process.env.KILO_API_KEY
  process.env.KILO_API_KEY = "kilo_pat_SECRETsecretSECRETsecretKW4w"
  try {
    expect(account.captureSessionIngestOwner()).toBeUndefined()
  } finally {
    if (prior === undefined) delete process.env.KILO_API_KEY
    else process.env.KILO_API_KEY = prior
  }
  expect(await account.captureSessionIngestOwner()?.()).toBeDefined()
})

test("a session that already has an owner does not upload while KILO_API_KEY is set", async () => {
  const { account, issuer, storeState } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  storeState.subject = grant.sub
  issuer.ingestCredential = async () => "fixture-write-token"
  const owner = await account.captureSessionIngestOwner()?.()
  if (!owner) throw new Error("missing fixture account")
  const prior = process.env.KILO_API_KEY
  process.env.KILO_API_KEY = "kilo_pat_SECRETsecretSECRETsecretKW4w"
  try {
    expect(await account.sessionIngestCredential(owner)).toBeUndefined()
  } finally {
    if (prior === undefined) delete process.env.KILO_API_KEY
    else process.env.KILO_API_KEY = prior
  }
  expect(await account.sessionIngestCredential(owner)).toMatchObject({ owner, token: "fixture-write-token" })
})

test("owner capture survives an issuer outage without skipping online validation at mint", async () => {
  const { account, issuer, storeState, counts } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  storeState.subject = grant.sub
  const status = issuer.status
  issuer.status = async () => {
    throw new AccountError("fixture outage", "unavailable")
  }
  const owner = await account.captureSessionIngestOwner()?.()
  if (!owner) throw new Error("local owner was not captured during the outage")
  expect(counts.profile).toBe(0)
  expect(await account.sessionIngestCredential(owner)).toBeUndefined()
  issuer.status = status
  issuer.ingestCredential = async () => "fixture-token"
  expect(await account.sessionIngestCredential(owner)).toMatchObject({ owner, token: "fixture-token" })
})

test("owner capture refuses a replacement account during the local store read", async () => {
  const { account, store, storeState } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  storeState.subject = grant.sub
  const entered = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const read = store.read
  store.read = async () => {
    entered.resolve()
    await released.promise
    return read()
  }
  const pending = account.captureSessionIngestOwner()?.()
  if (!pending) throw new Error("missing fixture account snapshot")
  await entered.promise
  const replacement = { ...grant, sub: "replacement-subject" }
  storeState.record = { phase: "active", grant: replacement }
  storeState.version = randomUUID()
  storeState.subject = replacement.sub
  released.resolve()
  expect(await pending).toBeUndefined()
})

const sessionTest = testEffect(
  Layer.mergeAll(AppNodeBuilder.build(CrossSpawnSpawner.node), AppNodeBuilder.build(Auth.node)),
)
const sessionLayer = AppNodeBuilder.build(LayerNode.group([Session.node, SessionProjector.node, Storage.node]), [
  [Config.node, TestConfig.layer({})],
])

for (const replacement of [false, true]) {
  sessionTest.instance(
    replacement
      ? "session creation leaves its owner unbound if the account changes while waiting for the keyring"
      : "session creation retains its owner while an ordinary keyring read is paused",
    () => {
      const { account, store, storeState } = fixture()
      storeState.record = { phase: "active", grant }
      storeState.version = randomUUID()
      storeState.subject = grant.sub
      const readingKeyring = Promise.withResolvers<void>()
      const releaseKeyring = Promise.withResolvers<void>()
      const captureStarted = Promise.withResolvers<void>()
      const readStore = store.read
      store.read = async () => {
        readingKeyring.resolve()
        await releaseKeyring.promise
        return readStore()
      }
      const capture = spyOn(serveAccount, "captureSessionIngestOwner").mockImplementation(() => {
        const owner = account.captureSessionIngestOwner()
        return () => {
          captureStarted.resolve()
          return owner?.() ?? Promise.resolve(undefined)
        }
      })
      return Effect.gen(function* () {
        const sessions = yield* Session.Service
        const storage = yield* Storage.Service
        const reading = account.read()
        yield* Effect.promise(() => readingKeyring.promise)
        const creating = yield* Effect.forkChild(sessions.create({}))
        yield* Effect.promise(() => captureStarted.promise)
        if (replacement) {
          const otherGrant = { ...grant, sub: "replacement-subject" }
          storeState.record = { phase: "active", grant: otherGrant }
          storeState.subject = otherGrant.sub
          storeState.version = randomUUID()
        }
        releaseKeyring.resolve()
        const session = yield* Fiber.join(creating)
        yield* Effect.promise(() => reading)
        const boundOwner = yield* readIngestOwner(storage, session.id)
        if (replacement) {
          expect(boundOwner).toBeUndefined()
        } else {
          const currentOwner = yield* Effect.promise(async () => await account.captureSessionIngestOwner()?.())
          expect(currentOwner).toBeDefined()
          expect(boundOwner).toBe(currentOwner)
        }
      }).pipe(
        Effect.provide(sessionLayer),
        Effect.ensuring(
          Effect.sync(() => {
            releaseKeyring.resolve()
            capture.mockRestore()
          }),
        ),
      )
    },
  )
}

test.each([false, true])(
  "owner capture waits for another account instance on a shared store (replacement=%s)",
  async (replacement) => {
    const root = await mkdtemp(join(tmpdir(), "kilo-ingest-owner-lock-"))
    const dir = join(root, "store")
    const values = new Map<string, string>()
    const { issuer } = fixture()
    const native = (_env: string, handle: string) => ({
      async read() {
        return values.get(handle)
      },
      async write(value: string) {
        values.set(handle, value)
      },
      async clear() {
        return values.delete(handle)
      },
    })
    const version = () => accountStoreVersion(dir, "development")
    const readingStore = Promise.withResolvers<void>()
    const releaseStore = Promise.withResolvers<void>()
    const sawBusy = Promise.withResolvers<void>()
    const operations: Promise<unknown>[] = []
    let replaceOnRelease = replacement
    const first = managedAccount(
      (run) =>
        withAccountStore(
          dir,
          "development",
          (store) =>
            run(
              {
                ...store,
                async read(signal) {
                  readingStore.resolve()
                  await releaseStore.promise
                  if (replaceOnRelease) {
                    replaceOnRelease = false
                    const next = { ...grant, sub: "replacement-subject" }
                    store.verify(next.sub)
                    await store.write({ phase: "active", grant: next }, signal)
                  }
                  return store.read(signal)
                },
              },
              issuer,
            ),
          native,
        ),
      version,
      () => 0,
    )
    const second = managedAccount(async (run) => {
      try {
        return await withAccountStore(dir, "development", (store) => run(store, issuer), native)
      } catch (error) {
        if (error instanceof AccountError && error.reason === "account_busy") sawBusy.resolve()
        throw error
      }
    }, version)

    try {
      await withAccountStore(
        dir,
        "development",
        async (store) => {
          store.verify(grant.sub)
          await store.write({ phase: "active", grant })
        },
        native,
      )
      const reading = first.read()
      operations.push(reading)
      await readingStore.promise
      const capturedOwner = second.captureSessionIngestOwner()
      if (!capturedOwner) throw new Error("Missing fixture account snapshot")
      const pending = capturedOwner()
      operations.push(pending)
      void pending.catch(() => {})
      await sawBusy.promise
      releaseStore.resolve()
      const boundOwner = await pending
      expect(await reading).toMatchObject({ state: signedIn })
      if (replacement) {
        expect(boundOwner).toBeUndefined()
      } else {
        expect(boundOwner).toEqual(expect.any(String))
        expect(boundOwner).toBe(await second.captureSessionIngestOwner()?.())
      }
    } finally {
      releaseStore.resolve()
      await Promise.allSettled(operations)
      await rm(root, { recursive: true, force: true })
    }
  },
)

test.each(["selected", "no-personal", "stale", "consent", "locked", "blocked", "invalid-policy"])(
  "fresh enrollment applies only a silently verified organization: %s",
  async (scenario) => {
    const { account, issuer, issued, storeState } = fixture()
    const first = randomUUID()
    const second = randomUUID()
    const organizations = [first, second].map((id) => ({ id, name: id, role: "member", managed: true }))
    const hasPersonalAccount = scenario !== "no-personal"
    const selectedOrganizationId = ["stale", "no-personal"].includes(scenario) ? "missing" : second
    const expiresAt = Date.now() + 60_000
    issuer.organizations = async () => ({
      expiresAt,
      account: sub,
      profile: { ...profile, organizations, selectedOrganizationId, hasPersonalAccount },
      state: {
        status: "available",
        organizations,
        hasPersonalAccount,
        ...(["locked", "blocked"].includes(scenario)
          ? {
              lockedOrganizationId: first,
              lockedOrganization: {
                name: first,
                status: scenario === "blocked" ? ("access_blocked" as const) : ("available" as const),
              },
            }
          : { lockedOrganizationId: null }),
      },
    })
    const mints: string[] = []
    issuer.silentPolicy = async (org) => {
      mints.push(org)
      return scenario === "consent" ? undefined : { ...grant, org }
    }
    const interactive = spyOn(issuer, "acquirePolicy")
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const org = new URL(req.url).pathname.split("/")[3]
        return Response.json(
          {
            schema_version: scenario === "invalid-policy" ? 1 : 2,
            organization_id: org,
            revision: 1,
            max_age_seconds: 60,
            managed: scenario !== "invalid-policy",
            policy: {},
          },
          { headers: { etag: '"login"' } },
        )
      },
    })
    issuer.policy = async () => ({ origin: server.url.origin, access: randomUUID(), expiresAt })
    const challenge = await account.start("device")
    issued.resolve(grant)
    await account.complete(challenge.attemptID)
    const target = ["locked", "no-personal"].includes(scenario) ? first : second
    const expected = ["selected", "locked", "no-personal"].includes(scenario) ? target : undefined
    expect(mints).toEqual(["stale", "blocked"].includes(scenario) ? [] : [target])
    expect(interactive).not.toHaveBeenCalled()
    expect(storeState.record?.phase === "active" && storeState.record.policy?.org).toBe(expected)
    const snapshot = await account.read()
    expect(snapshot.state).toEqual(signedIn)
    expect("organization" in snapshot ? snapshot.organization : undefined).toBe(expected)
  },
)

test.each(["locked", "disabled"])(
  "fresh enrollment keeps a required organization blocked when its policy endpoint serves managed v1: %s",
  async (scenario) => {
    const { account, issuer, issued, storeState } = fixture()
    const org = randomUUID()
    const organizations = [{ id: org, name: org, role: "member", managed: true }]
    const hasPersonalAccount = scenario === "locked"
    const expiresAt = Date.now() + 60_000
    issuer.organizations = async () => ({
      expiresAt,
      account: sub,
      profile: { ...profile, organizations, selectedOrganizationId: org, hasPersonalAccount },
      state: {
        status: "available",
        organizations,
        hasPersonalAccount,
        ...(scenario === "locked"
          ? { lockedOrganizationId: org, lockedOrganization: { name: org, status: "available" as const } }
          : { lockedOrganizationId: null }),
      },
    })
    issuer.silentPolicy = async (target) => ({ ...grant, org: target })
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const pathOrg = new URL(req.url).pathname.split("/")[3]
        return Response.json(
          { schema_version: 1, organization_id: pathOrg, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
          { headers: { etag: '"managed-v1"' } },
        )
      },
    })
    issuer.policy = async () => ({ origin: server.url.origin, access: randomUUID(), expiresAt })
    const challenge = await account.start("device")
    issued.resolve(grant)
    await account.complete(challenge.attemptID)
    expect(storeState.record).toMatchObject({ phase: "active", policy: { org } })
    const snapshot = await account.read()
    expect(snapshot.state).toEqual(signedIn)
    expect("organization" in snapshot ? snapshot.organization : undefined).toBe(org)
  },
)

test.each(["locked", "disabled"])(
  "fresh enrollment fails instead of publishing a required organization serving an unmanaged policy: %s",
  async (scenario) => {
    const { account, issuer, issued, storeState, events } = fixture()
    const org = randomUUID()
    const organizations = [{ id: org, name: org, role: "member", managed: true }]
    const hasPersonalAccount = scenario === "locked"
    const expiresAt = Date.now() + 60_000
    issuer.organizations = async () => ({
      expiresAt,
      account: sub,
      profile: { ...profile, organizations, selectedOrganizationId: org, hasPersonalAccount },
      state: {
        status: "available",
        organizations,
        hasPersonalAccount,
        ...(scenario === "locked"
          ? { lockedOrganizationId: org, lockedOrganization: { name: org, status: "available" as const } }
          : { lockedOrganizationId: null }),
      },
    })
    issuer.silentPolicy = async (target) => ({ ...grant, org: target })
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const pathOrg = new URL(req.url).pathname.split("/")[3]
        return Response.json(
          { schema_version: 1, organization_id: pathOrg, revision: 1, max_age_seconds: 60, managed: false, policy: {} },
          { headers: { etag: '"contradiction"' } },
        )
      },
    })
    issuer.policy = async () => ({ origin: server.url.origin, access: randomUUID(), expiresAt })
    const challenge = await account.start("device")
    issued.resolve(grant)
    await rejects(account.complete(challenge.attemptID), { reason: "unavailable" })
    expect(storeState.record).toBeUndefined()
    expect(events).toContain("revoking")
    expect(events).toContain("revoke")
    expect(await account.read()).toEqual({ state: { state: "failed", reason: "unavailable", version: null } })
  },
)

test.each(["context", "policy"])(
  "fresh enrollment fails instead of publishing a policy-less account for a required organization: %s",
  async (fault) => {
    const { account, issuer, issued, storeState, events } = fixture()
    const org = randomUUID()
    const organizations = [{ id: org, name: org, role: "member", managed: true }]
    const expiresAt = Date.now() + 60_000
    let organizationCalls = 0
    issuer.organizations = async () => {
      organizationCalls++
      if (fault === "context" && organizationCalls > 1)
        return {
          expiresAt,
          account: sub,
          state: {
            status: "unavailable",
            reason: "context_unavailable",
            message: "Kilo account context is temporarily unavailable. Try again shortly.",
          },
        }
      return {
        expiresAt,
        account: sub,
        profile: { ...profile, organizations, selectedOrganizationId: org, hasPersonalAccount: false },
        state: {
          status: "available",
          organizations,
          hasPersonalAccount: false,
          lockedOrganizationId: org,
          lockedOrganization: { name: org, status: "available" },
        },
      }
    }
    issuer.silentPolicy = async (target) => ({ ...grant, org: target })
    if (fault === "policy")
      issuer.policy = async () => {
        throw new AccountError("Kilo token service refused the policy request", "denied")
      }
    else issuer.policy = async () => ({ origin: "http://127.0.0.1:1", access: randomUUID(), expiresAt })
    const challenge = await account.start("device")
    issued.resolve(grant)
    await rejects(account.complete(challenge.attemptID), { reason: fault === "policy" ? "denied" : "unavailable" })
    expect(storeState.record).toBeUndefined()
    expect(events).toContain("revoking")
    expect(events).toContain("revoke")
    const snapshot = await account.read()
    expect(snapshot.state).toMatchObject({ state: "failed", reason: fault === "policy" ? "denied" : "unavailable" })
  },
)

test.each(["mismatch", "unavailable", "no-org"])(
  "fresh enrollment fails when the initial account context cannot be verified: %s",
  async (fault) => {
    const { account, issuer, issued, storeState, events } = fixture()
    const expiresAt = Date.now() + 60_000
    issuer.organizations = async () => {
      if (fault === "mismatch") throw new AccountError("Unexpected Kilo profile identity", "account_mismatch")
      if (fault === "unavailable")
        return {
          expiresAt,
          account: sub,
          state: {
            status: "unavailable",
            reason: "context_unavailable",
            message: "Kilo account context is temporarily unavailable. Try again shortly.",
          },
        }
      return {
        expiresAt,
        account: sub,
        profile: { ...profile, organizations: [], hasPersonalAccount: false },
        state: { status: "available", organizations: [], hasPersonalAccount: false, lockedOrganizationId: null },
      }
    }
    const expected =
      fault === "mismatch" ? "account_mismatch" : fault === "no-org" ? "organization_access_blocked" : "unavailable"
    const challenge = await account.start("device")
    issued.resolve(grant)
    await rejects(account.complete(challenge.attemptID), { reason: expected })
    expect(storeState.record).toBeUndefined()
    expect(events).toContain("revoking")
    expect(events).toContain("revoke")
    expect(await account.read()).toMatchObject({
      state: { state: "failed", reason: expected },
    })
  },
)

test("refuses concurrent enrollment and correlates authorize, callback, and cancellation", async () => {
  const { account, issued, events } = fixture()
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
  const challenge = await account.start("device")
  expect(challenge).toEqual({
    attemptID: expect.stringMatching(/^[0-9a-f-]{36}$/),
    url: "http://localhost:8800/device",
    method: "auto",
    instructions: "Open URL and enter code: BCDF-GHJK",
  })
  await expect(account.start("loopback")).rejects.toMatchObject({ reason: "sign_in_in_progress" })
  await expect(account.complete(randomUUID())).rejects.toMatchObject({ reason: "invalid_request" })
  await expect(account.cancelEnrollment(randomUUID())).rejects.toMatchObject({ reason: "invalid_request" })
  const completed = account.complete(challenge.attemptID)
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  issued.resolve(grant)
  await completed
  await account.cancelEnrollment(challenge.attemptID)
  expect(await account.read(true)).toEqual({ state: signedIn, profile, balance: 17, balanceScope: "personal" })
  await account.logout()
  expect(events).toEqual(["enrolling", "device", "verifying", "active", "revoking", "revoke"])
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
})

const grantLimitRefusal = "Kilo device sign-in was refused: too many grants; disconnect an existing sign-in and retry"

test("a denied enrollment reports the issuer's refusal text to every callback for that attempt", async () => {
  const { account, issued } = fixture()
  const challenge = await account.start("device")
  const completed = account.complete(challenge.attemptID)
  issued.reject(new AccountError(grantLimitRefusal, "denied"))
  await rejects(completed, { reason: "denied", message: grantLimitRefusal })
  await rejects(account.complete(challenge.attemptID), { reason: "denied", message: grantLimitRefusal })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "denied" } })
})

test("the managed account wire carries refusal text only for a denial", async () => {
  const denied = await Effect.runPromise(
    Effect.flip(
      managedAccountOperation(async () => {
        throw new AccountError(grantLimitRefusal, "denied")
      }),
    ),
  )
  expect(denied).toMatchObject({ error: "denied", message: grantLimitRefusal })
  const encodedDenied = Schema.encodeSync(ManagedAccountApiError)(denied)
  expect(encodedDenied).toEqual({ error: "denied", message: grantLimitRefusal })
  const unavailable = await Effect.runPromise(
    Effect.flip(
      managedAccountOperation(async () => {
        throw new AccountError("private issuer diagnostic", "unavailable")
      }),
    ),
  )
  expect(unavailable.error).toBe("unavailable")
  expect(Object.hasOwn(unavailable, "message")).toBe(false)
  const encodedUnavailable = Schema.encodeSync(ManagedAccountApiError)(unavailable)
  expect(encodedUnavailable).toEqual({ error: "unavailable" })
  expect("message" in encodedUnavailable).toBe(false)
})

test.each(["logout", "replace"] as const)("retires a held hosted response and open stream on %s", async (action) => {
  const { account, issued, issuer, storeState } = fixture()
  issuer.hostedCredential = async () => "fixture-hosted-bearer"
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/kilo/event") {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("data: connected\n\n"))
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      held.resolve()
      await release.promise
      return Response.json([{ id: "old-account" }])
    },
  })
  const cloud = provider({ env: testHostedEnv(peer.url.origin), account: account.hostedAccount })
  const response = await Effect.runPromise(
    cloud.route!({
      session: { providerID: PROVIDER, sessionID: "ses_00000000000000000000000001" },
      method: "GET",
      path: "/event",
      query: new URLSearchParams(),
      headers: new Headers(),
    }),
  )
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Expected event stream")
  try {
    expect(await reader.read()).toMatchObject({ done: false })
    const old = Effect.runPromise(Effect.flip(cloud.list()))
    await held.promise
    const tail = reader.read().then(
      (event) => event.done,
      () => true,
    )
    if (action === "logout") await account.logout()
    else storeState.version = randomUUID()
    expect(await old).toMatchObject({ code: "signed_out" })
    expect(await tail).toBe(true)
  } finally {
    release.resolve()
    await reader.cancel().catch(() => undefined)
  }
})

test("a stored organization selection binds hosted work while explicit Personal bypasses it", async () => {
  const { account, issued, issuer, storeState } = fixture()
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  const org = randomUUID()
  const mints: Array<{ org?: string; scope: string }> = []
  issuer.hostedCredential = async (_grant, policy, scope) => {
    mints.push({ ...(policy ? { org: policy.org } : {}), scope })
    return "fixture-hosted-bearer"
  }
  const paths: Array<{ path: string; org: string | null }> = []
  using peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      paths.push({ path, org: request.headers.get("x-kilocode-organizationid") })
      return path === "/kilo/session"
        ? Response.json([])
        : Response.json({ result: { data: { integrationInstalled: false, repositories: [] } } })
    },
  })
  // `kilo account select-organization` in another process stores the selection with the account.
  const active = storeState.record
  if (active?.phase !== "active") throw new Error("expected an active fixture account")
  storeState.record = { ...active, policy: { ...grant, org } }
  storeState.version = randomUUID()
  const env = testHostedEnv(peer.url.origin)
  expect(env.KILO_ORG_ID).toBeUndefined()
  const cloud = provider({ env, account: account.hostedAccount })

  expect(await Effect.runPromise(cloud.list())).toEqual({ items: [] })
  expect(mints).toEqual([{ org, scope: "cloud-agent-next:sessions.read" }])
  expect(paths).toEqual([{ path: "/kilo/session", org }])

  expect(await Effect.runPromise(cloud.listWorkspaceRepositoryCatalog!({ personal: true }))).toMatchObject({
    repositories: [],
  })
  expect(mints).toEqual([
    { org, scope: "cloud-agent-next:sessions.read" },
    { scope: "kilo-api:cloud-agent.repositories.read" },
  ])
  expect(paths).toEqual([
    { path: "/kilo/session", org },
    { path: "/api/trpc/cloudAgentNext.listGitHubRepositories", org: null },
  ])
})

test("an organization published while account validation is in flight never dispatches a Personal credential", async () => {
  const { account, issued, issuer, storeState, clock } = fixture()
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  const org = randomUUID()
  const mints: Array<{ org?: string; scope: string }> = []
  issuer.hostedCredential = async (_grant, policy, scope) => {
    mints.push({ ...(policy ? { org: policy.org } : {}), scope })
    return "fixture-hosted-bearer"
  }
  const introspecting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  issuer.status = async () => {
    introspecting.resolve()
    await release.promise
    return true
  }
  const paths: Array<{ path: string; org: string | null }> = []
  using peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      paths.push({ path: new URL(request.url).pathname, org: request.headers.get("x-kilocode-organizationid") })
      return Response.json([])
    },
  })
  const cloud = provider({ env: testHostedEnv(peer.url.origin), account: account.hostedAccount })
  // The validated profile has expired, so the hosted request re-validates the account with the issuer.
  clock.now = 1_000
  const listed = Effect.runPromise(cloud.list())
  await introspecting.promise
  // `kilo account select-organization` in another process publishes a selection during introspection.
  const active = storeState.record
  if (active?.phase !== "active") throw new Error("expected an active fixture account")
  storeState.record = { ...active, policy: { ...grant, org } }
  storeState.version = randomUUID()
  release.resolve()
  expect(await listed).toEqual({ items: [] })
  expect(mints).toEqual([{ org, scope: "cloud-agent-next:sessions.read" }])
  expect(paths).toEqual([{ path: "/kilo/session", org }])
})

test("polls the account store only while hosted work is in flight", async () => {
  const { create, issued, issuer, store } = fixture()
  const polls = spyOn(store, "version")
  const account = create()
  issuer.hostedCredential = async () => "fixture-hosted-bearer"
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      held.resolve()
      await release.promise
      return Response.json([])
    },
  })
  const cloud = provider({ env: testHostedEnv(peer.url.origin), account: account.hostedAccount })
  const listed = Effect.runPromise(cloud.list())
  await held.promise
  // The poll is a real 500 ms interval and the provider runs on Effect's scheduler, so fake timers cannot drive this.
  const inFlight = polls.mock.calls.length
  while (polls.mock.calls.length - inFlight < 2) await Bun.sleep(25)
  release.resolve()
  expect(await listed).toEqual({ items: [] })
  const settled = polls.mock.calls.length
  // Proving the absence of a poll needs one full interval of silence.
  await Bun.sleep(700)
  expect(polls.mock.calls.length).toBe(settled)
})

// Provider discovery and request dispatch share the credential mint, so both retire with the account.
for (const [operation, outcome] of [
  ["dispatch", (cloud: Provider) => Effect.runPromise(Effect.flip(cloud.list())).then((e) => e.code)],
  [
    "discovery",
    (cloud: Provider) =>
      Effect.runPromise(cloud.availability).then((a) => (a.state === "unavailable" ? a.reason : a.state)),
  ],
] as const) {
  test(`replacing the account retires a ${operation} mint held at the issuer`, async () => {
    const { account, issued, issuer, storeState } = fixture()
    const minting = Promise.withResolvers<void>()
    issuer.hostedCredential = (_grant, _policy, _scope, signal) => {
      minting.resolve()
      const { promise, reject } = Promise.withResolvers<string>()
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      return promise
    }
    const challenge = await account.start("device")
    issued.resolve(grant)
    await account.complete(challenge.attemptID)
    let workerRequests = 0
    using peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        workerRequests++
        return Response.json([])
      },
    })
    const cloud = provider({ env: testHostedEnv(peer.url.origin), account: account.hostedAccount })
    const settled = outcome(cloud)
    await minting.promise
    const replaced = performance.now()
    storeState.version = randomUUID()
    expect(await settled).toBe("signed_out")
    // The held mint is watched by the twice-a-second lease poll, not left to the issuer deadline.
    expect(performance.now() - replaced).toBeLessThan(2_000)
    expect(workerRequests).toBe(0)
  })
}
test("managed Exa uses only the current account and organization, never a signed-out or stale lease", async () => {
  const { account, issuer, storeState } = fixture()
  const signal = AbortSignal.any([])
  const body = JSON.stringify({ query: "fixture" })
  expect(await account.exa(body, signal)).toBeUndefined()
  const org = randomUUID()
  storeState.version = randomUUID()
  storeState.record = { phase: "active", grant, policy: { ...grant, org } }
  issuer.exa = async (personal, selected, request, _signal, check) => {
    expect(personal).toEqual(grant)
    expect(selected).toBe(org)
    expect(request).toBe(body)
    check()
    storeState.version = randomUUID()
    check()
    return Response.json({ results: [] })
  }
  expect(await account.exa(body, signal)).toBeUndefined()
})

test.each(["caller", "deadline"])("managed Exa stops when the %s cancels the request", async (source) => {
  const { account, issuer, storeState } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  const caller = new AbortController()
  const deadline = new AbortController()
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  using timer = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 25_000 ? deadline.signal : timeout(ms),
  )
  const reason = new Error(source)
  issuer.exa = async (_grant, _org, _body, signal) => {
    expect(signal.aborted).toBe(false)
    const controller = source === "caller" ? caller : deadline
    controller.abort(reason)
    signal.throwIfAborted()
    return Response.json({ results: [] })
  }
  await expect(account.exa("{}", caller.signal)).rejects.toBe(reason)
})

test("managed Exa does not replay a failed receiver request through an anonymous provider", async () => {
  const { account, issuer, storeState } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = randomUUID()
  issuer.exa = async () => {
    throw new AccountError("search temporarily unavailable", "unavailable")
  }
  await expect(account.exa("{}", AbortSignal.any([]))).rejects.toMatchObject({ reason: "unavailable" })
})

test("a managed account generation cannot request tickets after logout", async () => {
  const { account, issued, counts } = fixture()
  const base = "http://127.0.0.1:8809"
  const signal = new AbortController().signal
  expect(await account.presenceSession()?.requestTicket(base, signal)).toBeUndefined()
  const challenge = await account.start("device")
  const completed = account.complete(challenge.attemptID)
  issued.resolve(grant)
  await completed
  const session = account.presenceSession()
  if (!session) throw new Error("No account generation after sign-in")
  expect((await session.requestTicket(base, signal))?.status).toBe(200)
  await expect(account.start("device")).rejects.toMatchObject({ reason: "already_signed_in" })
  expect(account.presenceSession()).toBe(session)
  const loggingOut = account.logout()
  expect(session.signal.aborted).toBe(true)
  await expect(session.requestTicket(base, signal)).rejects.toMatchObject({ name: "AbortError" })
  await loggingOut
  expect(await account.presenceSession()?.requestTicket(base, signal)).toBeUndefined()
  expect(counts.events).toBe(1)
})

test("an idle CLI reports the absence of a grant after the issuer rejects enrollment", async () => {
  const { account, issuer, issued } = fixture()
  const acquire = issuer.acquire
  issuer.acquire = async () => {
    throw new AccountError("Issuer HTTP 503")
  }
  await expect(account.reconnect("device")).rejects.toMatchObject({ reason: "unavailable" })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "unavailable", version: null } })

  issuer.acquire = acquire
  const challenge = await account.reconnect("device")
  const completed = account.complete(challenge.attemptID)
  issued.resolve(grant)
  expect(await completed).toMatchObject({ confirmationRequired: true })
  await account.cancelEnrollment(challenge.attemptID)
})

test("enrollment waits for its own pending status store read", async () => {
  const { account, issued, events, store, storeState } = fixture()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const read = store.read
  store.read = async (signal) => {
    store.read = read
    entered.resolve()
    await release.promise
    return read(signal)
  }
  const status = account.read()
  await entered.promise
  expect(storeState.held).toBe(true)

  const starting = account.start("device")
  void starting.catch(() => undefined)
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  expect(events).toEqual([])
  release.resolve()

  const challenge = await starting
  expect(challenge.instructions).toBe("Open URL and enter code: BCDF-GHJK")
  expect(await status).toEqual({ state: { state: "pending" } })
  const completed = account.complete(challenge.attemptID)
  issued.resolve(grant)
  await completed
  expect(await account.read()).toMatchObject({ state: signedIn })
})

test("browser approval and an incorrect callback never activate a grant", async () => {
  const { account, issued, store, counts } = fixture()
  const recorded = Promise.withResolvers<void>()
  const write = store.write
  store.write = async (record, signal) => {
    await write(record, signal)
    if (record.phase === "verifying") recorded.resolve()
  }
  const started = await account.start("device")
  issued.resolve(grant)
  await recorded.promise
  await expect(account.complete(randomUUID())).rejects.toMatchObject({ reason: "invalid_request" })
  expect(await store.read()).toEqual({ phase: "verifying", grant })
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  expect(counts.profile).toBe(0)
  await account.complete(started.attemptID)
  expect(await store.read()).toEqual({ phase: "active", grant })
  expect((await account.read()).state).toEqual(signedIn)
})

test("cancel before a valid callback revokes a durable unarmed grant", async () => {
  const { account, issued, store, counts, events } = fixture()
  const recorded = Promise.withResolvers<void>()
  const write = store.write
  store.write = async (record, signal) => {
    await write(record, signal)
    if (record.phase === "verifying") recorded.resolve()
  }
  const started = await account.start("loopback")
  issued.resolve(grant)
  await recorded.promise
  await account.cancelEnrollment(started.attemptID)
  await expect(account.complete(started.attemptID)).rejects.toMatchObject({ reason: "cancelled" })
  expect(await store.read()).toBeUndefined()
  expect(counts.profile).toBe(0)
  expect(events).toEqual(["enrolling", "browser", "verifying", "revoking", "revoke"])
})

test("projects a decreasing device cooldown and permits one explicit start after it expires", async () => {
  const { account, issued, issuer, clock, events } = fixture()
  const acquire = issuer.acquire
  let requests = 0
  issuer.acquire = async (...args) => {
    requests++
    if (requests === 1) throw new AccountError("private upstream detail", "rate_limited", 60)
    return acquire(...args)
  }
  await expect(account.start("device")).rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: 60 })
  clock.now = 1200
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "rate_limited", retryAfterSeconds: 59 } })
  await expect(account.start("device")).rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: 59 })
  expect(requests).toBe(1)
  clock.now = 60_000
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
  expect(requests).toBe(1)
  const started = await account.start("device")
  issued.resolve(grant)
  await account.complete(started.attemptID)
  expect(requests).toBe(2)
  expect(events).toEqual(["enrolling", "enrolling", "device", "verifying", "active"])
})

test("keeps durable verifying state while the profile is held and revokes it after restart", async () => {
  const { account, create, issued, issuer, store, storeState, events } = fixture()
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<ValidatedProfile>()
  issuer.profile = async () => {
    entered.resolve()
    return held.promise
  }
  const challenge = await account.start("device")
  const callback = account.complete(challenge.attemptID).catch((error: unknown) => error)
  issued.resolve(grant)
  await entered.promise
  const durable = await store.read()
  expect(durable).toEqual({ phase: "verifying", grant })
  const restarted = fixture()
  await restarted.store.write({ phase: "verifying", grant })
  expect(await restarted.account.read()).toEqual({ state: { state: "failed", reason: "revocation_pending" } })
  await expect(restarted.account.complete(challenge.attemptID)).rejects.toMatchObject({ reason: "invalid_request" })
  await restarted.account.logout()
  expect(restarted.events).toEqual(["verifying", "revoking", "revoke"])
  expect(await restarted.store.read()).toBeUndefined()
  expect(storeState.held).toBe(true)
  expect(await create().read()).toEqual({ state: { state: "failed", reason: "account_busy" } })
  const cancel = account.cancelEnrollment(challenge.attemptID)
  held.resolve({ profile, expiresAt: 100 })
  await cancel
  expect(await callback).toMatchObject({ reason: "cancelled" })
  expect(events).toEqual(["enrolling", "device", "verifying", "revoking", "revoke"])
})

test("cannot acknowledge an old callback after a new attempt or read a different grant under its receipt", async () => {
  const { account, issued } = fixture()
  const first = await account.start("device")
  const stale = account.complete(first.attemptID).catch((error: unknown) => error)
  const cancel = account.cancelEnrollment(first.attemptID)
  issued.resolve(grant)
  await cancel
  expect(await stale).toMatchObject({ reason: "cancelled" })
  const second = await account.start("loopback")
  expect(second.attemptID).not.toBe(first.attemptID)
  await expect(account.complete(first.attemptID)).rejects.toMatchObject({ reason: "invalid_request" })
  await expect(account.cancelEnrollment(first.attemptID)).rejects.toMatchObject({ reason: "invalid_request" })
  await account.complete(second.attemptID)
  expect((await account.read()).state).toEqual(signedIn)
})

test("hot status skips keyring and issuer until expiry or another process changes metadata", async () => {
  const { account, create, issued, counts, clock } = fixture()
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  expect(counts).toEqual({ read: 1, status: 0, profile: 1, balance: 0, events: 0 })
  await Promise.all(Array.from({ length: 20 }, async () => expect((await account.read()).state).toEqual(signedIn)))
  await account.read(true)
  expect(counts).toEqual({ read: 1, status: 0, profile: 1, balance: 1, events: 0 })
  clock.now = 100
  await Promise.all(Array.from({ length: 5 }, async () => expect((await account.read()).state).toEqual(signedIn)))
  expect(counts).toEqual({ read: 2, status: 1, profile: 2, balance: 1, events: 0 })
  await create().logout()
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
  await expect(account.complete(challenge.attemptID)).rejects.toMatchObject({ reason: "cancelled" })
})

test("a refresh read revalidates the cached grant against the issuer", async () => {
  const { account, store, issuer, counts } = fixture()
  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  expect((await account.read()).state).toEqual(signedIn)
  const status = counts.status
  const forgotten: (string | undefined)[] = []
  issuer.forget = (sid) => {
    forgotten.push(sid)
  }
  issuer.status = async () => {
    counts.status++
    return false
  }
  // The hot read still serves the cache without an issuer call.
  expect((await account.read()).state).toEqual(signedIn)
  expect(counts.status).toBe(status)
  // A refresh introspects and reports the revocation, evicting only this grant's scoped tokens.
  expect(await account.read(false, true)).toEqual({ state: { state: "failed", reason: "inactive" } })
  expect(counts.status).toBe(status + 1)
  expect(forgotten).toEqual([grant.sid])
})

test("a refresh read does not abort an in-flight gateway mint", async () => {
  const { account, store, issuer } = fixture()
  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  const first = await account.read()
  if (!("profile" in first)) throw new Error("Expected a signed-in account")
  const forgotten: (string | undefined)[] = []
  issuer.forget = (sid) => {
    forgotten.push(sid)
  }
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  issuer.gateway = async () => {
    started.resolve()
    await release.promise
    return new Response("ok")
  }
  const pending = account.gateway(first.state.version, "https://gateway.example.invalid/v1/models", {})
  await started.promise
  expect((await account.read(false, true)).state).toEqual(signedIn)
  expect(forgotten).toHaveLength(0)
  release.resolve()
  expect((await pending).status).toBe(200)
})

test("an inactive introspection evicts scoped tokens even with no cached snapshot", async () => {
  const { account, store, issuer } = fixture()
  const sid = randomUUID()
  const policy = {
    ...grant,
    sid,
    refresh:
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
    org: randomUUID(),
  }
  store.verify(grant.sub)
  await store.write({ phase: "active", grant, policy })
  const forgotten: (string | undefined)[] = []
  issuer.forget = (value) => {
    forgotten.push(value)
  }
  issuer.status = async () => false
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "inactive" } })
  expect(forgotten).toEqual([grant.sid, policy.sid])
})

test("a signed-in read carries the snapshot organization", async () => {
  const { account, store } = fixture()
  const sid = randomUUID()
  const policy = {
    ...grant,
    sid,
    refresh:
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
    org: randomUUID(),
  }
  store.verify(grant.sub)
  await store.write({ phase: "active", grant, policy })
  const read = await account.read()
  if (!("profile" in read)) throw new Error("Expected a signed-in account")
  expect(read.organization).toBe(policy.org)
})

test("a refresh read does not coalesce onto a stale pre-revocation flight", async () => {
  const { account, store, issuer, counts } = fixture()
  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  const started = Promise.withResolvers<void>()
  const first = Promise.withResolvers<boolean>()
  let calls = 0
  issuer.status = async () => {
    counts.status++
    calls++
    if (calls === 1) {
      started.resolve()
      return first.promise
    }
    return false
  }
  const stale = account.read()
  await started.promise
  expect(await account.read(false, true)).toEqual({ state: { state: "failed", reason: "inactive" } })
  first.resolve(true)
  expect(await stale).toEqual({ state: { state: "failed", reason: "inactive" } })
  expect(counts.status).toBe(3)
  expect(counts.profile).toBe(0)
})

test("a superseded profile response cannot republish a revoked grant", async () => {
  const { account, store, issuer, counts, clock } = fixture()
  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let statuses = 0
  issuer.status = async () => {
    counts.status++
    statuses++
    return statuses === 1
  }
  issuer.profile = async () => {
    counts.profile++
    entered.resolve()
    await release.promise
    return { profile, expiresAt: clock.now + 100 }
  }
  const stale = account.read()
  await entered.promise
  expect(await account.read(false, true)).toEqual({ state: { state: "failed", reason: "inactive" } })
  release.resolve()
  expect(await stale).toEqual({ state: { state: "failed", reason: "inactive" } })
  const introspections = counts.status
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "inactive" } })
  expect(counts.status).toBe(introspections + 1)
  expect(counts.profile).toBe(1)
})

test("a balance read in flight cannot outlive a concurrent revocation", async () => {
  const { account, store, issuer, counts } = fixture()
  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  expect((await account.read()).state).toEqual(signedIn)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  issuer.balance = async () => {
    counts.balance++
    entered.resolve()
    await release.promise
    return { balance: 17, isDepleted: false, scope: "personal" }
  }
  const gated = account.read(true)
  await entered.promise
  issuer.status = async () => {
    counts.status++
    return false
  }
  expect(await account.read(false, true)).toEqual({ state: { state: "failed", reason: "inactive" } })
  release.resolve()
  expect(await gated).toEqual({ state: { state: "failed", reason: "inactive" } })
  expect(counts.balance).toBe(1)
})

test("passes the active organization policy to the balance read and reports its scope", async () => {
  const { account, store, issuer } = fixture()
  const org = randomUUID()
  const policy = { ...grant, org }
  store.verify(grant.sub)
  await store.write({ phase: "active", grant, policy })
  issuer.balance = async (current, _signal, _check, active) => {
    expect(current).toEqual(grant)
    expect(active).toEqual(policy)
    return { balance: 17, isDepleted: false, scope: "organization" }
  }
  expect(await account.read(true)).toEqual({
    state: signedIn,
    profile,
    balance: 17,
    balanceScope: "organization",
    organization: org,
  })
})

test("a throttled introspection backoff is preserved across reads", async () => {
  const { account, store, issuer, counts, clock } = fixture()
  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  issuer.status = async () => {
    counts.status++
    throw new AccountError("Kilo sign-in is rate-limited; retry in 30 seconds", "rate_limited", 30)
  }
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "rate_limited", retryAfterSeconds: 30 } })
  expect(await account.read(false, true)).toEqual({
    state: { state: "failed", reason: "rate_limited", retryAfterSeconds: 30 },
  })
  clock.now = 10_000
  expect(await account.read()).toEqual({
    state: { state: "failed", reason: "rate_limited", retryAfterSeconds: 20 },
  })
  expect(counts.status).toBe(1)
  issuer.status = async () => {
    counts.status++
    return true
  }
  clock.now = 30_000
  expect((await account.read()).state).toEqual(signedIn)
  expect(counts.status).toBe(2)
})

test("ties the public version to the active record, not the account identity or profile cache", async () => {
  const { account, store, clock } = fixture()
  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  const first = await account.read()
  if (!("profile" in first)) throw new Error("Expected a signed-in account")
  expect(first.state.version).toEqual(expect.any(String))
  expect(first.state.version).not.toBe(store.version())
  expect(await account.read(true)).toEqual({ ...first, balance: 17, balanceScope: "personal" })
  clock.now = 100
  expect(await account.read()).toEqual(first)

  store.verify(grant.sub)
  await store.write({ phase: "active", grant })
  const next = await account.read(true)
  if (!("profile" in next)) throw new Error("Expected a signed-in account")
  expect(next.profile).toEqual(first.profile)
  expect(next.state.version).not.toBe(first.state.version)
  expect((await account.read()).state).toEqual(next.state)
})

test.each(["profile", "balance"] as const)(
  "retries an inactive %s read after another account is published",
  async (operation) => {
    const { account, create, store, issuer, clock } = fixture()
    store.verify(grant.sub)
    await store.write({ phase: "active", grant })
    const first = await account.read()
    if (!("profile" in first)) throw new Error("Expected the original account")

    const replacement = { ...grant, sub: "replacement-subject" }
    const nextProfile = { email: "replacement@example.invalid", name: "Replacement" }
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    async function inactive(): Promise<never> {
      entered.resolve()
      await release.promise
      throw new AccountError("Fixture grant became inactive", "inactive")
    }
    issuer.profile = async (current) =>
      current.sub === grant.sub ? inactive() : { profile: nextProfile, expiresAt: clock.now + 100 }
    issuer.balance = async (current) =>
      current.sub === grant.sub ? inactive() : { balance: 23, isDepleted: false, scope: "personal" }
    if (operation === "profile") clock.now = 100

    const reading = account.read(operation === "balance")
    try {
      await entered.promise
      store.verify(replacement.sub)
      await store.write({ phase: "active", grant: replacement })
      const expected = await create().read(true)
      if (!("profile" in expected)) throw new Error("Expected the replacement account")
      expect(expected.state.version).not.toBe(first.state.version)
      expect(expected.profile).toEqual(nextProfile)
      expect(expected.balance).toBe(23)

      release.resolve()
      expect(await reading).toEqual(
        operation === "balance" ? expected : { state: expected.state, profile: nextProfile },
      )
      expect(await account.read(true)).toEqual(expected)
    } finally {
      release.resolve()
      await reading
    }
  },
)

test("held balance cannot delay logout or return a stale profile after it", async () => {
  const { account, issued, issuer } = fixture()
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<{ balance: number; isDepleted: boolean; scope: "personal" }>()
  issuer.balance = async () => {
    entered.resolve()
    return held.promise
  }
  const reading = account.read(true)
  await entered.promise
  await account.logout()
  held.resolve({ balance: 17, isDepleted: false, scope: "personal" })
  expect(await reading).toEqual({ state: { state: "signed_out" } })
})

test("logout waits for its own cold store read, then revokes the grant", async () => {
  const { account, events, store, storeState } = fixture()
  await store.write({ phase: "active", grant })
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const read = store.read
  store.read = async (signal) => {
    store.read = read
    entered.resolve()
    await release.promise
    return read(signal)
  }
  const reading = account.read()
  await entered.promise
  expect(storeState.held).toBe(true)
  const logout = account.logout()
  void logout.catch(() => undefined)
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "revocation_pending" } })
  expect(events).toEqual(["active"])
  release.resolve()

  await logout
  await reading
  expect(events).toEqual(["active", "revoking", "revoke"])
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
})

test("logout refuses a store lock held by a separate process", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-logout-lock-"))
  const dir = join(root, "store")
  const { issuer, events } = fixture()
  try {
    await withAccountStore(dir, "development", async () => {})
    const holder = Bun.spawn(
      [
        process.execPath,
        "-e",
        'import { Database } from "bun:sqlite"; const db = new Database(process.argv.at(-1)); db.run("BEGIN IMMEDIATE"); console.log("ready"); await Bun.stdin.text()',
        join(dir, "development.lock.sqlite"),
      ],
      { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
    )
    try {
      const { value } = await holder.stdout.getReader().read()
      expect(new TextDecoder().decode(value).trim()).toBe("ready")
      const account = managedAccount((run) => withAccountStore(dir, "development", (store) => run(store, issuer)))
      await expect(account.logout()).rejects.toMatchObject({ reason: "account_busy" })
      expect(events).toEqual([])
    } finally {
      holder.kill()
      await holder.exited
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("lock, store and revoke failure stay typed and do not lose the durable grant", async () => {
  const { account, create, issued, events, faults, store } = fixture()
  faults.locked = true
  await expect(account.start("device")).rejects.toMatchObject({ reason: "account_busy" })
  faults.locked = false
  faults.write = "enrolling"
  await expect(account.start("device")).rejects.toMatchObject({ reason: "store_unavailable" })
  expect(events).toEqual([])
  faults.write = undefined
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  faults.fence = true
  await expect(account.logout()).rejects.toMatchObject({ reason: "store_unavailable" })
  expect(events).not.toContain("revoke")
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "store_unavailable" } })
  faults.fence = false
  faults.revoke = true
  await expect(account.logout()).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(await store.read()).toEqual({ phase: "revoking", refresh })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "revocation_pending" } })
  const standalone = create()
  faults.revoke = false
  await standalone.logout()
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
  const replacement = await standalone.start("device")
  await standalone.complete(replacement.attemptID)
  expect(await account.read()).toMatchObject({ state: signedIn })
  expect(events.filter((event) => event === "revoke")).toHaveLength(2)
})

test("SQLite retains the revoking pointer until native deletion is confirmed", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-deletion-"))
  const dir = join(root, "store")
  const values = new Map<string, string>()
  let refuseDelete = true
  const native = (_env: string, handle: string) => ({
    async read() {
      return values.get(handle)
    },
    async write(value: string) {
      values.set(handle, value)
    },
    async clear() {
      if (refuseDelete) throw new Error("private deletion diagnostic")
      return values.delete(handle)
    },
  })
  try {
    await withAccountStore(dir, "development", (store) => store.write({ phase: "revoking", refresh }), native)
    const version = accountStoreVersion(dir, "development")
    expect(version).not.toBeNull()
    await expect(withAccountStore(dir, "development", (store) => store.clear(), native)).rejects.toThrow()
    expect(accountStoreVersion(dir, "development")).toBe(version)
    const restarted = await withAccountStore(dir, "development", (store) => store.read(), native)
    expect(restarted).toEqual({ phase: "revoking", refresh })
    refuseDelete = false
    await withAccountStore(dir, "development", (store) => store.clear(), native)
    expect(accountStoreVersion(dir, "development")).toBeNull()
    expect(values.size).toBe(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function policyAccount() {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-policy-recovery-"))
  const dir = join(root, "store")
  const env = "development" as const
  const custody = fileCredentials(dir)
  const { issuer } = fixture()
  const org = randomUUID()
  const labels = new Map([[refresh, "personal"]])
  const makePolicy = (label: string) => {
    const sid = randomUUID()
    const refresh =
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    labels.set(refresh, label)
    return { ...grant, sid, refresh, org }
  }
  const current = makePolicy("current")
  const pending = makePolicy("pending")
  let next = current
  issuer.acquirePolicy = async (_org, _grant, _display, _open, _signal, remember) => {
    await remember(next, true)
    return next
  }
  const faults = { publish: false, remember: "" }
  const attempts: string[] = []
  const refused = new Set<string>()
  issuer.revoke = async (token) => {
    const label = labels.get(token)
    if (!label) throw new Error("Unexpected revocation")
    attempts.push(label)
    if (refused.has(label)) throw new Error("Issuer unavailable")
  }
  const run: LocalAccount = (use) =>
    withAccountStore(
      dir,
      env,
      (store) => use(store, issuer),
      (env, handle) => {
        const item = custody(env, handle)
        return {
          ...item,
          async write(value, signal) {
            if (
              handle === faults.remember ||
              (faults.publish && value.startsWith("{") && value.includes(pending.sid))
            ) {
              throw new AccountError("Fixture credential write stopped", "store_unavailable")
            }
            await item.write(value, signal)
          },
        }
      },
    )
  const select = (policy = current) => {
    next = policy
    return selectPolicyOrganization(
      run,
      org,
      () => {},
      async () => {},
      AbortSignal.timeout(5_000),
    )
  }
  const logout = () => run((store) => revokeAccount(store, issuer, AbortSignal.timeout(5_000)))
  await run(async (store) => {
    await store.write({ phase: "verifying", grant })
    store.verify(grant.sub)
    await store.write({ phase: "active", grant })
  })
  return {
    root,
    dir,
    env,
    custody,
    issuer,
    org,
    run,
    select,
    logout,
    makePolicy,
    current,
    pending,
    attempts,
    refused,
    faults,
  }
}

test("logout recovers current and pending organization revocations independently of the active item", async () => {
  const { root, dir, env, custody, select, logout, pending, attempts, refused } = await policyAccount()
  try {
    await select()

    refused.add("current").add("pending")
    await rejects(select(pending), { reason: "revocation_pending" })
    expect(attempts).toEqual(["current"])
    const active = accountStoreVersion(dir, env)
    if (!active) throw new Error("Missing published item")
    await custody(env, active).clear()

    attempts.length = 0
    refused.delete("pending")
    await rejects(logout(), { reason: "revocation_pending" })
    expect(attempts).toEqual(["personal", "current", "pending"])
    attempts.length = 0
    refused.clear()
    expect(await logout()).toBe("signed_out")
    expect(attempts).toEqual(["personal", "current"])
    expect(accountStoreVersion(dir, env)).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a failed organization publish leaves the selected grant usable", async () => {
  const { root, run, select, pending, current, attempts, faults } = await policyAccount()
  try {
    await select()
    const before = await run(async (store) => store.version())
    faults.publish = true
    await rejects(select(pending), { reason: "store_unavailable" })
    expect(attempts).toEqual(["pending"])
    await run(async (store) => {
      const active = await store.read()
      expect(active?.phase === "active" && active.policy?.sid).toBe(current.sid)
      expect(store.version()).toBe(before)
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("the organization picker verifies account context and policy before replacing a stored selection", async () => {
  await using tmp = await workspaceFixture()
  const dir = join(tmp.path, "account")
  const custody = fileCredentials(dir)
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const personal = { ...grant, key }
  const policy = (org: string) => {
    const sid = randomUUID()
    const refresh =
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    return { ...personal, org, sid, refresh }
  }
  const choice = { id: randomUUID(), name: "Verified Organization", role: "member" }
  const previous = policy(randomUUID())
  const active = { phase: "active", grant: personal, policy: previous } as const
  let candidate = policy(choice.id)
  let fault = ""
  let opens = 0
  const checking = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const mints: string[] = []
  const revoked: string[] = []
  const policyScope = "kilo-api:permission-policy.read"
  const env = "development"
  const exp = Math.floor(Date.now() / 1000) + 60
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const aud = "kilo-api"
      const identity = { sub, sid, iss: url.origin, env, client_id: "kilo-cli", exp }
      const token = (claims: object) => "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
      const profileToken = token({ ...identity, aud, scope: profileScope })
      const policyToken = token({ ...identity, aud, scope: policyScope, org: candidate.org, sid: candidate.sid })
      const allowed = (value: string) => req.headers.get("authorization") === `Bearer ${value}`
      if (url.pathname === "/api/profile" && url.search === "?client_context=v1") {
        if (
          req.method !== "GET" ||
          !allowed(profileToken) ||
          req.headers.has("dpop") ||
          req.headers.has("x-kilocode-organizationid")
        )
          return new Response(null, { status: 403 })
        return Response.json({
          user: { ...profile, id: fault === "identity" ? "other-subject" : sub },
          organizations: fault === "membership" ? [] : [choice],
          hasPersonalAccount: true,
          clientContext: {
            status: "available",
            organizations: [
              { id: choice.id, managed: true },
              { id: previous.org, managed: true },
            ],
            lockedOrganizationId: fault === "lock" ? previous.org : null,
            ...(fault === "lock" && { lockedOrganization: { name: "Required Organization", status: "available" } }),
          },
        })
      }
      if (url.pathname === `/api/organizations/${choice.id}/policy/permission`) {
        if (req.method !== "GET" || !allowed(policyToken) || fault === "policy")
          return new Response(null, { status: 403 })
        if (fault === "pause") {
          checking.resolve()
          await release.promise
        }
        return Response.json(
          {
            schema_version: 2,
            organization_id: choice.id,
            revision: 1,
            max_age_seconds: 60,
            managed: true,
            policy: {},
          },
          { headers: { etag: '"picker"' } },
        )
      }
      if (req.method !== "POST") return new Response(null, { status: 404 })
      const form = await req.formData()
      if (url.pathname === "/introspect" && form.get("token") === personal.refresh)
        return Response.json({ ...identity, active: true, token_type: "refresh_token", scope: profileScope })
      if (url.pathname === "/revoke") {
        const item = [candidate, previous].find((item) => item.refresh === form.get("token"))
        if (!item) return new Response(null, { status: 400 })
        revoked.push(item.sid)
        return new Response(null, { status: 200 })
      }
      if (url.pathname !== "/token") return new Response(null, { status: 404 })
      const scope = form.get("scope")
      mints.push(String(scope))
      if (
        form.getAll("scope").length !== 1 ||
        form.getAll("resource").join(" ") !== `urn:kilo:service:${aud}` ||
        !req.headers.has("dpop")
      )
        return new Response(null, { status: 400 })
      const code = form.get("grant_type") === "authorization_code" && form.get("code") === "picker_code"
      const refresh = form.get("grant_type") === "refresh_token" && form.get("refresh_token")
      const access =
        scope === profileScope && refresh === personal.refresh
          ? profileToken
          : scope === policyScope && (code || refresh === candidate.refresh)
            ? policyToken
            : undefined
      // The account grant cannot mint a policy credential here: this issuer predates silent organization mints.
      if (!access || typeof scope !== "string") return Response.json({ error: "invalid_scope" }, { status: 400 })
      const standard = { access_token: access, expires_in: 60, token_type: "Bearer", scope }
      return Response.json({
        ...standard,
        issued_tokens: [{ ...standard, audience: aud }],
        ...(code && { refresh_token: candidate.refresh, refresh_token_expires_in: 3_600 }),
      })
    },
  })
  const endpoints = {
    KILO_CLI_UTS_DEV_ISSUER: server.url.origin,
    KILO_CLI_UTS_DEV_PROFILE: server.url.origin + "/api/profile",
  }
  const oauth = (() => {
    const saved = Object.keys(endpoints).map((name) => [name, process.env[name]] as const)
    try {
      Object.assign(process.env, endpoints)
      return client(env)
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })()
  const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), custody)
  const version = () => accountStoreVersion(dir, env)
  const account = managedAccount(run, version)
  await run(async (store) => {
    store.verify(personal.sub)
    await store.write(active)
  })
  const initial = version()
  const unchanged = async () => {
    expect(version()).toBe(initial)
    expect(await run((store) => store.read())).toEqual(active)
  }
  const select = (allow?: boolean | "blocked", signal = AbortSignal.timeout(5_000)) =>
    account.organization(
      choice.id,
      async (url) => {
        opens++
        if (allow === undefined) throw new Error("Organization discovery unexpectedly opened the browser")
        const auth = new URL(url)
        expect(auth.origin + auth.pathname).toBe(server.url.origin + "/authorize")
        expect(auth.searchParams.get("client_id")).toBe("kilo-cli")
        expect(auth.searchParams.get("scope")).toBe(
          `${policyScope} ${profileScope} kilo-api:cloud-agent.sessions.read cloud-agent-next:sessions.read cloud-agent-next:sessions.write cloud-agent-next:sessions.delete`,
        )
        expect(auth.searchParams.get("org")).toBe(choice.id)
        const callback = new URL(auth.searchParams.get("redirect_uri") ?? "")
        callback.searchParams.set("state", auth.searchParams.get("state") ?? "")
        callback.searchParams.set("iss", server.url.origin)
        callback.searchParams.set(allow === true ? "code" : "error", allow === true ? "picker_code" : "access_denied")
        if (allow === "blocked") callback.searchParams.set("error_description", "the account cannot authorize")
        const response = await fetch(callback, { signal })
        expect(response.status).toBe(200)
        const body = await response.text()
        if (allow === "blocked") expect(body).toContain("could not authorize the organization change")
        else if (allow) expect(body).toContain("finish changing organizations")
        else expect(body).toContain("authorization did not complete")
      },
      signal,
    )

  for (const [mode, reason] of [
    ["identity", "account_mismatch"],
    ["lock", "organization_locked"],
    ["membership", "organization_unknown"],
  ] as const) {
    fault = mode
    await rejects(select(), { reason })
    await unchanged()
  }
  expect(opens).toBe(0)
  expect(mints).toEqual([profileScope])

  fault = ""
  expect(await oauth.organizations(personal, AbortSignal.timeout(5_000), true)).toMatchObject({
    account: sub,
    profile: { organizations: [choice] },
  })
  await rejects(select(false), { reason: "denied" })
  await unchanged()
  await rejects(select("blocked"), { reason: "organization_access_blocked" })
  await unchanged()
  // Each consent attempt first tries the silent organization mint, which this issuer refuses.
  expect(mints).toEqual([profileScope, policyScope, policyScope])
  expect(revoked).toEqual([])

  fault = "policy"
  const refused = candidate.sid
  await rejects(select(true), { reason: "policy_unavailable" })
  await unchanged()
  expect(revoked).toEqual([refused])

  fault = "pause"
  candidate = policy(choice.id)
  const cancelled = candidate.sid
  const abort = new AbortController()
  const pending = select(true, AbortSignal.any([abort.signal, AbortSignal.timeout(5_000)])).catch(
    (error: unknown) => error,
  )
  try {
    await Promise.race([
      checking.promise,
      pending.then((cause) => {
        throw new Error("Selection settled without requesting the organization policy", { cause })
      }),
    ])
    await unchanged()
    abort.abort()
    expect(await pending).toBe(abort.signal.reason)
    await unchanged()
  } finally {
    abort.abort()
    release.resolve()
    await pending
  }
  expect(revoked).toEqual([refused, cancelled])

  fault = ""
  candidate = policy(choice.id)
  expect(await select(true)).toBe(true)
  expect(await run((store) => store.read())).toEqual({ ...active, policy: candidate })
  expect(version()).not.toBe(initial)
  expect(mints).toEqual([profileScope, ...Array<string>(11).fill(policyScope)])
  // The organization the account left stays cached for a return instead of being revoked.
  expect(revoked).toEqual([refused, cancelled])
})

test("logout revokes recoverable grants even when a journal credential is absent", async () => {
  const { root, dir, env, custody, run, select, logout, current, pending, makePolicy, attempts, faults } =
    await policyAccount()
  try {
    const interrupted = makePolicy("interrupted")
    faults.remember = interrupted.sid
    await rejects(
      run((store) => store.rememberPolicy(interrupted)),
      { reason: "store_unavailable" },
    )
    await rejects(select(), { reason: "revocation_pending" })
    await custody(env, current.sid).clear()
    await run((store) => store.rememberPolicy(pending))

    attempts.length = 0
    expect(await logout()).toBe("local_reset")
    expect(attempts).toEqual(["personal", "current", "pending"])
    expect(accountStoreVersion(dir, env)).toBeNull()

    await custody(env, interrupted.sid).write(interrupted.refresh)
    attempts.length = 0
    expect(await logout()).toBe("signed_out")
    expect(attempts).toEqual(["interrupted"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("publishes an issued policy grant after a competing store operation releases its lock", async () => {
  const { root, issuer, org, run, current, attempts, logout } = await policyAccount()
  const locked = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const contended = Promise.withResolvers<void>()
  let holder: Promise<void> | undefined
  issuer.acquirePolicy = async (_org, _grant, _display, _open, _signal, receive) => {
    holder = run(async () => {
      locked.resolve()
      await release.promise
    })
    await locked.promise
    await receive(current, true)
    return current
  }
  const concurrent: LocalAccount = async (use) => {
    try {
      return await run(use)
    } catch (error) {
      if (error instanceof AccountError && error.reason === "account_busy") contended.resolve()
      throw error
    }
  }
  const selection = selectPolicyOrganization(
    concurrent,
    org,
    () => {},
    async () => {},
    AbortSignal.timeout(5_000),
  )
  try {
    expect(
      await Promise.race([
        contended.promise.then(() => true),
        selection.then(
          () => false,
          () => false,
        ),
      ]),
    ).toBe(true)
    release.resolve()
    await selection
    expect(attempts).toEqual([])
    expect(await logout()).toBe("signed_out")
    expect(attempts).toEqual(["personal", "current"])
  } finally {
    release.resolve()
    await Promise.allSettled([selection, holder])
    await rm(root, { recursive: true, force: true })
  }
})

test("logout recovers an issued policy grant after publication times out and revoke fails", async () => {
  const { root, issuer, org, run, current, attempts, refused, logout } = await policyAccount()
  const locked = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let holder: Promise<void> | undefined
  issuer.acquirePolicy = async (_org, _grant, _display, _open, _signal, receive) => {
    holder = run(async () => {
      locked.resolve()
      await release.promise
    })
    await locked.promise
    await receive(current, true)
    return current
  }
  try {
    refused.add("current")
    const selection = selectPolicyOrganization(
      run,
      org,
      () => {},
      async () => {},
      AbortSignal.timeout(10_000),
    )
    // Keep holding the actual mutation lock until publication times out and the issuer has refused cleanup.
    await rejects(selection, { reason: "revocation_pending" })
    expect(attempts).toEqual(["current"])

    release.resolve()
    await holder
    refused.clear()
    attempts.length = 0
    expect(await logout()).toBe("signed_out")
    expect(attempts).toEqual(["personal", "current"])
  } finally {
    release.resolve()
    await holder
    await rm(root, { recursive: true, force: true })
  }
}, 12_000)

test("retries revocation in process when an issued grant cannot be journaled", async () => {
  const { root, current, select, faults, attempts, refused } = await policyAccount()
  try {
    faults.remember = current.sid
    refused.add("current")
    await rejects(select(), {
      reason: "store_unavailable",
      message: "Kilo could not save the organization grant or confirm its revocation",
    })
    expect(attempts).toEqual(["current", "current", "current"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("reselection revokes all earlier grants without revoking the new selection", async () => {
  const { root, select, pending, makePolicy, attempts, refused } = await policyAccount()
  try {
    await select()
    refused.add("current")
    await rejects(select(pending), { reason: "revocation_pending" })
    expect(attempts).toEqual(["current"])

    refused.clear()
    attempts.length = 0
    await select(makePolicy("latest"))
    expect(attempts.sort()).toEqual(["current", "pending"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("when no credential survives, explicit logout reports a local reset", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-missing-credential-"))
  const dir = join(root, "store")
  const values = new Map<string, string>()
  const { issuer, events } = fixture()
  const native = (_env: string, handle: string) => ({
    async read() {
      return values.get(handle)
    },
    async write(value: string) {
      values.set(handle, value)
    },
    async clear() {
      return values.delete(handle)
    },
  })
  const version = () => accountStoreVersion(dir, "development")
  const account = managedAccount(
    (run) => withAccountStore(dir, "development", (store) => run(store, issuer), native),
    version,
  )
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
      },
      native,
    )
    const published = version()
    values.clear()
    expect(await account.read()).toEqual({ state: { state: "failed", reason: "store_inconsistent" } })
    await rejects(account.start("device"), { reason: "store_inconsistent" })
    expect(version()).toBe(published)
    expect(events).toEqual([])
    expect(await account.logout()).toBe("local_reset")
    expect(version()).toBeNull()
    expect(await account.read()).toEqual({ state: { state: "signed_out" } })
    expect(events).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("logout uses the retained enrollment credential and keeps it until issuer revocation succeeds", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-recovery-"))
  const dir = join(root, "store")
  const values = new Map<string, string>()
  const { issuer, issued, faults, events } = fixture()
  const native = (_env: string, handle: string) => ({
    async read() {
      return values.get(handle)
    },
    async write(value: string) {
      values.set(handle, value)
    },
    async clear() {
      return values.delete(handle)
    },
  })
  const version = () => accountStoreVersion(dir, "development")
  const create = () =>
    managedAccount(
      (run) => withAccountStore(dir, "development", (store) => run(store, issuer), native),
      version,
      () => 0,
    )
  try {
    const enrollment = create()
    const started = await enrollment.start("device")
    issued.resolve(grant)
    await enrollment.complete(started.attemptID)
    const published = version()
    if (!published) throw new Error("Expected a published grant")
    expect(values.delete(published)).toBe(true)
    expect(values.size).toBe(1)

    const restarted = create()
    expect(await restarted.read()).toEqual({ state: { state: "failed", reason: "store_inconsistent" } })
    faults.revoke = true
    await rejects(restarted.logout(), { reason: "revocation_pending" })
    expect(values.size).toBe(1)
    expect(version()).toBe("revoking:" + published)

    faults.revoke = false
    expect(await create().logout()).toBe("signed_out")
    expect(events).toEqual(["device", "revoke", "revoke"])
    expect(values.size).toBe(0)
    expect(version()).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.each(["native-first", "issuer-first"] as const)("late cancel fences double failure (%s)", async (order) => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-fence-"))
  const dir = join(root, "store")
  const { issuer, issued, faults, events } = fixture()
  const values = new Map<string, string>()
  const published = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  let blockWrites = false
  const revoke = issuer.revoke
  issuer.revoke = async (refresh, signal) => {
    try {
      await revoke(refresh, signal)
    } finally {
      if (order === "issuer-first") blockWrites = true
    }
  }
  const native = (_env: string, handle: string) => ({
    async read() {
      return values.get(handle)
    },
    async write(value: string) {
      if (blockWrites) throw new Error("private native write diagnostic")
      values.set(handle, value)
    },
    async clear() {
      return values.delete(handle)
    },
  })
  const version = () => accountStoreVersion(dir, "development")
  const create = (holdCommit = false) =>
    managedAccount(
      (run) =>
        withAccountStore(
          dir,
          "development",
          (store) =>
            run(
              {
                ...store,
                async write(record, signal) {
                  await store.write(record, signal)
                  if (holdCommit && record.phase === "active") {
                    published.resolve()
                    await held.promise
                  }
                },
              },
              issuer,
            ),
          native,
        ),
      version,
      () => 0,
    )
  try {
    const account = create(true)
    const started = await account.start("device")
    const callback = account.complete(started.attemptID).catch((error: unknown) => error)
    issued.resolve(grant)
    await published.promise
    const activeVersion = version()
    blockWrites = order === "native-first"
    faults.revoke = true
    const cancelled = account.cancelEnrollment(started.attemptID).catch((error: unknown) => error)
    held.resolve()
    expect(await callback).toMatchObject({ reason: "cancelled" })
    expect(await cancelled).toMatchObject({ reason: "revocation_pending" })
    expect(version()).not.toBe(activeVersion)
    const metadata = await readFile(join(dir, "development.keyring.sqlite"))
    expect(metadata.includes(refresh)).toBe(false)
    expect(metadata.includes(grant.key)).toBe(false)
    expect(events.filter((event) => event === "revoke")).toHaveLength(1)
    expect(await account.read()).toEqual({ state: { state: "failed", reason: "revocation_pending" } })
    const restarted = create()
    expect(await restarted.read()).toEqual({ state: { state: "failed", reason: "revocation_pending" } })
    await expect(restarted.start("device")).rejects.toMatchObject({ reason: "revocation_pending" })
    faults.revoke = false
    await restarted.logout()
    expect(events.filter((event) => event === "revoke")).toHaveLength(2)
    expect(await restarted.read()).toEqual({ state: { state: "signed_out" } })
    expect(values.size).toBe(0)
  } finally {
    held.resolve()
    await rm(root, { recursive: true, force: true })
  }
})

test("reconnects the previously verified account without asking again", async () => {
  const { account, create, issued, events, storeState } = fixture()
  storeState.subject = "fixture-subject"
  const started = await account.reconnect("device")
  expect(started.expiresAt).toBeGreaterThan(Date.now())
  expect(started.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000)
  issued.resolve(grant)
  const done = await account.complete(started.attemptID)
  expect(done).toMatchObject({
    confirmationRequired: false,
    account: { email: "fixture@example.invalid", name: "Fixture" },
  })
  expect(await account.read()).toMatchObject({ state: signedIn })
  expect(events).toEqual(["enrolling", "device", "verifying", "active"])
  await account.logout()
  expect(await create().read()).toEqual({ state: { state: "signed_out" } })
  expect(storeState.subject).toBe("fixture-subject")
})

test("refuses a different issuer account and revokes it without replacing the current state", async () => {
  const { account, events, issued, storeState } = fixture()
  storeState.subject = "fixture-subject"
  const started = await account.reconnect("device")
  issued.resolve({ ...grant, sub: "other-subject" })
  await expect(account.complete(started.attemptID)).rejects.toMatchObject({ reason: "account_mismatch" })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "account_mismatch" } })
  expect(events).toEqual(["enrolling", "device", "verifying", "revoking", "revoke"])
  expect(storeState.subject).toBe("fixture-subject")
  await expect(account.complete(started.attemptID)).rejects.toMatchObject({ reason: "account_mismatch" })
})

test("holds an unknown account non-active until the user confirms the verified identity", async () => {
  const { account, issued, store, storeState } = fixture()
  const started = await account.reconnect("device")
  issued.resolve(grant)
  const held = await account.complete(started.attemptID)
  expect(held).toEqual({
    displayName: "Fixture",
    account: { email: "fixture@example.invalid", name: "Fixture" },
    confirmationRequired: true,
  })
  expect(await store.read()).toEqual({ phase: "verifying", grant })
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  expect(storeState.subject).toBeNull()
  const published = await account.confirm(started.attemptID)
  expect(published).toEqual({
    displayName: "Fixture",
    account: { email: "fixture@example.invalid", name: "Fixture" },
    confirmationRequired: false,
  })
  expect(await account.read()).toMatchObject({ state: signedIn })
  expect(storeState.subject).toBe("fixture-subject")
})

test("an expired reconnect refuses exact callback and confirm while revocation is held", async () => {
  const { account, events, issued, issuer, store, storeState } = fixture(1_000)
  const revoking = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const cleared = Promise.withResolvers<void>()
  const revoke = issuer.revoke
  const clear = store.clear
  issuer.revoke = async (value, signal) => {
    revoking.resolve()
    await release.promise
    await revoke(value, signal)
  }
  store.clear = async (signal) => {
    await clear(signal)
    cleared.resolve()
  }
  const { attemptID } = await account.reconnect("device")
  issued.resolve(grant)
  try {
    await expect(account.complete(attemptID)).resolves.toMatchObject({ confirmationRequired: true })
    await revoking.promise
    expect((await store.read())?.phase).toBe("revoking")
    await expect(account.complete(attemptID)).rejects.toMatchObject({ reason: "expired" })
    await expect(account.confirm(attemptID)).rejects.toMatchObject({ reason: "expired" })
    await expect(account.confirm(randomUUID())).rejects.toMatchObject({ reason: "account_busy" })
  } finally {
    release.resolve()
  }
  await cleared.promise
  await expect(account.complete(attemptID)).rejects.toMatchObject({ reason: "expired" })
  await expect(account.confirm(attemptID)).rejects.toMatchObject({ reason: "expired" })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "expired" } })
  expect(await store.read()).toBeUndefined()
  expect(storeState.subject).toBeNull()
  expect(events).toEqual(["enrolling", "device", "verifying", "revoking", "revoke"])
})

test("a stale confirmation after cancel publishes nothing", async () => {
  const { account, events, issued, store, storeState } = fixture()
  const started = await account.reconnect("device")
  issued.resolve(grant)
  const held = await account.complete(started.attemptID)
  expect(held).toMatchObject({ account: { email: "fixture@example.invalid" } })
  expect((await store.read())?.phase).toBe("verifying")
  await account.cancelEnrollment(started.attemptID)
  await expect(account.confirm(started.attemptID)).rejects.toMatchObject({ reason: "account_busy" })
  expect(await store.read()).toBeUndefined()
  expect(storeState.subject).toBeNull()
  expect(events).toEqual(["enrolling", "device", "verifying", "revoking", "revoke"])
})

test("confirming without a held attempt is refused", async () => {
  const { account } = fixture()
  await expect(account.confirm(randomUUID())).rejects.toMatchObject({ reason: "account_busy" })
})

test("confirming an already published reconnect is refused", async () => {
  const { account, issued } = fixture()
  const started = await account.reconnect("device")
  issued.resolve(grant)
  await account.complete(started.attemptID)
  await account.confirm(started.attemptID)
  await expect(account.confirm(started.attemptID)).rejects.toMatchObject({ reason: "account_busy" })
})

test("a callback retry after confirmation returns the published projection", async () => {
  const { account, issued } = fixture()
  const started = await account.reconnect("device")
  issued.resolve(grant)
  await account.complete(started.attemptID)
  await account.confirm(started.attemptID)
  const retried = await account.complete(started.attemptID)
  expect(retried).toEqual({
    displayName: "Fixture",
    account: { email: "fixture@example.invalid", name: "Fixture" },
    confirmationRequired: false,
  })
})

test("a callback during the gated publish joins the terminal result", async () => {
  const { account, issued, store } = fixture()
  const started = await account.reconnect("device")
  issued.resolve(grant)
  await account.complete(started.attemptID)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const write = store.write
  store.write = async (value, signal) => {
    if (value.phase === "active") {
      entered.resolve()
      await release.promise
    }
    return write(value, signal)
  }
  const confirming = account.confirm(started.attemptID)
  await entered.promise
  const callback = account.complete(started.attemptID)
  expect(await Promise.race([callback.then(() => "settled" as const), Promise.resolve("pending" as const)])).toBe(
    "pending",
  )
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  release.resolve()
  await expect(confirming).resolves.toEqual({
    displayName: "Fixture",
    account: { email: "fixture@example.invalid", name: "Fixture" },
    confirmationRequired: false,
  })
  await expect(callback).resolves.toEqual({
    displayName: "Fixture",
    account: { email: "fixture@example.invalid", name: "Fixture" },
    confirmationRequired: false,
  })
  expect(await account.read()).toMatchObject({ state: signedIn })
})

test("cancelling a held reconnect revokes the fresh grant and leaves the current state intact", async () => {
  const { account, events, issued, store } = fixture()
  const started = await account.reconnect("device")
  issued.resolve(grant)
  await account.complete(started.attemptID)
  await account.cancelEnrollment(started.attemptID)
  expect(await store.read()).toBeUndefined()
  expect(events).toEqual(["enrolling", "device", "verifying", "revoking", "revoke"])
})

test("reports a cancellation still settling as pending, and settles on the next read", async () => {
  const { account, issued, issuer } = fixture()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const revoke = issuer.revoke.bind(issuer)
  issuer.revoke = async (value) => {
    entered.resolve()
    await release.promise
    return revoke(value, AbortSignal.timeout(20_000))
  }
  const started = await account.reconnect("device")
  issued.resolve(grant)
  await account.complete(started.attemptID)
  const cancelling = account.cancelEnrollment(started.attemptID)
  await entered.promise

  // The DELETE has not settled at the CLI: enrollment is in progress, never a settled cancellation.
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  release.resolve()
  await cancelling
  expect((await account.read()).state.state).not.toBe("pending")
})

test("publishes the verified subject with the active grant and keeps it across sign-out", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-subject-"))
  const dir = join(root, "store")
  const values = new Map<string, string>()
  const native = (_env: string, handle: string) => ({
    async read() {
      return values.get(handle)
    },
    async write(value: string) {
      values.set(handle, value)
    },
    async clear() {
      return values.delete(handle)
    },
  })
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(store.verifiedSubject()).toBeNull()
        await store.write({ phase: "verifying", grant })
        await expect(store.write({ phase: "active", grant })).rejects.toMatchObject({ reason: "store_unavailable" })
        expect(store.verifiedSubject()).toBeNull()
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
        expect(store.verifiedSubject()).toBe(grant.sub)
      },
      native,
    )
    expect(accountStoreVersion(dir, "development")).not.toBeNull()
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(store.verifiedSubject()).toBe(grant.sub)
        await store.clear()
        expect(store.verifiedSubject()).toBe(grant.sub)
      },
      native,
    )
    expect(accountStoreVersion(dir, "development")).toBeNull()
    expect(values.size).toBe(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("adds the verified subject to an older account metadata file", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-subject-migration-"))
  const dir = join(root, "store")
  const file = join(dir, "development.keyring.sqlite")
  try {
    await withAccountStore(dir, "development", async () => {})
    {
      using legacy = new Database(file)
      legacy.run("ALTER TABLE account DROP COLUMN verified_sub")
    }
    const native = () => ({
      async read() {
        return undefined
      },
      async write() {},
      async clear() {
        return false
      },
    })
    await withAccountStore(dir, "development", async (store) => expect(store.verifiedSubject()).toBeNull(), native)
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(store.verifiedSubject()).toBeNull()
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
        expect(store.verifiedSubject()).toBe(grant.sub)
      },
      native,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const signingKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "der" })
  .toString("base64url")

/** A signed-in account that may select `org`, whose verified policy is served by `server`. */
function switchable(server: { url: URL }) {
  const setup = fixture()
  const { store, storeState, issuer } = setup
  const org = randomUUID()
  const owner = { ...grant, key: signingKey }
  storeState.record = { phase: "active", grant: owner }
  storeState.version = randomUUID()
  storeState.subject = sub
  store.rememberPolicy = async () => {}
  store.cachePolicy = async () => {}
  store.acknowledgePolicy = async () => {}
  const organizations = [{ id: org, name: "Synthetic Org", role: "member", managed: true }]
  issuer.organizations = async () => ({
    expiresAt: Date.now() + 60_000,
    account: sub,
    profile: { ...profile, organizations, hasPersonalAccount: true },
    state: { status: "available", organizations, hasPersonalAccount: true, lockedOrganizationId: null },
  })
  issuer.policy = async () => ({ origin: server.url.origin, access: randomUUID(), expiresAt: Date.now() + 60_000 })
  const consented = () => {
    const policySid = randomUUID()
    const refresh =
      "kilo_rt_" +
      Buffer.from(policySid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    return { ...owner, org, sid: policySid, refresh }
  }
  // The published selection: an organization, undefined for Personal, or null when no account is active.
  const selected = () => (storeState.record?.phase === "active" ? storeState.record.policy?.org : null)
  return { ...setup, managed: setup.account, org, consented, selected }
}

function policyServer() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const org = new URL(req.url).pathname.split("/")[3]
      return Response.json(
        { schema_version: 2, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
        { headers: { etag: '"switch"' } },
      )
    },
  })
}

/** The issuer's device endpoints for one organization grant, so the real client runs its device flow. */
function deviceIssuer(org: string, policy: { sid: string; refresh: string }) {
  return async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    if (url.endsWith("/device_authorization")) {
      expect(new URLSearchParams(await request.text()).get("org")).toBe(org)
      return Response.json({
        device_code: "device_code",
        user_code: "BCDF-GHJK",
        verification_uri: "http://localhost:8800/device",
        verification_uri_complete: "http://localhost:8800/device#user_code=BCDF-GHJK",
        interval: 1,
        expires_in: 60,
      })
    }
    expect(url).toBe("http://localhost:8800/token")
    const scope = "kilo-api:permission-policy.read"
    const claims = {
      iss: "http://localhost:8800",
      env: "development",
      client_id: "kilo-cli",
      sub,
      sid: policy.sid,
      aud: "kilo-api",
      scope,
      org,
      exp: Math.floor(Date.now() / 1000) + 600,
    }
    const access = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
    const standard = { access_token: access, expires_in: 600, token_type: "Bearer", scope }
    return Response.json({
      ...standard,
      issued_tokens: [{ ...standard, audience: "kilo-api" }],
      refresh_token: policy.refresh,
      refresh_token_expires_in: 30 * 86400,
    })
  }
}

test("a stepped organization switch that needs no consent completes in its start request", async () => {
  using server = policyServer()
  const { managed, issuer, storeState, org } = switchable(server)
  issuer.silentPolicy = async (target, owner) => ({ ...owner, org: target })
  const interactive = spyOn(issuer, "acquirePolicy")

  expect(await managed.startOrganization(org, "auto", async () => {}, AbortSignal.timeout(5_000))).toEqual({
    status: "completed",
  })
  expect(interactive).not.toHaveBeenCalled()
  expect(storeState.record).toMatchObject({ phase: "active", policy: { org } })
  // Nothing is left to complete or cancel.
  expect(managed.cancelOrganization()).toBe(false)
})

test("a remote stepped switch answers with the prefilled device code and finishes once approved", async () => {
  using server = policyServer()
  const { managed, issuer, storeState, org, consented, selected } = switchable(server)
  const approved = Promise.withResolvers<void>()
  issuer.acquirePolicy = async (_org, _grant, display, _open, _signal, receive, kind) => {
    expect(kind).toBe("device")
    display({
      kind: "device",
      url: "http://localhost:8800/device",
      completeUrl: "http://localhost:8800/device#user_code=BCDF-GHJK",
      code: "BCDF-GHJK",
      expiresAt: 1_000,
    })
    await approved.promise
    const policy = consented()
    await receive(policy, true)
    return policy
  }
  const start = await managed.startOrganization(org, "device", async () => {}, AbortSignal.timeout(5_000))
  expect(start).toEqual({
    status: "pending",
    attemptID: expect.any(String),
    kind: "device",
    url: "http://localhost:8800/device",
    completeUrl: "http://localhost:8800/device#user_code=BCDF-GHJK",
    code: "BCDF-GHJK",
    expiresAt: 1_000,
  })
  if (start.status !== "pending") throw new Error("expected a pending switch")
  // One switch at a time: a second start or a legacy selection waits for this one.
  await rejects(
    managed.startOrganization(null, "auto", async () => {}, AbortSignal.timeout(5_000)),
    {
      reason: "account_busy",
    },
  )
  await rejects(
    managed.organization(null, async () => {}, AbortSignal.timeout(5_000)),
    { reason: "account_busy" },
  )
  expect(selected()).toBeUndefined()

  approved.resolve()
  expect(await managed.completeOrganization(start.attemptID, AbortSignal.timeout(5_000))).toBe(true)
  expect(storeState.record).toMatchObject({ phase: "active", policy: { org } })
  await rejects(managed.completeOrganization(start.attemptID, AbortSignal.timeout(5_000)), {
    reason: "invalid_request",
  })
})

test("a local auto switch falls back to a device code when the browser cannot open", async () => {
  using server = policyServer()
  const { managed, issuer, storeState, org, consented } = switchable(server)
  const policy = consented()
  issuer.acquirePolicy = client("development", deviceIssuer(org, policy), async () => {}).acquirePolicy
  const saved = {
    DISPLAY: process.env.DISPLAY,
    SSH_CONNECTION: process.env.SSH_CONNECTION,
    SSH_TTY: process.env.SSH_TTY,
  }
  process.env.DISPLAY = ":0"
  delete process.env.SSH_CONNECTION
  delete process.env.SSH_TTY
  const opened: string[] = []
  try {
    const start = await managed.startOrganization(
      org,
      "auto",
      async (url) => {
        opened.push(url)
        throw new Error("no browser handler")
      },
      AbortSignal.timeout(5_000),
    )
    expect(opened).toHaveLength(1)
    expect(start).toMatchObject({
      status: "pending",
      kind: "device",
      completeUrl: "http://localhost:8800/device#user_code=BCDF-GHJK",
      code: "BCDF-GHJK",
    })
    if (start.status !== "pending") throw new Error("expected a pending switch")
    expect(await managed.completeOrganization(start.attemptID, AbortSignal.timeout(5_000))).toBe(true)
    expect(storeState.record).toMatchObject({ phase: "active", policy: { org, sid: policy.sid } })
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test("a browser stepped switch returns the opened URL and completes once approved", async () => {
  using server = policyServer()
  const { managed, issuer, org, consented, selected } = switchable(server)
  const policy = consented()
  const approval = Promise.withResolvers<void>()
  const opened: string[] = []
  issuer.acquirePolicy = async (target, _owner, _display, open, _signal, receive) => {
    await open("http://localhost:8800/authorize?org=" + target)
    await approval.promise
    await receive(policy, true)
    return policy
  }
  const start = await managed.startOrganization(
    org,
    "browser",
    async (url) => {
      opened.push(url)
    },
    AbortSignal.timeout(5_000),
  )
  expect(opened).toEqual(["http://localhost:8800/authorize?org=" + org])
  expect(start).toMatchObject({
    status: "pending",
    kind: "browser",
    url: "http://localhost:8800/authorize?org=" + org,
  })
  if (start.status !== "pending") throw new Error("expected a pending browser switch")
  const completion = managed.completeOrganization(start.attemptID, AbortSignal.timeout(5_000))
  approval.resolve()
  expect(await completion).toBe(true)
  expect(selected()).toBe(org)
})

test("an abandoned pending switch times out and releases the organization switch slot", async () => {
  using server = policyServer()
  const { store, storeState, issuer, org } = switchable(server)
  const stopped = Promise.withResolvers<void>()
  issuer.acquirePolicy = async (_target, _owner, display, _open, signal) => {
    display({ kind: "device", url: "http://localhost:8800/device", code: "BCDF-GHJK", expiresAt: 1_000 })
    const aborted = Promise.withResolvers<never>()
    signal.addEventListener("abort", () => aborted.reject(signal.reason), { once: true })
    try {
      return await aborted.promise
    } finally {
      stopped.resolve()
    }
  }
  const managed = managedAccount(
    async (use) => use(store, issuer),
    () => storeState.version,
    Date.now,
    30,
  )
  const start = await managed.startOrganization(org, "device", async () => {}, AbortSignal.timeout(5_000))
  if (start.status !== "pending") throw new Error("expected a pending switch")
  await stopped.promise
  await rejects(
    managed.completeOrganization(start.attemptID, AbortSignal.timeout(5_000)),
    (error: unknown) => error instanceof AccountError && ["cancelled", "invalid_request"].includes(error.reason),
  )
  issuer.silentPolicy = async (target, owner) => ({ ...owner, org: target })
  expect(await managed.startOrganization(org, "auto", async () => {}, AbortSignal.timeout(5_000))).toEqual({
    status: "completed",
  })
})

test("an explicit browser switch reports that the browser could not open", async () => {
  using server = policyServer()
  const { managed, issuer, org, consented, selected } = switchable(server)
  issuer.acquirePolicy = client("development", deviceIssuer(org, consented()), async () => {}).acquirePolicy
  await rejects(
    managed.startOrganization(
      org,
      "browser",
      async () => {
        throw new Error("no browser handler")
      },
      AbortSignal.timeout(5_000),
    ),
    { reason: "browser_unavailable" },
  )
  expect(selected()).toBeUndefined()
  // The refusal released the switch: a new one may start.
  issuer.silentPolicy = async (target, owner) => ({ ...owner, org: target })
  expect(await managed.startOrganization(org, "auto", async () => {}, AbortSignal.timeout(5_000))).toEqual({
    status: "completed",
  })
})

test.each(["cancel", "disconnect", "logout"] as const)(
  "a pending stepped switch stops its consent and keeps the selection on %s",
  async (ending) => {
    using server = policyServer()
    const { managed, issuer, org, selected } = switchable(server)
    const stopped = Promise.withResolvers<void>()
    issuer.acquirePolicy = async (_org, _grant, display, _open, signal) => {
      display({ kind: "device", url: "http://localhost:8800/device", code: "BCDF-GHJK", expiresAt: 1_000 })
      const aborted = Promise.withResolvers<never>()
      signal.addEventListener("abort", () => aborted.reject(signal.reason), { once: true })
      try {
        return await aborted.promise
      } finally {
        stopped.resolve()
      }
    }
    const start = await managed.startOrganization(org, "device", async () => {}, AbortSignal.timeout(5_000))
    if (start.status !== "pending") throw new Error("expected a pending switch")
    expect(managed.cancelOrganization("another-attempt")).toBe(false)
    if (ending === "cancel") {
      expect(managed.cancelOrganization(start.attemptID)).toBe(true)
      await stopped.promise
      await rejects(
        managed.completeOrganization(start.attemptID, AbortSignal.timeout(5_000)),
        (error: unknown) => error instanceof AccountError && ["cancelled", "invalid_request"].includes(error.reason),
      )
    } else if (ending === "disconnect") {
      const host = new AbortController()
      const completing = managed.completeOrganization(start.attemptID, host.signal)
      host.abort()
      await rejects(completing, { reason: "cancelled" })
    } else {
      await managed.logout()
      await stopped.promise
    }
    if (ending !== "logout") {
      expect(selected()).toBeUndefined()
      issuer.silentPolicy = async (target, owner) => ({ ...owner, org: target })
      expect(await managed.startOrganization(org, "auto", async () => {}, AbortSignal.timeout(5_000))).toEqual({
        status: "completed",
      })
    }
  },
)

test("accountFailure preserves AccountContextError reasons instead of collapsing them to unavailable", () => {
  expect(
    accountFailure(
      new AccountContextError({
        reason: "locked_organization_access_blocked",
        message: "Access to the required Kilo organization is blocked.",
      }),
    ),
  ).toEqual({ state: "failed", reason: "organization_access_blocked" })
  expect(
    accountFailure(
      new AccountContextError({ reason: "lock_conflict", message: "Multiple organizations restrict this account" }),
    ),
  ).toEqual({ state: "failed", reason: "organization_access_blocked" })
  expect(
    accountFailure(new AccountContextError({ reason: "credential_rejected", message: "Credential rejected" })),
  ).toEqual({ state: "failed", reason: "inactive" })
})

test("non-interactive serve sign-in for a locked SSO org commits fail-closed until the org is authorized", async () => {
  using server = policyServer()
  const org = randomUUID()
  const policySid = randomUUID()
  const policyGrant = {
    sub: grant.sub,
    key: grant.key,
    org,
    sid: policySid,
    refresh:
      "kilo_rt_" +
      Buffer.from(policySid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const base = fixture()
  let gatewayCalls = 0
  base.issuer.silentPolicy = async () => undefined
  base.issuer.organizations = async () => ({
    account: grant.sub,
    expiresAt: Date.now() + 60_000,
    profile: { email: profile.email, organizations: [{ id: org, name: "Locked SSO Org", role: "member" }] },
    state: {
      status: "available",
      hasPersonalAccount: false,
      lockedOrganizationId: org,
      lockedOrganization: { status: "available", name: "Locked SSO Org" },
      organizations: [{ id: org, managed: true }],
    },
  })
  base.issuer.gateway = async () => {
    gatewayCalls++
    return Response.json({ ok: true })
  }
  let ingestCalls = 0
  base.issuer.ingestCredential = async () => {
    ingestCalls++
    return "ingest-token"
  }
  base.issuer.policy = async () => ({
    access: "policy-token",
    expiresAt: Date.now() + 60_000,
    origin: server.url.origin,
  })
  base.issuer.acquirePolicy = async (_target, _owner, display, _open, _signal, receive) => {
    display({
      kind: "device",
      url: "http://localhost:8800/device",
      completeUrl: "http://localhost:8800/device#user_code=LMNP-QRST",
      code: "LMNP-QRST",
      expiresAt: Date.now() + 60_000,
    })
    await receive(policyGrant, true)
    return policyGrant
  }
  base.store.rememberPolicy = async () => {}
  base.store.cachePolicy = async () => {}

  const managed = managedAccount(
    (use) => use(base.store, base.issuer),
    () => base.store.version(),
    () => base.clock.now,
    60_000,
    { window: true },
  )

  // 1. Background enrollment succeeds in a fail-closed organizationRequired state (never revoking the grant).
  const auth = await managed.start("device")
  base.issued.resolve(grant)
  await managed.complete(auth.attemptID)
  expect(base.storeState.record).toMatchObject({
    phase: "active",
    grant: { sub: grant.sub },
    organizationRequired: "organization_locked",
  })

  // 2. Profile read succeeds (so VS Code / TUI can show the org picker) and skips personal balance.
  const prof = await managed.profile(false, AbortSignal.timeout(5_000))
  expect("profile" in prof).toBe(true)
  if ("profile" in prof) {
    expect(prof.organization).toBeUndefined()
    expect(prof.balance).toBeUndefined()
  }
  expect(base.counts.balance).toBe(0)

  // 3. Gateway, Cloud Sessions, Hosted Account, Ingest, Presence, and Live Connect ALL fail closed before the required org is authorized.
  const current = await managed.read()
  expect(current.state.state).toBe("signed_in")
  const ver = current.state.state === "signed_in" ? current.state.version! : ""
  const owner = ingestOwnerId(environment(process.env.KILO_CLI_UTS_ENVIRONMENT), grant.sub)
  await rejects(managed.gateway(ver, "http://localhost:3010/api/v1/models", {}), {
    reason: "organization_access_blocked",
  })
  await rejects(managed.readSessions([], AbortSignal.timeout(5_000)), { reason: "organization_access_blocked" })
  await rejects(managed.hostedAccount({ personal: true }), { reason: "organization_access_blocked" })
  expect(await managed.sessionIngestCredential(owner)).toBeUndefined()
  expect(ingestCalls).toBe(0)
  expect(await managed.exa("{}", AbortSignal.timeout(5_000))).toBeUndefined()
  const presenceBefore = managed.presenceSession()
  expect(presenceBefore).toBeDefined()
  expect(await presenceBefore!.requestTicket("http://localhost:3010", AbortSignal.timeout(5_000))).toBeUndefined()
  expect(base.counts.events).toBe(0)
  await rejects(managed.liveConnectCredential(), { reason: "organization_access_blocked" })
  expect(gatewayCalls).toBe(0)

  // 4. Authorizing the required org clears organizationRequired and unblocks gateway dispatch.
  const started = await managed.startOrganization(org, "device", async () => {}, AbortSignal.timeout(5_000))
  expect(started).toMatchObject({ status: "pending", kind: "device", code: "LMNP-QRST" })
  if (started.status !== "pending") throw new Error("expected pending")
  expect(await managed.completeOrganization(started.attemptID, AbortSignal.timeout(5_000))).toBe(true)
  expect(base.storeState.record).toEqual({ phase: "active", grant, policy: policyGrant })

  const after = await managed.read()
  expect(after.state.state).toBe("signed_in")
  const afterVer = after.state.state === "signed_in" ? after.state.version! : ""
  const res = await managed.gateway(afterVer, "http://localhost:3010/api/v1/models", {})
  expect(res.status).toBe(200)
  expect(gatewayCalls).toBe(1)
  const ingestAfter = await managed.sessionIngestCredential(owner)
  expect(ingestAfter?.token).toBe("ingest-token")
  expect(ingestCalls).toBe(1)
  const presenceAfter = managed.presenceSession()
  expect(presenceAfter).toBeDefined()
  const ticketAfter = await presenceAfter!.requestTicket("http://localhost:3010", AbortSignal.timeout(5_000))
  expect(ticketAfter?.status).toBe(200)
  expect(base.counts.events).toBe(1)
})

test("runAccountStatus threads stored organizationRequired through readAccountStatus when Personal becomes available on server", async () => {
  const base = fixture()
  base.storeState.record = { phase: "active", grant, organizationRequired: "organization_locked" }
  base.storeState.version = "v-org-req"
  base.issuer.organizations = async () => ({
    account: grant.sub,
    expiresAt: Date.now() + 60_000,
    profile: { email: profile.email, organizations: [] },
    state: { status: "available", hasPersonalAccount: true, lockedOrganizationId: null, organizations: [] },
  })
  const lines: string[] = []
  const log = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "))
  })
  try {
    const exit = await runAccountStatus({
      run: async (use) => use(base.store, base.issuer),
      readVersion: () => base.store.version(),
      binary: "kilo",
      signal: AbortSignal.timeout(5_000),
    })
    expect(exit).toBe(0)
  } finally {
    log.mockRestore()
  }
  const output = lines.join("\n")
  expect(output).toContain("organization authorization required")
  expect(output).toContain("kilo account personal")
  expect(output).not.toContain("Selected account: Personal")
})

test("selecting Personal after an admin lifts an org lock clears organizationRequired and admits gateway work", async () => {
  const { account: managed, issuer, issued, storeState } = fixture()
  const org = randomUUID()
  const expiresAt = Date.now() + 60_000
  let locked = true
  let gatewayCalls = 0
  issuer.organizations = async () => ({
    account: grant.sub,
    expiresAt,
    profile: { email: profile.email, organizations: [{ id: org, name: "Locked SSO Org", role: "member" }] },
    state: locked
      ? {
          status: "available",
          hasPersonalAccount: false,
          lockedOrganizationId: org,
          lockedOrganization: { name: "Locked SSO Org", status: "available" },
          organizations: [{ id: org, managed: true }],
        }
      : {
          status: "available",
          hasPersonalAccount: true,
          lockedOrganizationId: null,
          organizations: [{ id: org, managed: true }],
        },
  })
  issuer.silentPolicy = async () => undefined
  issuer.gateway = async () => {
    gatewayCalls++
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }

  const started = await managed.start("device")
  issued.resolve(grant)
  await managed.complete(started.attemptID)
  expect(storeState.record).toMatchObject({ phase: "active", organizationRequired: "organization_locked" })

  // Admin lifts the org lock and enables Personal access; selecting Personal clears organizationRequired.
  locked = false
  const switched = await managed.startOrganization(null, "auto", async () => {}, AbortSignal.timeout(5_000))
  expect(switched).toEqual({ status: "completed" })
  expect(storeState.record).toMatchObject({ phase: "active" })
  expect(
    storeState.record && "organizationRequired" in storeState.record
      ? storeState.record.organizationRequired
      : undefined,
  ).toBeUndefined()

  const after = await managed.read(true)
  const afterVer = after.state.state === "signed_in" ? after.state.version! : ""
  const res = await managed.gateway(afterVer, "http://localhost:3010/api/v1/models", {})
  expect(res.status).toBe(200)
  expect(gatewayCalls).toBe(1)
})

test("start retires a confirmed-inactive stored grant instead of failing with already_signed_in", async () => {
  const { account, issuer, issued, events, storeState } = fixture()
  const nextSid = randomUUID()
  const nextRefresh =
    "kilo_rt_" +
    Buffer.from(nextSid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const nextGrant = { sub: "replacement-subject", sid: nextSid, refresh: nextRefresh, key: "next-key" }

  const first = await account.start("device")
  const firstDone = account.complete(first.attemptID)
  issued.resolve(grant)
  await firstDone
  expect(storeState.record).toMatchObject({ phase: "active", grant })

  // Issuer revokes the stored grant; profile reads fail inactive while disk still holds phase: "active".
  let live = false
  issuer.status = async () => {
    expect(storeState.held).toBe(false)
    return live
  }
  expect(await account.read(false, true)).toEqual({ state: { state: "failed", reason: "inactive" } })

  // Starting a fresh login introspects outside the lock, revokes/clears the dead record, and opens enrollment.
  const secondIssued = Promise.withResolvers<typeof grant>()
  issuer.acquire = async (flow, _key, display) => {
    events.push(flow)
    display({ kind: "device", url: "http://localhost:8800/device", code: "WXYZ-2345", expiresAt: Date.now() + 60_000 })
    return secondIssued.promise
  }
  const second = await account.start("device")
  expect(second.instructions).toBe("Open URL and enter code: WXYZ-2345")
  expect(events).toContain("revoke")

  live = true
  const secondDone = account.complete(second.attemptID)
  secondIssued.resolve(nextGrant)
  await secondDone
  expect(storeState.record).toMatchObject({ phase: "active", grant: nextGrant })
})

test("start keeps refusing with already_signed_in when introspection fails transiently", async () => {
  const { account, issuer, issued, events, storeState } = fixture()
  const first = await account.start("device")
  const firstDone = account.complete(first.attemptID)
  issued.resolve(grant)
  await firstDone

  let heldDuringStatus: boolean | undefined
  issuer.status = async () => {
    heldDuringStatus = storeState.held
    throw new AccountError("Issuer HTTP 503", "unavailable")
  }
  await expect(account.start("device")).rejects.toMatchObject({ reason: "already_signed_in" })
  expect(heldDuringStatus).toBe(false)
  expect(events).not.toContain("revoke")
  expect(storeState.record).toMatchObject({ phase: "active", grant })
})

test("retireInactiveAccount does not evict a newer grant written while introspection is in flight", async () => {
  const { store, storeState, issuer, events } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = "v1"
  const introspecting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<boolean>()
  issuer.status = async () => {
    expect(storeState.held).toBe(false)
    introspecting.resolve()
    return release.promise
  }
  const run: LocalAccount = async (fn) => {
    storeState.held = true
    try {
      return await fn(store, issuer)
    } finally {
      storeState.held = false
    }
  }

  const retiring = retireInactiveAccount(run, new AbortController().signal)
  await introspecting.promise

  // Another process replaced the record before introspection returned false.
  const newer = { ...grant, key: "newer-key" }
  storeState.record = { phase: "active", grant: newer }
  storeState.version = "v2"
  release.resolve(false)
  await retiring

  expect(events).not.toContain("revoke")
  expect(storeState.record).toMatchObject({ phase: "active", grant: newer })
})

test("reconnect preserves verifiedSubject enforcement after retiring an inactive grant", async () => {
  const { account, issuer, issued, storeState } = fixture()
  const first = await account.start("device")
  const firstDone = account.complete(first.attemptID)
  issued.resolve(grant)
  await firstDone
  expect(storeState.subject).toBe(sub)

  issuer.status = async () => {
    expect(storeState.held).toBe(false)
    return false
  }
  const mismatch = Promise.withResolvers<typeof grant>()
  const otherSid = randomUUID()
  const otherRefresh =
    "kilo_rt_" +
    Buffer.from(otherSid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  issuer.acquire = async (_flow, _key, display) => {
    display({ kind: "device", url: "http://localhost:8800/device", code: "QRST-6789", expiresAt: Date.now() + 60_000 })
    return mismatch.promise
  }
  issuer.revoke = async () => {}

  const challenge = await account.reconnect("device")
  const completed = account.complete(challenge.attemptID)
  mismatch.resolve({ sub: "different-subject", sid: otherSid, refresh: otherRefresh, key: "other-key" })
  await expect(completed).rejects.toMatchObject({ reason: "account_mismatch" })
})

test("retireInactiveAccount with real status parser ignores local clock skew and mismatched binding, revoking only explicit active:false", async () => {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const realGrant = { ...grant, key }
  let introspectReply: Record<string, unknown> = {
    active: true,
    sub,
    sid,
    iss: "http://localhost:8800",
    client_id: "kilo-cli",
    scope: "kilo-api:profile.read",
    exp: Math.floor(Date.now() / 1000) - 30,
  }
  let revoked = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/introspect") return Response.json(introspectReply)
      if (url.pathname === "/revoke") {
        revoked++
        return new Response(null, { status: 200 })
      }
      return new Response(null, { status: 404 })
    },
  })
  const prevIssuer = process.env.KILO_CLI_UTS_DEV_ISSUER
  process.env.KILO_CLI_UTS_DEV_ISSUER = server.url.origin
  try {
    introspectReply.iss = server.url.origin
    const oauth = client("development")
    const { store, storeState } = fixture(undefined, oauth)
    storeState.record = { phase: "active", grant: realGrant }
    storeState.version = "v1"
    const run: LocalAccount = async (fn) => {
      storeState.held = true
      try {
        return await fn(store, oauth)
      } finally {
        storeState.held = false
      }
    }

    // Fast local clock on an issuer-active grant must NOT retire or revoke.
    expect(await retireInactiveAccount(run, AbortSignal.timeout(5_000))).toBe(false)
    expect(revoked).toBe(0)
    expect(storeState.record).toMatchObject({ phase: "active", grant: realGrant })

    // Mismatched subject with a past exp must fail closed and NOT retire or revoke.
    introspectReply = { ...introspectReply, sub: "other-subject" }
    expect(await retireInactiveAccount(run, AbortSignal.timeout(5_000))).toBe(false)
    expect(revoked).toBe(0)
    expect(storeState.record).toMatchObject({ phase: "active", grant: realGrant })

    // Authoritative active:false retires and revokes the dead grant.
    introspectReply = { active: false }
    expect(await retireInactiveAccount(run, AbortSignal.timeout(5_000))).toBe(true)
    expect(revoked).toBe(1)
    expect(storeState.record).toBeUndefined()
  } finally {
    if (prevIssuer === undefined) delete process.env.KILO_CLI_UTS_DEV_ISSUER
    else process.env.KILO_CLI_UTS_DEV_ISSUER = prevIssuer
    server.stop(true)
  }
})

test("start clears an unbound cold-start window preference when retiring an inactive grant", async () => {
  const staleOrg = "11111111-1111-4111-8111-111111111111"
  const { store, storeState, issuer, events } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = "v1"
  let active = false
  issuer.status = async () => {
    expect(storeState.held).toBe(false)
    return active
  }
  const nextSid = randomUUID()
  const nextRefresh =
    "kilo_rt_" +
    Buffer.from(nextSid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const nextGrant = { sub: "new-subject", sid: nextSid, refresh: nextRefresh, key: "next-key" }
  const nextIssued = Promise.withResolvers<typeof grant>()
  issuer.acquire = async (flow, _key, display) => {
    events.push(flow)
    display({ kind: "device", url: "http://localhost:8800/device", code: "MNOP-4567", expiresAt: Date.now() + 60_000 })
    return nextIssued.promise
  }
  let silentPolicyCalls = 0
  issuer.silentPolicy = async () => {
    silentPolicyCalls++
    return undefined
  }
  const account = managedAccount(
    async (fn) => {
      storeState.held = true
      try {
        return await fn(store, issuer)
      } finally {
        storeState.held = false
      }
    },
    store.version,
    () => 0,
    600_000,
    { window: true, org: staleOrg },
  )

  // Cold-start read fails inactive before binding preference; starting login retires the dead grant and clears preference.
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "inactive" } })
  const started = await account.start("device")
  active = true
  const done = account.complete(started.attemptID)
  nextIssued.resolve(nextGrant)
  await done

  const after = await account.read()
  expect(after).toMatchObject({ state: { state: "signed_in" } })
  expect("organization" in after ? after.organization : undefined).toBeUndefined()
  expect(silentPolicyCalls).toBe(0)
})

test("ordinary window sign-in after retire, cancel, and process restart drops an unbound workspace preference", async () => {
  const staleOrg = "11111111-1111-4111-8111-111111111111"
  const { store, storeState, issuer } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = "v1"
  let active = false
  issuer.status = async () => active
  let silentPolicyCalls = 0
  issuer.silentPolicy = async (_org, accountGrant) => {
    silentPolicyCalls++
    return { ...accountGrant, org: staleOrg }
  }
  const run: LocalAccount = async (fn) => {
    storeState.held = true
    try {
      return await fn(store, issuer)
    } finally {
      storeState.held = false
    }
  }

  // First process retires the dead grant, then the user cancels enrollment before authorization.
  const firstPending = Promise.withResolvers<typeof grant>()
  issuer.acquire = async (_flow, _key, display, _open, signal) => {
    display({ kind: "device", url: "http://localhost:8800/device", code: "ABCD-1234", expiresAt: Date.now() + 60_000 })
    signal.addEventListener("abort", () => firstPending.reject(signal.reason), { once: true })
    return firstPending.promise
  }
  const firstProcess = managedAccount(run, store.version, () => 0, 600_000, { window: true, org: staleOrg })
  const started = await firstProcess.start("device")
  await firstProcess.cancelEnrollment(started.attemptID)
  expect(storeState.record).toBeUndefined()

  // New process restarts with the old workspace preference still passed in env, now with an empty store.
  const nextSid = randomUUID()
  const nextRefresh =
    "kilo_rt_" +
    Buffer.from(nextSid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const userB = { sub: "user-b-subject", sid: nextSid, refresh: nextRefresh, key: "user-b-key" }
  const secondIssued = Promise.withResolvers<typeof grant>()
  issuer.acquire = async (_flow, _key, display) => {
    display({ kind: "device", url: "http://localhost:8800/device", code: "EFGH-5678", expiresAt: Date.now() + 60_000 })
    return secondIssued.promise
  }
  issuer.organizations = async () => ({
    account: userB.sub,
    expiresAt: Date.now() + 60_000,
    profile: { email: "b@example.invalid", organizations: [{ id: staleOrg, name: "Shared Org", role: "member" }] },
    state: {
      status: "available",
      hasPersonalAccount: true,
      lockedOrganizationId: null,
      organizations: [{ id: staleOrg, managed: false }],
    },
  })

  const restarted = managedAccount(run, store.version, () => 0, 600_000, { window: true, org: staleOrg })
  const login = await restarted.start("device")
  active = true
  const done = restarted.complete(login.attemptID)
  secondIssued.resolve(userB)
  await done

  const after = await restarted.read()
  expect(after).toMatchObject({ state: { state: "signed_in" } })
  expect("organization" in after ? after.organization : undefined).toBeUndefined()
  expect(silentPolicyCalls).toBe(0)
})

test("ordinary sign-in clears a bound preference from an externally signed-out session at commit time", async () => {
  const oldOrg = "11111111-1111-4111-8111-111111111111"
  using policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json(
        { schema_version: 1, organization_id: oldOrg, revision: 1, max_age_seconds: 60, managed: false, policy: {} },
        { headers: { etag: '"p1"' } },
      )
    },
  })
  const { store, storeState, issuer } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = "v1"
  issuer.silentPolicy = async (_org, accountGrant) => ({ ...accountGrant, org: oldOrg })
  issuer.policy = async () => ({
    access: "policy-token",
    expiresAt: Date.now() + 60_000,
    origin: policyServer.url.origin,
  })
  issuer.organizations = async (accountGrant) => ({
    account: accountGrant.sub,
    expiresAt: Date.now() + 60_000,
    profile: { email: "user@example.invalid", organizations: [{ id: oldOrg, name: "Shared Org", role: "member" }] },
    state: {
      status: "available",
      hasPersonalAccount: true,
      lockedOrganizationId: null,
      organizations: [{ id: oldOrg, managed: false }],
    },
  })
  const run: LocalAccount = async (fn) => {
    storeState.held = true
    try {
      return await fn(store, issuer)
    } finally {
      storeState.held = false
    }
  }
  const account = managedAccount(run, store.version, () => 0, 600_000, { window: true, org: oldOrg })
  // Initial read binds `preference` to `grant.sub` / `grant.sid`.
  expect(await account.read()).toMatchObject({ state: { state: "signed_in" }, organization: oldOrg })
  expect(account.windowOrganization()).toBe(oldOrg)

  // External process signs out (store now empty), then a new account signs in through this process.
  storeState.record = undefined
  storeState.version = null
  const nextSid = randomUUID()
  const nextRefresh =
    "kilo_rt_" +
    Buffer.from(nextSid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const userB = { sub: "user-b-subject", sid: nextSid, refresh: nextRefresh, key: "user-b-key" }
  const secondIssued = Promise.withResolvers<typeof grant>()
  issuer.acquire = async (_flow, _key, display) => {
    display({ kind: "device", url: "http://localhost:8800/device", code: "WXYZ-9876", expiresAt: Date.now() + 60_000 })
    return secondIssued.promise
  }
  const login = await account.start("device")
  const done = account.complete(login.attemptID)
  secondIssued.resolve(userB)
  await done

  // Immediately after commit (before any follow-up read), the old bound preference must already be gone.
  expect(account.windowOrganization()).toBeUndefined()
  const after = await account.read()
  expect(after).toMatchObject({ state: { state: "signed_in" } })
  expect("organization" in after ? after.organization : undefined).toBeUndefined()
})

test("reconnect preserves an unbound workspace preference when retiring an inactive grant for the same account", async () => {
  const workspaceOrg = "11111111-1111-4111-8111-111111111111"
  using policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json(
        {
          schema_version: 1,
          organization_id: workspaceOrg,
          revision: 1,
          max_age_seconds: 60,
          managed: false,
          policy: {},
        },
        { headers: { etag: '"p2"' } },
      )
    },
  })
  const { store, storeState, issuer } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = "v1"
  storeState.subject = grant.sub
  let active = false
  issuer.status = async () => active
  issuer.revoke = async () => {}
  issuer.silentPolicy = async (_org, accountGrant) => ({ ...accountGrant, org: workspaceOrg })
  issuer.policy = async () => ({
    access: "policy-token",
    expiresAt: Date.now() + 60_000,
    origin: policyServer.url.origin,
  })
  issuer.organizations = async () => ({
    account: grant.sub,
    expiresAt: Date.now() + 60_000,
    profile: { email: profile.email, organizations: [{ id: workspaceOrg, name: "Team", role: "member" }] },
    state: {
      status: "available",
      hasPersonalAccount: true,
      lockedOrganizationId: null,
      organizations: [{ id: workspaceOrg, managed: false }],
    },
  })
  const nextSid = randomUUID()
  const nextRefresh =
    "kilo_rt_" +
    Buffer.from(nextSid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const reconnected = { sub: grant.sub, sid: nextSid, refresh: nextRefresh, key: "reconnected-key" }
  const nextIssued = Promise.withResolvers<typeof grant>()
  issuer.acquire = async (_flow, _key, display) => {
    display({ kind: "device", url: "http://localhost:8800/device", code: "LMNO-1234", expiresAt: Date.now() + 60_000 })
    return nextIssued.promise
  }
  const run: LocalAccount = async (fn) => {
    storeState.held = true
    try {
      return await fn(store, issuer)
    } finally {
      storeState.held = false
    }
  }
  const account = managedAccount(run, store.version, () => 0, 600_000, { window: true, org: workspaceOrg })
  const started = await account.reconnect("device")
  active = true
  const done = account.complete(started.attemptID)
  nextIssued.resolve(reconnected)
  await done

  expect(account.windowOrganization()).toBe(workspaceOrg)
  expect(await account.read()).toMatchObject({ state: { state: "signed_in" }, organization: workspaceOrg })
})

test("reconnect on a store without verified_sub drops an unbound workspace preference when confirming a different account", async () => {
  const workspaceOrg = "11111111-1111-4111-8111-111111111111"
  const { store, storeState, issuer } = fixture()
  storeState.record = { phase: "active", grant }
  storeState.version = "v1"
  storeState.subject = null
  let active = false
  issuer.status = async () => active
  issuer.revoke = async () => {}
  const nextSid = randomUUID()
  const nextRefresh =
    "kilo_rt_" +
    Buffer.from(nextSid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const userB = { sub: "user-b-subject", sid: nextSid, refresh: nextRefresh, key: "user-b-key" }
  const nextIssued = Promise.withResolvers<typeof grant>()
  issuer.acquire = async (_flow, _key, display) => {
    display({ kind: "device", url: "http://localhost:8800/device", code: "QRST-5678", expiresAt: Date.now() + 60_000 })
    return nextIssued.promise
  }
  const run: LocalAccount = async (fn) => {
    storeState.held = true
    try {
      return await fn(store, issuer)
    } finally {
      storeState.held = false
    }
  }
  const account = managedAccount(run, store.version, () => 0, 600_000, { window: true, org: workspaceOrg })
  const started = await account.reconnect("device")
  active = true
  const done = account.complete(started.attemptID)
  nextIssued.resolve(userB)
  const pending = await done
  expect(pending).toMatchObject({ confirmationRequired: true })
  await account.confirm(started.attemptID)

  expect(account.windowOrganization()).toBeUndefined()
  const after = await account.read()
  expect(after).toMatchObject({ state: { state: "signed_in" } })
  expect("organization" in after ? after.organization : undefined).toBeUndefined()
})
