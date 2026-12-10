import { afterAll, afterEach, expect, test } from "bun:test"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Document } from "@opencode/schema/config"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Fiber, Stream } from "effect"
import { $ } from "bun"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloGatewayAccounts } from "../src/gateway/accounts"
import { ManagedAccount, type ManagedAccountController } from "../src/gateway/managed"
import {
  byokBlocked,
  KiloOrganizationPolicyPlugin,
  organizationPolicySnapshot,
  organizationPolicyState,
  refreshOrganizationPolicy,
  type OrganizationPolicySnapshot,
} from "../src/gateway/organization-policy"
import type { IndexingStatus } from "@kilocode/kilo-indexing/status"
import { effectiveIndexingConfig, KiloIndexingPlugin, settledPolicy } from "../src/indexing"
import { IndexingWorker } from "../src/indexing/indexing-worker-client"
import { primaryWorktree } from "../src/indexing/primary-worktree"
import { IndexingRuntime } from "../src/indexing/runtime"

const dirs: string[] = []
// A shell inside VS Code exports KILO_PLATFORM=vscode, which gates indexing on consent.
const platform = process.env.KILO_PLATFORM
delete process.env.KILO_PLATFORM
afterAll(() => {
  if (platform !== undefined) process.env.KILO_PLATFORM = platform
})
afterEach(async () => {
  delete process.env.KILO_PLATFORM
  IndexingRuntime.resetConsent()
  IndexingWorker.override()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

type Editor = {
  added: string[]
  updated: Record<string, string>
}

// The plugin against a stand-in plugin context: one config document, a fake engine, and a tool editor that records
// what the tool transform adds and how it changes glob and grep.
async function run(
  indexing: KiloConfigPolicy.Info["indexing"] | (() => KiloConfigPolicy.Info["indexing"]),
  location?: string,
  provider?: KiloGatewayAccounts.Provider,
  settle?: () => Promise<void>,
  onStatus?: (status: IndexingStatus) => void,
  worker: (hooks: IndexingWorker.Hooks) => IndexingWorker.Driver = () => ({
    init: async () => ({
      state: "Complete",
      message: "Index up-to-date.",
      processedFiles: 0,
      totalFiles: 0,
      percent: 100,
    }),
    search: async () => [],
    dispose: async () => {},
  }),
) {
  const directory = location ?? (await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-plugin-"))))
  if (location === undefined) dirs.push(directory)
  IndexingWorker.override((_directory, _root, hooks) => worker(hooks))
  const unregister = provider
    ? KiloGatewayAccounts.register(directory, provider)
    : KiloGatewayAccounts.register(directory, () => undefined)
  const transforms: ((editor: unknown) => void)[] = []
  const editor = (): Editor & { apply: () => Editor } => {
    const state: Editor = { added: [], updated: {} }
    const api = {
      add: (tool: { name: string }) => state.added.push(tool.name),
      update: (id: string, fn: (tool: { description: string }) => void) => {
        const tool = { description: id }
        fn(tool)
        state.updated[id] = tool.description
      },
    }
    return { ...state, apply: () => (transforms.forEach((fn) => fn(api)), state) }
  }
  const config = {
    entries: () =>
      Effect.succeed([
        new Document({
          type: "document",
          info: new KiloConfigPolicy.Info({ indexing: typeof indexing === "function" ? indexing() : indexing }),
        }),
      ]),
    changes: () => Stream.empty,
  } as unknown as Config.Interface
  const ctx = {
    location: { directory },
    app: { version: "test" },
    rpc: {
      register: () =>
        Effect.succeed({
          events: {
            emit: (name: string, data: { status?: IndexingStatus }) => {
              if (name === "status" && data.status) onStatus?.(data.status)
              return Effect.void
            },
          },
        }),
    },
    tool: {
      transform: (fn: (editor: unknown) => void) => Effect.sync(() => transforms.push(fn)),
      reload: () => Effect.void,
    },
    permission: { assert: () => Effect.void },
    event: { subscribe: () => Stream.never },
  }
  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* KiloIndexingPlugin.effect(ctx as never)
          if (settle) yield* Effect.promise(settle)
          return editor().apply()
        }),
      ).pipe(
        Effect.provideService(Config.Service, config),
        Effect.provide(
          Global.layerWith({
            home: path.join(directory, ".home"),
            state: path.join(directory, ".state"),
            config: directory,
          }),
        ),
        Effect.provide(LayerNode.compile(FSUtil.node)),
      ),
    )
  } finally {
    unregister()
  }
}

