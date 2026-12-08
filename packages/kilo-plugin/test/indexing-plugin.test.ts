import { afterAll, afterEach, expect, test } from "bun:test"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Document } from "@opencode/schema/config"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Stream } from "effect"
import { $ } from "bun"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloGatewayAccounts } from "../src/gateway/accounts"
import type { OrganizationPolicySnapshot } from "../src/gateway/organization-policy"
import { effectiveIndexingConfig, KiloIndexingPlugin } from "../src/indexing"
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
  indexing: KiloConfigPolicy.Info["indexing"],
  location?: string,
  provider?: KiloGatewayAccounts.Provider,
  settle?: () => Promise<void>,
) {
  const directory = location ?? (await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-indexing-plugin-"))))
  dirs.push(directory)
  IndexingWorker.override(() => ({
    init: async () => ({
      state: "Complete",
      message: "Index up-to-date.",
      processedFiles: 0,
      totalFiles: 0,
      percent: 100,
    }),
    search: async () => [],
    dispose: async () => {},
  }))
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
    entries: () => Effect.succeed([new Document({ type: "document", info: new KiloConfigPolicy.Info({ indexing }) })]),
    changes: () => Stream.empty,
  } as unknown as Config.Interface
  const ctx = {
    location: { directory },
    app: { version: "test" },
    rpc: { register: () => Effect.succeed({ events: { emit: () => Effect.void } }) },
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
