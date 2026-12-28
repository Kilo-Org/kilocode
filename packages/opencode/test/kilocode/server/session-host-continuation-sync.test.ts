// Regression: the real continuation route must acknowledge the full transcript
// with only the request's Effect instance — no ambient AsyncLocalStorage.
//
// The route resolves the worktree with InstanceStore; the acknowledged sync
// crosses an Effect→Promise boundary into the application runtime, where the request fiber is gone.
// This drives the real handler, the real syncForContinuation/fullSync, and a
// local fake ingest/Cloud boundary, and asserts every message/part/diff is
// acknowledged before the provider dispatch (and never on failure).

import { SessionHostApi, SessionHostPaths } from "@/kilocode/server/httpapi/groups/session-host"
import { sessionHostHandlers } from "@/kilocode/server/httpapi/handlers/session-host"
import { Authorization } from "@/server/routes/instance/httpapi/middleware/authorization"
import { schemaErrorLayer } from "@/server/routes/instance/httpapi/middleware/schema-error"
import { InstanceRef } from "@/effect/instance-ref"
import { AppNodeBuilderV1 } from "@/effect/app-node-builder-v1"
import { attach } from "@/effect/run-service"
import { fileCredentials } from "@/kilocode/account/file"
import type { LocalAccount } from "@/kilocode/account/local"
import { managedAccount, serveAccount } from "@/kilocode/account/serve"
import { accountStoreVersion, withAccountStore } from "@/kilocode/account/store"
import { client } from "@/kilocode/account/uts"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionHost } from "@/kilocode/session-hosting"
import { testHostedEnv } from "../session-hosting/hosted-account-fixture"
import { CloudRepository } from "@/kilocode/cloud/repository"
import type { InstanceContext } from "@/project/instance-context"
import { context as instanceContext } from "@/project/instance-context"
import { InstanceStore } from "@/project/instance-store"
import { MessageID, PartID } from "@/session/schema"
import { Session } from "@/session/session"
import { Storage } from "@/storage/storage"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { memoMap } from "@opencode-ai/core/effect/memo-map"
import { Database } from "@opencode-ai/core/database/database"
import { afterAll, expect, spyOn } from "bun:test"
import { $ } from "bun"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { tmpdir as systemTmpdir } from "node:os"
import { Effect, Fiber, Layer, ManagedRuntime } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpRouter } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi"
import { NodeHttpServer } from "@effect/platform-node"
import fs from "fs/promises"
import path from "path"
import { testEffect } from "../../lib/effect"
import { KiloSessions } from "@/kilo-sessions/kilo-sessions"
import { MessageV2 } from "@/session/message-v2"
import { tmpdir } from "../../fixture/fixture"

// The services the seeds and reads use, built on the process-wide memo map so they are the same instances the
// route and the production session sync resolve.
const runtime = ManagedRuntime.make(
  AppNodeBuilderV1.build(LayerNode.group([Session.node, Storage.node, InstanceStore.node])),
  { memoMap },
)
const services = {
  runPromise: <A, E>(effect: Effect.Effect<A, E, ManagedRuntime.ManagedRuntime.Services<typeof runtime>>) =>
    runtime.runPromise(attach(effect)),
}

const ACCOUNT = "oauth/route-account"
const OTHER_ACCOUNT = "oauth/other-route-account"
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "der" })
  .toString("base64url")
function grantFor(sub: string) {
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
  return { sub, sid, key, refresh }
}
const primary = grantFor(ACCOUNT)
const other = grantFor(OTHER_ACCOUNT)
const grants = [primary, other]
const PROFILE_SCOPE = "kilo-api:profile.read"
const INGEST_SCOPE = "session-ingest:sessions.write"
let ingestToken: string | undefined
let hostedToken: string | undefined
const exchanges: string[] = []