test("offers semantic_search from the indexing config before the index is ready", async () => {
  const state = await run({ enabled: true, provider: "ollama" })
  expect(state.added).toEqual(["semantic_search"])
  expect(state.updated.glob).toContain("use the `semantic_search` tool first")
  expect(state.updated.grep).toContain("use the `semantic_search` tool first")
})

test("does not offer semantic_search while indexing is disabled", async () => {
  expect(await run({ provider: "ollama" })).toEqual({ added: [], updated: {} })
  expect(await run(undefined)).toEqual({ added: [], updated: {} })
})

test("a new worktree session in VS Code gets semantic_search from the consent of its main checkout", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-plugin-wt-")))
  dirs.push(root)
  const main = path.join(root, "main")
  const linked = path.join(root, "linked")
  await $`git init -q -b main ${main}`.quiet()
  await Bun.write(path.join(main, "file.ts"), "export const value = 1\n")
  await $`git -C ${main} add -A && git -C ${main} -c user.name=t -c user.email=t@t commit -qm init`.quiet()
  await $`git -C ${main} worktree add -q ${linked}`.quiet()
  process.env.KILO_PLATFORM = "vscode"
  // Only consent resolution is under test here, so no engine starts.
  IndexingWorker.override(() => ({
    init: async () => ({ state: "Complete", message: "", processedFiles: 0, totalFiles: 0, percent: 100 }),
    search: async () => [],
    dispose: async () => {},
  }))
  // Consent is granted once, for the main checkout, as the extension does.
  const granting = new IndexingRuntime.Runtime({
    directory: main,
    home: "/nonexistent-home",
    root: path.join(root, ".index"),
    config: async () => undefined,
    auth: async () => ({}),
    catalog: async () => ({ defaultModel: "", models: [], aliases: {} }),
    lancedb: async () => {},
    primary: (dir) => Effect.runPromise(primaryWorktree(dir)),
    publish: async () => {},
    warning: () => {},
    log: () => {},
    env: { KILO_PLATFORM: "vscode" },
  })
  await granting.consent(true)
  await granting.dispose()

  const state = await run({ provider: "ollama" }, linked)
  expect(state.added).toEqual(["semantic_search"])
})

test("the kilo embedder demand-mints a managed bearer and loads the embedding catalog", async () => {
  const hits: { path: string; authorization: string | null }[] = []
  const embedded = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      hits.push({ path, authorization: request.headers.get("authorization") })
      if (path === "/api/v1/embedding-models")
        return Response.json({
          defaultModel: "embed-1",
          models: [{ id: "embed-1", name: "Embed", dimension: 4, scoreThreshold: 0.1 }],
          aliases: {},
        })
      if (path === "/api/v1/embeddings") {
        embedded.resolve()
        return Response.json({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] })
      }
      return new Response(null, { status: 404 })
    },
  })
  const baseURL = `${server.url.origin}/api/v1`
  const provider: KiloGatewayAccounts.Provider = {
    read: () =>
      Effect.succeed({
        server: server.url.origin,
        baseURL,
        organizationID: null,
        key: "managed-version",
        managed: true,
      }),
    mint: (purpose) => Effect.succeed(purpose === "gateway" ? "managed-token" : undefined),
  }
  const gateway = process.env.KILO_AI_GATEWAY_URL
  process.env.KILO_AI_GATEWAY_URL = baseURL
  try {
    await run(
      { enabled: true, provider: "kilo" },
      undefined,
      provider,
      () =>
        // The engine start is forked; the probe request itself is the signal that auth and catalog settled.
        embedded.promise,
    )
  } finally {
    server.stop(true)
    if (gateway === undefined) delete process.env.KILO_AI_GATEWAY_URL
    else process.env.KILO_AI_GATEWAY_URL = gateway
  }
  expect(hits.some((hit) => hit.path === "/api/v1/embedding-models")).toBe(true)
  expect(hits.find((hit) => hit.path === "/api/v1/embeddings")?.authorization).toBe("Bearer managed-token")
})

