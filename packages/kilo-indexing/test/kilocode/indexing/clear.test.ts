import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { CodeIndexManager } from "../../../src/indexing/manager"
import { CacheManager } from "../../../src/indexing/cache-manager"

test.each(["_baselineRefresh", "_retryTask"] as const)("clears workspace data after %s rejects", async (field) => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-index-clear-"))
  const manager = new CodeIndexManager(root, root)
  try {
    const hash = createHash("sha256").update(root).digest("hex").slice(0, 16)
    const file = path.join(root, "lancedb", `${path.basename(root)}-${hash}`, "vector.lance", "corrupt")
    await Bun.write(file, "corrupt database")
    const cache = new CacheManager(root, root)
    cache.updateHash("old.ts", "stale")
    await cache.flush()
    const task = Promise.withResolvers<void>()
    const data = manager as unknown as { _baselineRefresh?: Promise<void>; _retryTask?: Promise<void> }
    data[field] = task.promise

    const clear = manager.clearIndexData({
      enabled: false,
      embedderProvider: "openai",
      vectorStoreProvider: "lancedb",
    })
    task.reject(new Error("Background indexing failed"))
    await clear

    expect(await Bun.file(file).exists()).toBe(false)
    await cache.initialize()
    expect(cache.getAllHashes()).toEqual({})
    expect(manager.getCurrentStatus().systemStatus).toBe("Standby")
  } finally {
    await manager.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

for (const custom of [false, true]) {
  test(`clears corrupt workspace data without initialization (${custom ? "custom" : "default"} storage)`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kilo-index-clear-"))
    try {
      const dir = path.join(root, "project")
      const other = path.join(root, "other")
      const storage = custom ? path.join(root, "custom") : path.join(root, "lancedb")
      const database = (dir: string) =>
        path.join(storage, `${path.basename(dir)}-${createHash("sha256").update(dir).digest("hex").slice(0, 16)}`)
      const target = path.join(database(dir), "vector.lance", "corrupt")
      const untouched = path.join(database(other), "vector.lance", "data")
      await Bun.write(target, "corrupt database")
      await Bun.write(untouched, "other workspace")
      const cache = new CacheManager(root, dir)
      cache.updateHash("file.ts", "stale")
      await cache.flush()
      const sibling = new CacheManager(root, other)
      sibling.updateHash("other.ts", "keep")
      await sibling.flush()

      const manager = new CodeIndexManager(dir, root)
      await manager.clearIndexData({
        enabled: false,
        embedderProvider: "openai-compatible",
        modelId: "unknown-model",
        vectorStoreProvider: "lancedb",
        lancedbVectorStoreDirectory: custom ? storage : undefined,
      })

      expect(await Bun.file(target).exists()).toBe(false)
      expect(await Bun.file(untouched).text()).toBe("other workspace")
      const cleared = new CacheManager(root, dir)
      await cleared.initialize()
      expect(cleared.getAllHashes()).toEqual({})
      await sibling.initialize()
      expect(sibling.getAllHashes()).toEqual({ "other.ts": "keep" })
      // Missing data is safe to clear again, even with indexing disabled.
      await manager.clearIndexData({
        enabled: false,
        embedderProvider: "openai",
        vectorStoreProvider: "lancedb",
        lancedbVectorStoreDirectory: storage,
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}

test.each(["GET", "DELETE"])("reports %s failures instead of clearing the file cache", async (method) => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-index-clear-"))
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (req.method === method && new URL(req.url).pathname !== "/")
        return Response.json({ status: { error: "forbidden" } }, { status: 403 })
      if (new URL(req.url).pathname === "/") return Response.json({ version: "1.17.0" })
      return Response.json({ result: { points_count: 1 }, status: "ok", time: 0 })
    },
  })
  try {
    const cache = new CacheManager(root, root)
    cache.updateHash("file.ts", "keep")
    await cache.flush()
    const manager = new CodeIndexManager(root, root)
    await expect(
      manager.clearIndexData({
        enabled: false,
        embedderProvider: "openai",
        vectorStoreProvider: "qdrant",
        qdrantUrl: server.url.toString(),
      }),
    ).rejects.toThrow()
    await cache.initialize()
    expect(cache.getHash("file.ts")).toBe("keep")
  } finally {
    server.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

test("keeps the manager usable after clearing", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-index-clear-"))
  const manager = new CodeIndexManager(root, root)
  const input = {
    enabled: false,
    embedderProvider: "openai" as const,
    vectorStoreProvider: "lancedb" as const,
  }
  try {
    await manager.initialize(input)
    await manager.clearIndexData()
    await manager.initialize({ ...input, enabled: true })
    expect(manager.isFeatureEnabled).toBe(true)
    expect(manager.getCurrentStatus().message).toBe(
      "Code indexing is not configured. Save your settings to start indexing.",
    )
  } finally {
    await manager.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test("drains initialized services and clears their existing cache before reuse", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-index-clear-"))
  const dir = path.join(root, "workspace")
  await Bun.write(path.join(dir, ".gitkeep"), "")
  const requests: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(req.url)
      return Response.json({ data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }], usage: { total_tokens: 1 } })
    },
  })
  const manager = new CodeIndexManager(dir, root)
  const input = {
    enabled: true,
    embedderProvider: "openai-compatible" as const,
    vectorStoreProvider: "lancedb" as const,
    modelId: "fixture-model",
    modelDimension: 3,
    openAiCompatibleBaseUrl: `${server.url}v1`,
  }
  try {
    await manager.initialize(input)
    expect(manager.isInitialized).toBe(true)
    const data = manager as unknown as { _cacheManager: CacheManager; _orchestrator: unknown }
    const cache = data._cacheManager
    cache.updateHash("old.ts", "stale")
    await manager.clearIndexData()
    expect(data._orchestrator).toBeUndefined()
    expect(cache.getAllHashes()).toEqual({})
    await cache.flush()
    const disk = new CacheManager(root, dir)
    await disk.initialize()
    expect(disk.getAllHashes()).toEqual({})
    await manager.initialize(input)
    expect(manager.isInitialized).toBe(true)
    expect(requests).toHaveLength(2)
  } finally {
    await manager.dispose()
    server.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})