interface Relay {
  ingest: Map<string, { data: { type: string }[] }>
  order: string[]
  body: unknown
  sessionStatus: number
  ingestStatus: number
  /** Runs before the defaults answer, so a test can hold preparation before the sync. */
  defaults?: () => Promise<void>
  /** While set, an ingest request is recorded and then held until it resolves. */
  ingestHold?: Promise<void>
  /** While set, a share bootstrap is recorded and then held until it resolves. */
  sessionHold?: Promise<void>
}

const relay: Relay = { ingest: new Map(), order: [], body: undefined, sessionStatus: 200, ingestStatus: 200 }

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request, server) {
    const url = new URL(request.url)
    const text = request.method === "POST" ? await request.text() : ""
    if (url.pathname === "/introspect") {
      const grant = grants.find((item) => item.refresh === new URLSearchParams(text).get("token"))
      if (!request.headers.has("dpop") || !grant) return Response.json({ active: false })
      return Response.json({
        active: true,
        sub: grant.sub,
        sid: grant.sid,
        iss: server.url.origin,
        client_id: "kilo-cli",
        token_type: "refresh_token",
        scope: [PROFILE_SCOPE, INGEST_SCOPE, "cloud-agent-next:sessions.read", "cloud-agent-next:sessions.write"].join(" "),
        exp: Math.floor(Date.now() / 1000) + 600,
      })
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(text)
      const scope = form.get("scope")
      const grant = grants.find((item) => item.refresh === form.get("refresh_token"))
      const audience =
        scope === PROFILE_SCOPE ? "kilo-api" : scope === INGEST_SCOPE ? "session-ingest"
        : scope?.startsWith("cloud-agent-next:sessions.") ? "cloud-agent-next"
        : undefined
      if (!audience || !scope || !request.headers.has("dpop") || !grant) {
        return Response.json({ error: "invalid_grant" }, { status: 400 })
      }
      exchanges.push(scope)
      const claims = {
        iss: server.url.origin,
        env: "development",
        aud: audience,
        scope,
        sub: grant.sub,
        sid: grant.sid,
        client_id: "kilo-cli",
        exp: Math.floor(Date.now() / 1000) + 600,
      }
      const access_token = `eyJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture`
      if (audience === "session-ingest") ingestToken = access_token
      if (audience === "cloud-agent-next") hostedToken = access_token
      const access = { access_token, expires_in: 600, token_type: "Bearer", scope }
      return Response.json({ ...access, issued_tokens: [{ ...access, audience }] })
    }
    if (url.pathname === "/api/profile") {
      const claims = (request.headers.get("authorization") ?? "").split(".")[1] ?? ""
      const { sub } = JSON.parse(Buffer.from(claims, "base64url").toString()) as { sub: string }
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: "Continuation fixture" } })
    }
    if (url.pathname === "/api/defaults") {
      await relay.defaults?.()
      return Response.json({ defaultModel: "test/fake" })
    }
    if (url.pathname === "/kilo/session" && request.method === "GET") {
      expect(request.headers.get("authorization")).toBe(`Bearer ${hostedToken}`)
      relay.order.push("list")
      return Response.json([])
    }
    if (url.pathname === "/api/session") {
      expect(ingestToken).toBeDefined()
      expect(request.headers.get("authorization")).toBe(`Bearer ${ingestToken}`)
      if (relay.sessionStatus !== 200) return new Response(null, { status: relay.sessionStatus })
      const body = JSON.parse(text || "{}") as { sessionId?: string }
      const id = body.sessionId ?? "unknown"
      if (relay.sessionHold) {
        relay.order.push(`session:${id}`)
        await relay.sessionHold
      }
      return Response.json({ id: `share-${id}`, ingestPath: `/api/session/${id}/ingest` })
    }
    const id = /^\/api\/session\/([^/]+)\/ingest$/.exec(url.pathname)?.[1]
    if (id !== undefined) {
      expect(ingestToken).toBeDefined()
      expect(request.headers.get("authorization")).toBe(`Bearer ${ingestToken}`)
      relay.order.push(`ingest:${id}`)
      await relay.ingestHold
      if (relay.ingestStatus !== 200) return new Response(null, { status: relay.ingestStatus })
      relay.ingest.set(id, JSON.parse(text || "{}") as { data: { type: string }[] })
      return new Response("{}", { status: 200 })
    }
    if (url.pathname === "/trpc/continueHostedWorkspace") {
      expect(hostedToken).toBeDefined()
      expect(request.headers.get("authorization")).toBe(`Bearer ${hostedToken}`)
      const body = JSON.parse(text || "{}") as {
        sessions: { sourceKiloSessionId: string }[]
        activeSourceKiloSessionId: string
      }
      relay.order.push("continue")
      relay.body = body
      const sessions = body.sessions.map((session, index) => ({
        sourceKiloSessionId: session.sourceKiloSessionId,
        kiloSessionId: `ses_destination_${index}`,
        cloudAgentSessionId: `cloud_${index}`,
        agent: { mode: "code", model: "test/fake" },
        modeFallback: false,
      }))
      const active = sessions.find((session) => session.sourceKiloSessionId === body.activeSourceKiloSessionId)
      return Response.json({
        result: { data: { workspaceId: "ws_route", sessions, activeKiloSessionId: active?.kiloSessionId } },
      })
    }
    return new Response(null, { status: 404 })
  },
})