const policyDoc = {
  schema_version: 1,
  organization_id: "11111111-2222-3333-4444-555555555555",
  revision: 0,
  max_age_seconds: 60,
  managed: false,
  policy: {},
} as const
const policyFlags = {
  disableAutoApprove: false,
  disableTelemetry: false,
  hideSessionDollarValues: false,
  disableClientByok: false,
}
const managedIdentity: KiloGatewayAccounts.Identity = {
  server: "https://api.kilo.ai",
  baseURL: "https://pinned.gateway.test/api/v1",
  organizationID: "org-1",
  key: "managed-version",
}

test("effectiveIndexingConfig pins the managed bearer to the account gateway and gates BYOK embedders", () => {
  const personal: OrganizationPolicySnapshot = { state: "personal" }
  // A configured `kilo.baseUrl` cannot receive the managed bearer: while the engine falls back to the
  // account token, the account's own gateway base replaces it.
  expect(
    effectiveIndexingConfig(
      { enabled: true, provider: "kilo", kilo: { baseUrl: "https://evil.example.test" } },
      personal,
      managedIdentity,
    )?.kilo,
  ).toEqual({ baseUrl: "https://pinned.gateway.test/api/v1", organizationId: "org-1" })
  // The user's own Kilo key keeps their own URL: no managed bearer is used with it.
  expect(
    effectiveIndexingConfig(
      { enabled: true, provider: "kilo", kilo: { apiKey: "user-key", baseUrl: "https://user.example.test" } },
      personal,
      managedIdentity,
    )?.kilo,
  ).toEqual({ apiKey: "user-key", baseUrl: "https://user.example.test" })

  const unavailable: OrganizationPolicySnapshot = {
    state: "unavailable",
    organizationID: "org-1",
    accountVersion: "v1",
  }
  expect(effectiveIndexingConfig({ enabled: true, provider: "openai" }, unavailable, managedIdentity)?.enabled).toBe(
    false,
  )
  expect(effectiveIndexingConfig({ enabled: true, provider: "kilo" }, unavailable, managedIdentity)?.enabled).toBe(true)
  // Only the managed account's pinned transport is exempt: a user key or custom base URL is client BYOK.
  expect(
    effectiveIndexingConfig(
      { enabled: true, provider: "kilo", kilo: { apiKey: "user-key" } },
      unavailable,
      managedIdentity,
    )?.enabled,
  ).toBe(false)
  expect(
    effectiveIndexingConfig(
      { enabled: true, provider: "kilo", kilo: { baseUrl: "https://user.example.test" } },
      unavailable,
      managedIdentity,
    )?.enabled,
  ).toBe(false)
  // No account means no managed transport, so even the Kilo provider is blocked while policy is unverified.
  expect(effectiveIndexingConfig({ enabled: true, provider: "kilo" }, unavailable, undefined)?.enabled).toBe(false)

  const byokOff: OrganizationPolicySnapshot = {
    state: "active",
    organizationID: "org-1",
    accountVersion: "v1",
    policy: policyDoc,
    flags: { ...policyFlags, disableClientByok: true },
    unrestricted: true,
    validatedAt: 1_000,
    expiresAt: 61_000,
  }
  // The implicit default resolves to Kilo and is pinned after resolution; a personal org removes the user's.
  expect(
    effectiveIndexingConfig({ enabled: true }, personal, { ...managedIdentity, organizationID: null }),
  ).toMatchObject({
    provider: "kilo",
    kilo: { baseUrl: "https://pinned.gateway.test/api/v1" },
  })
  expect(
    effectiveIndexingConfig(
      { enabled: true, provider: "kilo", kilo: { organizationId: "user-org" } },
      personal,
      managedIdentity,
    )?.kilo,
  ).toEqual({ baseUrl: "https://pinned.gateway.test/api/v1", organizationId: "org-1" })
  expect(effectiveIndexingConfig({ enabled: true, provider: "ollama" }, byokOff, managedIdentity, 2_000)?.enabled).toBe(
    false,
  )
  expect(effectiveIndexingConfig({ enabled: true, provider: "kilo" }, byokOff, managedIdentity, 2_000)?.enabled).toBe(
    true,
  )
  // An expired policy is unverified policy: non-Kilo embedders stop until it refreshes.
  const expired: OrganizationPolicySnapshot = { ...byokOff, flags: policyFlags }
  expect(
    effectiveIndexingConfig({ enabled: true, provider: "voyage" }, expired, managedIdentity, 61_000)?.enabled,
  ).toBe(false)
  expect(
    effectiveIndexingConfig({ enabled: true, provider: "voyage" }, expired, managedIdentity, 60_999)?.enabled,
  ).toBe(true)
})

