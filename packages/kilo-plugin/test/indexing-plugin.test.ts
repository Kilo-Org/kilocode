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
import { KiloIndexingPlugin } from "../src/indexing"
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
    read: () => Effect.succeed({ server: server.url.origin, baseURL, organizationID: null, key: "managed-version" }),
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