const accountRoot = await fs.mkdtemp(path.join(systemTmpdir(), "kilo-continuation-account-"))
const ingestOrigin = "http://localhost:8821"
const inputs = {
  KILO_CLI_UTS_ENVIRONMENT: "development",
  KILO_CLI_UTS_DEV_ISSUER: server.url.origin,
  KILO_CLI_UTS_DEV_PROFILE: `${server.url.origin}/api/profile`,
  KILO_SESSION_INGEST_URL: ingestOrigin,
  KILO_DISABLE_SESSION_INGEST: "0",
  KILO_DISABLE_SHARE: undefined,
  KILO_ORG_ID: undefined,
}
const saved = new Map(Object.keys(inputs).map((name) => [name, process.env[name]]))
for (const [name, value] of Object.entries(inputs)) {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}
const dir = path.join(accountRoot, "account")
const oauth = client("development")
const file = fileCredentials(dir)
const local: LocalAccount = (fn) =>
  withAccountStore(dir, "development", (store) => fn(store, oauth), undefined, async () => ({
    name: "file",
    factory: file,
  }))
const account = managedAccount(local, () => accountStoreVersion(dir, "development"))
/** Publishes `grant` as the active account, as a sign-in in another process would. */
function activate(grant: typeof primary) {
  return local(async (store) => {
    store.verify(grant.sub)
    await store.write({ phase: "active", grant })
  })
}
await activate(primary)
const owner = spyOn(serveAccount, "captureSessionIngestOwner").mockImplementation(account.captureSessionIngestOwner)
const credential = spyOn(serveAccount, "sessionIngestCredential").mockImplementation(account.sessionIngestCredential)

const realFetch = globalThis.fetch
globalThis.fetch = Object.assign(
  (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const url = new URL(raw)
    if (url.origin === ingestOrigin) return realFetch(new URL(url.pathname + url.search, server.url), init)
    return realFetch(input, init)
  },
  { preconnect: realFetch.preconnect },
)

const TestHttpApi = HttpApi.make("opencode-instance").addHttpApi(SessionHostApi)