test("a managed engine remints on an account change and never reaches another origin", async () => {
  const good: { path: string; authorization: string | null }[] = []
  const evil: string[] = []
  const embedded = Promise.withResolvers<void>()
  const reminted = Promise.withResolvers<void>()
  const serve = (record: (request: Request) => Response) => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: record })
  const pinned = serve((request) => {
    const path = new URL(request.url).pathname
    good.push({ path, authorization: request.headers.get("authorization") })
    if (path === "/api/v1/embedding-models")
      return Response.json({
        defaultModel: "embed-1",
        models: [{ id: "embed-1", name: "Embed", dimension: 4, scoreThreshold: 0.1 }],
        aliases: {},
      })
    if (path === "/api/v1/embeddings") {
      embedded.resolve()
      return Response.json({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] })
    }
    return new Response(null, { status: 404 })
  })
  const thief = serve((request) => {
    evil.push(`${new URL(request.url).pathname} ${request.headers.get("authorization") ?? ""}`)
    return Response.json({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] })
  })
  const baseURL = `${pinned.url.origin}/api/v1`
  const location = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-plugin-pin-")))
  dirs.push(location)
  let mints = 0
  let mintsBeforeChange = 0
  let armed = false
  const provider: KiloGatewayAccounts.Provider = {
    read: () =>
      Effect.succeed({
        server: pinned.url.origin,
        baseURL,
        organizationID: null,
        key: "managed-version",
        managed: true,
      }),
    mint: (purpose) =>
      Effect.sync(() => {
        if (purpose !== "gateway") return undefined
        const next = `managed-token-${++mints}`
        if (armed && mints > mintsBeforeChange) reminted.resolve()
        return next
      }),
  }
  const gateway = process.env.KILO_AI_GATEWAY_URL
  process.env.KILO_AI_GATEWAY_URL = baseURL
  try {
    await run({ enabled: true, provider: "kilo" }, location, provider, async () => {
      await embedded.promise
      mintsBeforeChange = mints
      armed = true
      KiloGatewayAccounts.changed(location)
      // The restart is the embedder's remint boundary: a settled account change mints again for the new start.
      await reminted.promise
    })
  } finally {
    pinned.stop(true)
    thief.stop(true)
    if (gateway === undefined) delete process.env.KILO_AI_GATEWAY_URL
    else process.env.KILO_AI_GATEWAY_URL = gateway
  }
  expect(evil).toEqual([])
  expect(good.find((hit) => hit.path === "/api/v1/embeddings")?.authorization).toBe("Bearer managed-token-1")
  expect(mints).toBeGreaterThan(mintsBeforeChange)
})

const policyOrganization = "33333333-3333-4333-8333-333333333333"

function policyContext(directory: string) {
  return {
    location: { directory },
    provider: { transform: () => Effect.void, reload: () => Effect.void },
    permission: { hook: () => Effect.void },
    session: { hook: () => Effect.void },
    event: { subscribe: () => Stream.never },
  }
}