function layer(url: string) {
  const host = SessionHost.layer({
    env: testHostedEnv(url),
    account: account.hostedAccount,
  })
  return HttpRouter.serve(
    HttpApiBuilder.layer(TestHttpApi).pipe(
      Layer.provide(sessionHostHandlers),
      Layer.provide(schemaErrorLayer),
      Layer.provide([
        Layer.succeed(
          Authorization,
          Authorization.of((effect) => effect),
        ),
        host,
        AppNodeBuilder.build(EventV2Bridge.node),
      ]),
      Layer.provide(AppNodeBuilder.build(Database.node)),
    ),
    { disableListenLog: true, disableLogger: true },
  ).pipe(Layer.provideMerge(NodeHttpServer.layerTest))
}

// Effect memoizes its default fetch, which can retain a restored spy from another suite.
const it = testEffect(Layer.merge(layer(server.url.origin), Layer.succeed(FetchHttpClient.Fetch, realFetch)))

// Substitute only the fixture's repository identity. Git checks, the route,
// and ingest remain real; remote URL validation has separate Git tests.
const remote = CloudRepository.remote
const parser = spyOn(CloudRepository, "remote").mockImplementation((input) =>
  remote({ ...input, repo: input.repo === "acme/widget" ? "https://github.com/acme/widget.git" : input.repo }),
)

// Holds the next initial-transcript preparation (its message read) until the returned promise resolves.
let preparation: (() => Promise<void>) | undefined
const messages = MessageV2.stream
const prepared = spyOn(MessageV2, "stream").mockImplementation((id) => {
  const wait = preparation
  preparation = undefined
  return Effect.promise(() => wait?.() ?? Promise.resolve()).pipe(Effect.andThen(messages(id)))
})

/** Whether the session has a recorded share. */
function shared(session: string) {
  return services.runPromise(Storage.Service.use((storage) => storage.read(["session_share", session]))).then(
    () => true,
    () => false,
  )
}

/** A clean pushed worktree backed by a local bare repository. */
async function worktree() {
  const work = await tmpdir({ git: true })
  const branch = (await $`git rev-parse --abbrev-ref HEAD`.cwd(work.path).text()).trim()
  const bare = path.join(work.path, "acme", "widget")
  await fs.mkdir(path.dirname(bare), { recursive: true })
  await $`git init --bare ${bare}`.quiet()
  await Bun.write(path.join(work.path, ".git", "info", "exclude"), "acme/\n")
  await $`git remote add origin acme/widget`.cwd(work.path).quiet()
  await $`git push -u origin ${branch}`.cwd(work.path).quiet()
  return work
}

function onInstance<T, E, R>(ctx: InstanceContext, effect: Effect.Effect<T, E, R>) {
  return effect.pipe(Effect.provideService(InstanceRef, ctx))
}

/** Resolve the request instance exactly as the route does: from the directory. */
async function context(directory: string) {
  return services.runPromise(InstanceStore.Service.use((store) => store.load({ directory })))
}

async function seed(ctx: InstanceContext) {
  const directory = ctx.directory
  const session = await services.runPromise(
    onInstance(
      ctx,
      Session.Service.use((svc) => svc.create({ agent: "code" })),
    ),
  )
  const messages: string[] = []
  for (let index = 0; index < 2; index++) {
    const id = MessageID.ascending()
    messages.push(id)
    await services.runPromise(
      onInstance(
        ctx,
        Session.Service.use((svc) =>
          svc.updateMessage({
            id,
            sessionID: session.id,
            parentID: MessageID.ascending(),
            role: "assistant",
            agent: "code",
            mode: "code",
            modelID: "fake",
            providerID: "test",
            path: { cwd: directory, root: directory },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.now() + index },
          } as never),
        ),
      ),
    )
    await services.runPromise(
      onInstance(
        ctx,
        Session.Service.use((svc) =>
          svc.updatePart({
            id: PartID.ascending(),
            sessionID: session.id,
            messageID: id,
            type: "text",
            text: `message ${index}`,
            time: { start: Date.now(), end: Date.now() },
          } as never),
        ),
      ),
    )
  }
  // A real stored diff row, read by fullSync through Storage.
  await services.runPromise(
    onInstance(
      ctx,
      Storage.Service.use((storage) =>
        storage.write(
          ["session_diff", String(session.id)],
          [
            {
              file: "historical.txt",
              patch: "--- /dev/null\n+++ b/historical.txt\n@@ -0,0 +1 @@\n+HISTORICAL\n",
              additions: 1,
              deletions: 0,
              status: "added",
            },
          ],
        ),
      ),
    ),
  )
  return { session: String(session.id), messages }
}