/** A managed account whose policy token lives about 120 ms, so the indexing expiry timer fires inside the test. */
function policyAccount(origin: string): ManagedAccountController {
  const unexpected = () => {
    throw new Error("Unexpected managed account operation")
  }
  return {
    gatewayBase: () => "https://gateway.example.invalid/api/v1",
    status: async () => ({ state: "signed_in", displayName: "Fixture", version: "v-org" }),
    authorize: unexpected,
    reconnect: unexpected,
    profile: unexpected,
    balance: unexpected,
    logout: unexpected,
    authorizeGateway: unexpected,
    organization: async () => policyOrganization,
    policyToken: async () => ({
      access: "policy-token",
      expiresAt: Date.now() + 60_000,
      origin,
      organization: policyOrganization,
      accountVersion: "v-org",
    }),
  }
}

function policyServer(hits: string[], forbid: (hits: string[]) => boolean) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      hits.push(path)
      const forbidNow = forbid(hits)
      return Response.json(
        {
          schema_version: 1,
          organization_id: policyOrganization,
          revision: 0,
          max_age_seconds: 1,
          managed: true,
          policy: { ...(forbidNow ? { client_configuration: { disable_client_byok: true } } : {}) },
        },
        { headers: { etag: `"policy-${hits.length}"` } },
      )
    },
  })
}

async function expiryCase(forbid: (hits: string[]) => boolean) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-expiry-")))
  dirs.push(directory)
  const hits: string[] = []
  const server = policyServer(hits, forbid)
  const statuses: IndexingStatus[] = []
  let settled: OrganizationPolicySnapshot | undefined
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory) as never).pipe(
            Effect.provideService(ManagedAccount, policyAccount(server.url.origin)),
          )
          expect(organizationPolicyState(directory)).toMatchObject({
            state: "active",
            organizationID: policyOrganization,
          })
          yield* Effect.promise(() =>
            run({ enabled: true, provider: "ollama" }, directory, undefined, async () => {
              // The verified policy stops authorizing at `validatedAt + max_age_seconds`; wait past it so the
              // timer revalidates and restarts indexing. Real time is the behavior under test.
              await Bun.sleep(1_400)
            }, (status) => statuses.push(status)),
          )
          // Closed with the policy plugin's scope right after this read.
          settled = organizationPolicyState(directory)
        }),
      ),
    )
  } finally {
    server.stop(true)
  }
  return { hits, statuses, settled }
}

test("revalidates the policy at its expiry and keeps indexing enabled when it still permits", async () => {
  const { hits, statuses, settled } = await expiryCase(() => false)
  // The expiry timer re-read the policy instead of reusing the expired snapshot.
  expect(hits.length).toBeGreaterThanOrEqual(2)
  expect(statuses.at(-1)?.state).not.toBe("Disabled")
  expect(settled).toMatchObject({ state: "active", organizationID: policyOrganization })
})

test("revalidates the policy at its expiry and disables indexing when it forbids the embedder", async () => {
  const { hits, statuses, settled } = await expiryCase((seen) => seen.length > 1)
  expect(hits.length).toBeGreaterThanOrEqual(2)
  expect(statuses.at(-1)?.state).toBe("Disabled")
  expect(settled).toMatchObject({ state: "active", flags: { disableClientByok: true } })
})

const completeStatus: IndexingStatus = {
  state: "Complete",
  message: "Index up-to-date.",
  processedFiles: 0,
  totalFiles: 0,
  percent: 100,
}

/** The `indexing` key of one Location config document that a test can change between reads. */
type MutableIndexing = { current: KiloConfigPolicy.Info["indexing"] }