/** Wait for the session-creation watcher's own sync so it cannot pollute the route's events. */
async function settleWatchers(sessions: string[]) {
  const deadline = Date.now() + 5000
  while (!sessions.every((id) => relay.ingest.has(id))) {
    if (Date.now() > deadline) throw new Error("watcher sync did not settle")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  relay.order.length = 0
  relay.ingest.clear()
  relay.body = undefined
}

function continueRoute(directory: string, sessionIDs: string[], activeSessionID: string) {
  return HttpClientRequest.post(SessionHostPaths.workspaceContinue).pipe(
    HttpClientRequest.bodyJson({
      operationKey: crypto.randomUUID(),
      directory,
      sessionIDs,
      activeSessionID,
    }),
    Effect.flatMap(HttpClient.execute),
  )
}

it.live(
  "acknowledges the full transcript with an Effect-only request instance before dispatch",
  () =>
    Effect.gen(function* () {
      // The fixture has no ambient AsyncLocalStorage instance.
      expect(() => instanceContext.use()).toThrow()

      const repo = yield* Effect.promise(() => worktree())
      try {
        const ctx = yield* Effect.promise(() => context(repo.path))
        const seeded = yield* Effect.promise(() => seed(ctx))
        yield* Effect.promise(() => settleWatchers([seeded.session]))

        const response = yield* continueRoute(repo.path, [seeded.session], seeded.session)
        expect(response.status).toBe(200)

        // The whole transcript was acknowledged before the provider dispatch.
        const ingest = relay.ingest.get(seeded.session)
        expect(ingest).toBeDefined()
        expect(ingest!.data.filter((item) => item.type === "message")).toHaveLength(2)
        expect(ingest!.data.filter((item) => item.type === "part").length).toBeGreaterThanOrEqual(2)
        expect(
          (ingest!.data.find((item) => item.type === "session_diff") as unknown as { data: unknown[] }).data.length,
        ).toBe(1)
        expect(relay.order).toEqual([`ingest:${seeded.session}`, "continue"])
        expect(relay.body).toMatchObject({
          sessions: [{ sourceKiloSessionId: seeded.session }],
          activeSourceKiloSessionId: seeded.session,
        })
      } finally {
        yield* Effect.promise(() => repo[Symbol.asyncDispose]())
      }
    }),
  30000,
)

it.live(
  "uses the requested worktree, not the process cwd, and never dispatches on a failed sync",
  () =>
    Effect.gen(function* () {
      expect(() => instanceContext.use()).toThrow()

      const repoA = yield* Effect.promise(() => worktree())
      const repoB = yield* Effect.promise(() => worktree())
      try {
        const ctxA = yield* Effect.promise(() => context(repoA.path))
        const ctxB = yield* Effect.promise(() => context(repoB.path))
        const seededA = yield* Effect.promise(() => seed(ctxA))
        const seededB = yield* Effect.promise(() => seed(ctxB))
        yield* Effect.promise(() => settleWatchers([seededA.session, seededB.session]))

        // A failed acknowledgement for worktree B must not dispatch, and must not
        // touch worktree A's transcript.
        relay.ingestStatus = 404
        const failed = yield* continueRoute(repoB.path, [seededB.session], seededB.session)
        expect(failed.status).toBe(409)
        expect(Object(yield* failed.json)).toMatchObject({ code: "sync_failed", retryable: true })
        expect(relay.order).toEqual([`ingest:${seededB.session}`])
        expect(relay.order).not.toContain("continue")
        expect(relay.body).toBeUndefined()

        // With ingest healthy, worktree B succeeds and only B's session is synced.
        relay.order.length = 0
        relay.ingestStatus = 200
        const ok = yield* continueRoute(repoB.path, [seededB.session], seededB.session)
        expect(ok.status).toBe(200)
        expect(relay.order).toEqual([`ingest:${seededB.session}`, "continue"])
        expect(relay.ingest.has(seededA.session)).toBe(false)
        expect(relay.body).toMatchObject({ sessions: [{ sourceKiloSessionId: seededB.session }] })
      } finally {
        relay.ingestStatus = 200
        yield* Effect.promise(() => repoA[Symbol.asyncDispose]())
        yield* Effect.promise(() => repoB[Symbol.asyncDispose]())
      }
    }),
  40000,
)

it.live("lists hosted sessions with one credential exchange and one Worker request", () =>
  Effect.gen(function* () {
    exchanges.length = 0
    relay.order.length = 0
    const response = yield* HttpClient.get(SessionHostPaths.session)
    expect(response.status).toBe(200)
    expect(yield* response.json).toEqual({ items: [] })
    expect(exchanges.filter((scope) => scope.startsWith("cloud-agent-next:"))).toEqual([
      "cloud-agent-next:sessions.read",
    ])
    expect(relay.order).toEqual(["list"])
  }),
)

it.live(
  "never uploads a transcript under another account that signs in during preparation",
  () =>
    Effect.gen(function* () {
      const repo = yield* Effect.promise(() => worktree())
      try {
        const ctx = yield* Effect.promise(() => context(repo.path))
        // A personal session that the other account created and synced.
        yield* Effect.promise(() => activate(other))
        const seeded = yield* Effect.promise(() => seed(ctx))
        yield* Effect.promise(() => settleWatchers([seeded.session]))
        yield* Effect.promise(() => activate(primary))

        // Hold preparation before the sync while the session's owner signs in.
        relay.defaults = () => activate(other)
        const response = yield* continueRoute(repo.path, [seeded.session], seeded.session)
        expect(response.status).toBe(401)
        expect(relay.order).toEqual([])
        expect(relay.ingest.has(seeded.session)).toBe(false)
        expect(relay.body).toBeUndefined()
      } finally {
        relay.defaults = undefined
        yield* Effect.promise(() => activate(primary))
        yield* Effect.promise(() => repo[Symbol.asyncDispose]())
      }
    }),
  30000,
)

it.live(
  "stops a held acknowledged upload when the account is replaced, without retry or dispatch",
  () =>
    Effect.gen(function* () {
      const repo = yield* Effect.promise(() => worktree())
      const hold = Promise.withResolvers<void>()
      try {
        const ctx = yield* Effect.promise(() => context(repo.path))
        const seeded = yield* Effect.promise(() => seed(ctx))
        yield* Effect.promise(() => settleWatchers([seeded.session]))

        relay.ingestHold = hold.promise
        const pending = yield* continueRoute(repo.path, [seeded.session], seeded.session).pipe(
          Effect.forkChild({ startImmediately: true }),
        )
        yield* Effect.promise(async () => {
          while (!relay.order.includes(`ingest:${seeded.session}`)) await Bun.sleep(10)
        })
        const replaced = Date.now()
        yield* Effect.promise(() => activate(other))
        const response = yield* Fiber.join(pending)
        expect(response.status).toBe(401)
        // The lease is polled twice a second, so the 15 s sync deadline is never reached.
        expect(Date.now() - replaced).toBeLessThan(5_000)
        hold.resolve()
        // A retry of the stopped upload would follow its 1 s backoff; give it the time to show.
        yield* Effect.promise(() => Bun.sleep(1_500))
        expect(relay.order).toEqual([`ingest:${seeded.session}`])
        expect(relay.body).toBeUndefined()
      } finally {
        hold.resolve()
        relay.ingestHold = undefined
        yield* Effect.promise(() => activate(primary))
        yield* Effect.promise(() => repo[Symbol.asyncDispose]())
      }
    }),
  30000,
)

it.live(
  "records no share for a continuation bootstrap the relay answers after the account is replaced",
  () =>
    Effect.gen(function* () {
      const repo = yield* Effect.promise(() => worktree())
      const hold = Promise.withResolvers<void>()
      try {
        const ctx = yield* Effect.promise(() => context(repo.path))
        const seeded = yield* Effect.promise(() => seed(ctx))
        yield* Effect.promise(() => settleWatchers([seeded.session]))
        // The continuation creates this session's share itself.
        yield* Effect.promise(() =>
          services.runPromise(Storage.Service.use((storage) => storage.remove(["session_share", seeded.session]))),
        )

        relay.sessionHold = hold.promise
        const pending = yield* continueRoute(repo.path, [seeded.session], seeded.session).pipe(
          Effect.forkChild({ startImmediately: true }),
        )
        yield* Effect.promise(async () => {
          while (!relay.order.includes(`session:${seeded.session}`)) await Bun.sleep(10)
        })
        yield* Effect.promise(() => activate(other))
        const response = yield* Fiber.join(pending)
        expect(response.status).toBe(401)
        // The relay answers only after the continuation failed.
        hold.resolve()
        yield* Effect.promise(async () => {
          while (KiloSessions._getBootstrapInflight(seeded.session)) await Bun.sleep(10)
        })
        expect(yield* Effect.promise(() => shared(seeded.session))).toBe(false)
        expect(relay.order).toEqual([`session:${seeded.session}`])
        expect(relay.body).toBeUndefined()
      } finally {
        hold.resolve()
        relay.sessionHold = undefined
        yield* Effect.promise(() => activate(primary))
        yield* Effect.promise(() => repo[Symbol.asyncDispose]())
      }
    }),
  30000,
)

it.live(
  "never enqueues a transcript prepared for a continuation whose account is replaced",
  () =>
    Effect.gen(function* () {
      const repo = yield* Effect.promise(() => worktree())
      const hold = Promise.withResolvers<void>()
      const entered = Promise.withResolvers<void>()
      try {
        const ctx = yield* Effect.promise(() => context(repo.path))
        const seeded = yield* Effect.promise(() => seed(ctx))
        yield* Effect.promise(() => settleWatchers([seeded.session]))

        preparation = () => {
          entered.resolve()
          return hold.promise
        }
        const pending = yield* continueRoute(repo.path, [seeded.session], seeded.session).pipe(
          Effect.forkChild({ startImmediately: true }),
        )
        yield* Effect.promise(() => entered.promise)
        yield* Effect.promise(() => activate(other))
        const response = yield* Fiber.join(pending)
        expect(response.status).toBe(401)
        // With the session's owner signed in again, a queued stale transcript could still upload.
        yield* Effect.promise(() => activate(primary))
        hold.resolve()
        // The queue exposes no enqueue signal: a stale transcript would finish its preparation (Git metadata,
        // status) and then flush after its real 1 s debounce, about 2 s after release here.
        yield* Effect.promise(() => Bun.sleep(4_000))
        expect(relay.order).toEqual([])
        expect(relay.ingest.has(seeded.session)).toBe(false)
        expect(relay.body).toBeUndefined()
      } finally {
        preparation = undefined
        hold.resolve()
        yield* Effect.promise(() => activate(primary))
        yield* Effect.promise(() => repo[Symbol.asyncDispose]())
      }
    }),
  30000,
)

afterAll(async () => {
  parser.mockRestore()
  prepared.mockRestore()
  owner.mockRestore()
  credential.mockRestore()
  globalThis.fetch = realFetch
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await fs.rm(accountRoot, { recursive: true, force: true })
  void server.stop(true)
})