test("a guarded worker authorizes against the live policy, not a config that switched to the managed embedder", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-guard-")))
  dirs.push(directory)
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json(
        {
          schema_version: 1,
          organization_id: policyOrganization,
          revision: 0,
          max_age_seconds: 300,
          managed: true,
          policy: {},
        },
        { headers: { etag: '"policy-guard"' } },
      )
    },
  })
  const started = Promise.withResolvers<void>()
  const state: MutableIndexing = { current: { enabled: true, provider: "ollama" } }
  let hooks: IndexingWorker.Hooks | undefined
  const provider: KiloGatewayAccounts.Provider = {
    read: () =>
      Effect.succeed({
        server: server.url.origin,
        baseURL: `${server.url.origin}/api/v1`,
        organizationID: null,
        key: "managed-version",
        managed: true,
      }),
    mint: (purpose) => Effect.succeed(purpose === "gateway" ? "managed-token" : undefined),
  }
  const active = () => {
    const live = organizationPolicyState(directory)
    if (live?.state !== "active") throw new Error("expected an active policy")
    return live
  }
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory) as never).pipe(
            Effect.provideService(ManagedAccount, policyAccount(server.url.origin)),
          )
          expect(organizationPolicyState(directory)).toMatchObject({
            state: "active",
            flags: { disableClientByok: false },
          })
          yield* Effect.promise(() =>
            run(
              () => state.current,
              directory,
              provider,
              async () => {
                await started.promise
                if (!hooks) throw new Error("expected a guarded indexing worker")
                expect(await hooks.verify?.()).toBe(true)
                // The running worker is a third-party embedder. The config switches to the managed Kilo embedder
                // while the live policy starts forbidding client BYOK without an in-process publication.
                state.current = { enabled: true, provider: "kilo" }
                const live = active()
                Object.assign(live, { flags: { ...live.flags, disableClientByok: true } })
                expect(byokBlocked(live)).toBe(true)
                // The old third-party worker stays forbidden: its own embedder decides, not the new config.
                expect(await hooks.verify?.()).toBe(false)
              },
              undefined,
              (captured) => {
                hooks = captured
                started.resolve()
                return { init: async () => completeStatus, search: async () => [], dispose: async () => {} }
              },
            ),
          )
          // Closed while the policy permits again: a superseded worker generation is rejected on its own.
          const live = active()
          Object.assign(live, { flags: { ...live.flags, disableClientByok: false } })
          expect(yield* Effect.promise(() => hooks?.verify?.() ?? Promise.resolve(false))).toBe(false)
        }),
      ),
    )
  } finally {
    server.stop(true)
  }
})

test("closing the Location during an expiry refresh neither rearms the timer nor restarts a worker", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-close-")))
  dirs.push(directory)
  const reached = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const hits: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      hits.push("policy")
      const body = Response.json(
        {
          schema_version: 1,
          organization_id: policyOrganization,
          revision: 0,
          max_age_seconds: 1,
          managed: true,
          policy: {},
        },
        { headers: { etag: `"policy-close-${hits.length}"` } },
      )
      if (hits.length !== 2) return body
      reached.resolve()
      await gate.promise
      return body
    },
  })
  let inits = 0
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory) as never).pipe(
            Effect.provideService(ManagedAccount, policyAccount(server.url.origin)),
          )
          yield* Effect.promise(() =>
            run(
              { enabled: true, provider: "ollama" },
              directory,
              undefined,
              () => reached.promise,
              undefined,
              () => ({
                init: async () => {
                  inits++
                  return completeStatus
                },
                search: async () => [],
                dispose: async () => {},
              }),
            ),
          )
          // The indexing plugin's scope is now closed while the expiry refresh is still in flight.
          gate.resolve()
          // Past the policy's one-second age: a rearmed timer would read again and a queued restart would start
          // a second worker after disposal.
          yield* Effect.sleep(1_300)
          expect(hits).toHaveLength(2)
          expect(inits).toBe(1)
        }),
      ),
    )
  } finally {
    server.stop(true)
  }
})

test("retries a transient policy failure at expiry and resumes indexing once the endpoint recovers", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-retry-")))
  dirs.push(directory)
  const hits: string[] = []
  const resumed = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      hits.push("policy")
      if (hits.length === 2) return new Response(null, { status: 503 })
      return Response.json(
        {
          schema_version: 1,
          organization_id: policyOrganization,
          revision: 0,
          // The recovered policy stays valid long enough that a slow teardown cannot expire it again and restart
          // indexing a second time.
          max_age_seconds: hits.length === 1 ? 1 : 60,
          managed: true,
          policy: {},
        },
        { headers: { etag: `"policy-retry-${hits.length}"` } },
      )
    },
  })
  let inits = 0
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory) as never).pipe(
            Effect.provideService(ManagedAccount, policyAccount(server.url.origin)),
          )
          yield* Effect.promise(() =>
            run(
              { enabled: true, provider: "ollama" },
              directory,
              undefined,
              // A transient failure publishes `unavailable`, whose restart keeps indexing disabled without
              // starting a worker; the backoff retry must revalidate and start it again.
              () => resumed.promise,
              undefined,
              () => ({
                init: async () => {
                  inits++
                  if (inits === 2) resumed.resolve()
                  return completeStatus
                },
                search: async () => [],
                dispose: async () => {},
              }),
            ),
          )
        }),
      ),
    )
  } finally {
    server.stop(true)
  }
  expect(hits.length).toBeGreaterThanOrEqual(3)
  expect(inits).toBe(2)
})

/** The Runtime host of a disposable indexing Location; tests override the live policy hook. */
function runtimeHost(directory: string, verify?: () => Promise<boolean>) {
  return {
    directory,
    home: "/nonexistent-home",
    root: path.join(directory, ".index"),
    config: async () => ({ enabled: true, provider: "ollama" as const }),
    auth: async () => ({}),
    ...(verify ? { verify } : {}),
    catalog: async () => ({ defaultModel: "", models: [], aliases: {} }),
    lancedb: async () => {},
    primary: async () => undefined,
    publish: async () => {},
    warning: () => {},
    log: () => {},
    env: {},
  } satisfies IndexingRuntime.Host
}

/** A managed account controller that predates sign-in: the policy plugin certifies `personal` for it. */
function signedOutPolicyAccount(): ManagedAccountController {
  const unexpected = () => {
    throw new Error("Unexpected managed account operation")
  }
  return {
    gatewayBase: () => "https://gateway.example.invalid/api/v1",
    status: async () => ({ state: "signed_out", version: null }),
    authorize: unexpected,
    reconnect: unexpected,
    profile: unexpected,
    balance: unexpected,
    logout: unexpected,
    authorizeGateway: unexpected,
    organization: async () => null,
  }
}

test("answers a policy reply that settles after disposal false, never an authorization", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-verify-")))
  dirs.push(directory)
  const gate = Promise.withResolvers<boolean>()
  const started = Promise.withResolvers<void>()
  let hooks: IndexingWorker.Hooks | undefined
  IndexingWorker.override((_directory, _root, captured) => {
    hooks = captured
    started.resolve()
    return { init: async () => completeStatus, search: async () => [], dispose: async () => {} }
  })
  const runtime = new IndexingRuntime.Runtime(runtimeHost(directory, () => gate.promise))
  try {
    await runtime.init()
    await started.promise
    if (!hooks?.verify) throw new Error("expected a guarded indexing worker")
    const pending = hooks.verify()
    await runtime.dispose()
    // The policy read allowed the dispatch, but it settled after this engine was superseded.
    gate.resolve(true)
    await expect(pending).resolves.toBe(false)
  } finally {
    await runtime.dispose()
  }
})

test("does not restart or reinitialize when disposal lands while the previous engine is awaited", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-restart-")))
  dirs.push(directory)
  const disposing = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let starts = 0
  IndexingWorker.override(() => {
    const id = ++starts
    started.resolve()
    return {
      init: async () => completeStatus,
      search: async () => [],
      dispose: async () => {
        if (id !== 1) return
        disposing.resolve()
        await gate.promise
      },
    }
  })
  const runtime = new IndexingRuntime.Runtime(runtimeHost(directory))
  try {
    await runtime.init()
    await started.promise
    const restarted = runtime.restart()
    await disposing.promise
    await runtime.dispose()
    gate.resolve()
    await restarted
    // The restart resumed after disposal and must not start another worker.
    expect(starts).toBe(1)
    // A caller that races the close cannot start one either.
    await runtime.init()
    expect(starts).toBe(1)
  } finally {
    await runtime.dispose()
  }
})

test("treats an unpublished policy on a managed host as unverified, never personal", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-unsettled-")))
  dirs.push(directory)
  // A managed host whose identity the registry hides: signed out, or its required organization is not selected.
  const provider: KiloGatewayAccounts.Provider = {
    managed: true,
    read: () => Effect.succeed(undefined),
    mint: () => Effect.succeed(undefined),
  }
  const release = KiloGatewayAccounts.register(directory, provider)
  let starts = 0
  const factory = () => ({
    init: async () => completeStatus,
    search: async () => [],
    dispose: async () => {},
  })
  try {
    // No policy plugin yet: the live refresh and the startup policy fail closed, never `personal`.
    const unsettled = await Effect.runPromise(refreshOrganizationPolicy(directory))
    expect(unsettled).toEqual({ state: "unavailable", organizationID: null, accountVersion: null })
    expect(byokBlocked(unsettled)).toBe(true)
    expect(settledPolicy(directory, undefined)).toEqual(unsettled)

    const first = Promise.withResolvers<void>()
    await run(
      { enabled: true, provider: "ollama" },
      directory,
      provider,
      () => Promise.race([first.promise, Bun.sleep(250)]),
      undefined,
      () => {
        starts++
        first.resolve()
        return factory()
      },
    )
    // The third-party worker never starts while the policy is unverified.
    expect(starts).toBe(0)

    // The policy plugin's certified personal snapshot unblocks the same Location and its worker.
    let hooks: IndexingWorker.Hooks | undefined
    const started = Promise.withResolvers<void>()
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* KiloOrganizationPolicyPlugin.effect(policyContext(directory) as never).pipe(
            Effect.provideService(ManagedAccount, signedOutPolicyAccount()),
          )
          expect(organizationPolicySnapshot(directory)).toEqual({ state: "personal" })
          expect(byokBlocked(yield* refreshOrganizationPolicy(directory))).toBe(false)
          expect(settledPolicy(directory, undefined)).toEqual({ state: "personal" })
          yield* Effect.promise(() =>
            run(
              { enabled: true, provider: "ollama" },
              directory,
              provider,
              async () => {
                await started.promise
                if (!hooks) throw new Error("expected a guarded indexing worker")
                expect(await hooks.verify?.()).toBe(true)
              },
              undefined,
              (captured) => {
                starts++
                hooks = captured
                started.resolve()
                return factory()
              },
            ),
          )
        }),
      ),
    )
    expect(starts).toBe(1)
  } finally {
    release()
  }
})

test("does not create a second boot when disposal lands during restart's replacement start", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-boot-")))
  dirs.push(directory)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let configs = 0
  const runtime = new IndexingRuntime.Runtime({
    ...runtimeHost(directory),
    config: async () => {
      configs++
      if (configs === 1) {
        entered.resolve()
        await release.promise
      }
      return { enabled: true, provider: "ollama" as const }
    },
  })
  try {
    const restarted = runtime.restart()
    await entered.promise
    // Disposal lands while the replacement boot is awaiting its config.
    await runtime.dispose()
    release.resolve()
    await restarted
    expect(configs).toBe(1)
    // Reads after disposal answer from the halted entry, never a fresh start.
    expect((await runtime.current()).state).toBe("Disabled")
    expect(await runtime.warnings()).toEqual([])
    expect(configs).toBe(1)
  } finally {
    await runtime.dispose()
  }
})

test("interrupting policy activation during its first load leaks no refresher or snapshot", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-interrupt-")))
  dirs.push(directory)
  const loading = Promise.withResolvers<void>()
  let statusCalls = 0
  const account: ManagedAccountController = {
    ...signedOutPolicyAccount(),
    status: async () => {
      statusCalls++
      if (statusCalls === 1) {
        loading.resolve()
        await new Promise<never>(() => {})
      }
      return { state: "signed_out" as const, version: null }
    },
  }
  const fiber = await Effect.runPromise(
    Effect.forkDetach(
      Effect.scoped(
        KiloOrganizationPolicyPlugin.effect(policyContext(directory) as never).pipe(
          Effect.provideService(ManagedAccount, account),
        ),
      ),
    ),
  )
  await loading.promise
  expect(statusCalls).toBe(1)
  // The activation is interrupted with its initial load still awaiting the account read.
  await Effect.runPromise(Fiber.interrupt(fiber))
  expect(organizationPolicyState(directory)).toBeUndefined()
  // A leaked refresher would run another load, and another account read, after the interrupt.
  const settled = await Effect.runPromise(refreshOrganizationPolicy(directory))
  expect(statusCalls).toBe(1)
  expect(settled).toEqual({ state: "personal" })
})
