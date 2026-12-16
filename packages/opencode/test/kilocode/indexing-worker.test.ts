import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { IndexingWorker } from "../../src/kilocode/indexing-worker-client"
import { tmpdir } from "../fixture/fixture"

test("times out a blocked clear and recreates the worker for the next request", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "stalled.ts")
  await Bun.write(file, "self.onmessage = () => {}")
  const hash = createHash("sha256").update(tmp.path).digest("hex")
  const cache = path.join(tmp.path, `roo-index-cache-${hash}.json`)
  await Bun.write(cache, JSON.stringify({ "old.ts": "stale" }))
  // Isolate the stalled channel from workers used by other tests in this process.
  const script = `
    import { IndexingWorker } from "./src/kilocode/indexing-worker-client.ts"
    globalThis.KILO_INDEXING_WORKER_PATH = ${JSON.stringify(file)}
    const config = { enabled: false, embedderProvider: "openai", vectorStoreProvider: "lancedb" }
    const error = await IndexingWorker.clear(${JSON.stringify(tmp.path)}, ${JSON.stringify(tmp.path)}, config)
      .then(() => undefined, (err) => err)
    if (error?.message !== "Indexing worker clear timed out") throw new Error("Clear did not time out")
    delete globalThis.KILO_INDEXING_WORKER_PATH
    await IndexingWorker.clear(${JSON.stringify(tmp.path)}, ${JSON.stringify(tmp.path)}, config)
  `
  const child = Bun.spawn([process.execPath, "--eval", script], {
    cwd: path.resolve(import.meta.dir, "../.."),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  const timer = setTimeout(() => child.kill(), 90_000)
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]).finally(() =>
    clearTimeout(timer),
  )
  expect({ code, stderr }).toMatchObject({ code: 0 })
  expect(await Bun.file(cache).json()).toEqual({})
}, 100_000)

test("runs indexing engine requests in its worker", async () => {
  await using tmp = await tmpdir()
  const failures: unknown[] = []
  const engine = IndexingWorker.create(tmp.path, tmp.path, {
    status() {},
    telemetry() {},
    warning() {},
    log() {},
    failure(err) {
      failures.push(err)
    },
  })

  try {
    const status = await engine.init({ enabled: false, embedderProvider: "openai" })
    expect(status.state).toBe("Disabled")
  } finally {
    await engine.dispose()
  }

  expect(failures).toEqual([])
})

test("routes multiple directories through the shared indexing worker", async () => {
  await using first = await tmpdir()
  await using second = await tmpdir()
  const failures: unknown[] = []
  const create = (directory: string) =>
    IndexingWorker.create(directory, directory, {
      status() {},
      telemetry() {},
      warning() {},
      log() {},
      failure(err) {
        failures.push(err)
      },
    })
  const left = create(first.path)
  const right = create(second.path)

  try {
    const statuses = await Promise.all([
      left.init({ enabled: false, embedderProvider: "openai" }),
      right.init({ enabled: false, embedderProvider: "openai" }),
    ])
    expect(statuses.map((status) => status.state)).toEqual(["Disabled", "Disabled"])
  } finally {
    await Promise.all([left.dispose(), right.dispose()])
  }

  expect(failures).toEqual([])
})

test("pools workers by both directory and root", async () => {
  await using tmp = await tmpdir()
  await using root = await tmpdir()
  const failures: unknown[] = []
  const hooks: IndexingWorker.Hooks = {
    status() {},
    telemetry() {},
    warning() {},
    log() {},
    failure(err) {
      failures.push(err)
    },
  }
  const first = IndexingWorker.create(tmp.path, tmp.path, hooks)
  const again = IndexingWorker.create(tmp.path, tmp.path, hooks)
  const second = IndexingWorker.create(tmp.path, root.path, hooks)

  try {
    expect(again).toBe(first)
    expect(second).not.toBe(first)
    const statuses = await Promise.all([
      first.init({ enabled: false, embedderProvider: "openai" }),
      second.init({ enabled: false, embedderProvider: "openai" }),
    ])
    expect(statuses.map((status) => status.state)).toEqual(["Disabled", "Disabled"])
  } finally {
    await Promise.all([first.dispose(), second.dispose()])
  }

  expect(failures).toEqual([])
})

test("waits for the primary index instead of scanning a worktree independently", async () => {
  await using tmp = await tmpdir()
  const main = path.join(tmp.path, "main")
  const worktree = path.join(tmp.path, "worktree")
  await mkdir(main)
  await mkdir(worktree)
  await Bun.write(path.join(worktree, "file.ts"), "export function value() { return 1 }\n")

  const requests: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      requests.push(new URL(req.url).pathname)
      const body = (await req.json()) as { input: string | string[] }
      const input = Array.isArray(body.input) ? body.input : [body.input]
      return Response.json({
        object: "list",
        model: "fixture-model",
        data: input.map((_, index) => ({ object: "embedding", index, embedding: [0.1, 0.2, 0.3] })),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      })
    },
  })
  const failures: unknown[] = []
  let approved = false
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let hold = false
  const engine = IndexingWorker.create(worktree, tmp.path, {
    status() {},
    telemetry() {},
    warning() {},
    log() {},
    failure(err) {
      failures.push(err)
    },
    transport: {
      async beforeEmbedding() {
        if (!approved) throw new Error("Embedding credentials blocked")
        if (hold) {
          entered.resolve()
          await release.promise
        }
      },
    },
  })

  try {
    const config = {
      enabled: true,
      embedderProvider: "openai-compatible",
      vectorStoreProvider: "lancedb",
      modelId: "fixture-model",
      modelDimension: 3,
      openAiCompatibleBaseUrl: `http://127.0.0.1:${server.port}/v1`,
    } as const
    const err = await engine.init(config, main).catch((err: unknown) => err)
    expect(err).toEqual(new Error("Embedding credentials blocked"))
    expect(requests).toEqual([])
    approved = true
    const status = await engine.init(config, main)

    expect(status.state).toBe("Standby")
    expect(status.message).toContain("primary worktree index")
    expect(requests).toEqual(["/v1/embeddings"])

    hold = true
    const retired = engine.init(config, main).catch((err: unknown) => err)
    await entered.promise
    const disposing = engine.dispose()
    release.resolve()
    expect(await retired).toEqual(new Error("Indexing configuration is no longer current."))
    await disposing
    expect(requests).toEqual(["/v1/embeddings"])
  } finally {
    release.resolve()
    await engine.dispose()
    server.stop(true)
  }

  expect(failures).toEqual([])
})

test("allows same-directory recreation while disposal is pending", async () => {
  await using tmp = await tmpdir()
  const hooks = {
    status() {},
    telemetry() {},
    warning() {},
    log() {},
    failure() {},
  }
  const first = IndexingWorker.create(tmp.path, tmp.path, hooks)
  await first.init({ enabled: false, embedderProvider: "openai" })

  const disposing = first.dispose()
  const second = IndexingWorker.create(tmp.path, tmp.path, hooks)
  const status = await second.init({ enabled: false, embedderProvider: "openai" })
  await disposing
  await second.dispose()

  expect(second).not.toBe(first)
  expect(status.state).toBe("Disabled")
})

test("releases enabled workers after provider initialization errors", async () => {
  await using tmp = await tmpdir()
  const drivers = new Set<IndexingWorker.Driver>()

  for (const _ of Array.from({ length: 3 })) {
    const failures: unknown[] = []
    const warnings: string[] = []
    const engine = IndexingWorker.create(tmp.path, tmp.path, {
      status() {},
      telemetry() {},
      warning(item) {
        warnings.push(item.code)
      },
      log() {},
      failure(err) {
        failures.push(err)
      },
    })
    drivers.add(engine)

    const err = await engine
      .init({
        enabled: true,
        embedderProvider: "ollama",
        ollamaBaseUrl: "http://127.0.0.1:1",
        modelId: "nomic-embed-text",
        modelDimension: 768,
        vectorStoreProvider: "qdrant",
        qdrantUrl: "http://127.0.0.1:1",
      })
      .then(
        () => undefined,
        (err) => err,
      )
    await engine.dispose()

    expect(err).toBeInstanceOf(Error)
    expect(warnings).toContain("qdrant.version-unavailable")
    expect(failures).toEqual([])
  }

  const engine = IndexingWorker.create(tmp.path, tmp.path, {
    status() {},
    telemetry() {},
    warning() {},
    log() {},
    failure() {},
  })
  const status = await engine.init({ enabled: false, embedderProvider: "openai" })
  await engine.dispose()

  expect(status.state).toBe("Disabled")
  expect(drivers.has(engine)).toBe(false)
  expect(drivers.size).toBe(3)
})

test("clears workspace data through the worker after initialization fails", async () => {
  await using tmp = await tmpdir()
  const dir = path.join(tmp.path, "project")
  const hash = createHash("sha256").update(dir).digest("hex")
  const file = path.join(tmp.path, "lancedb", `project-${hash.slice(0, 16)}`, "vector.lance", "corrupt")
  await Bun.write(file, "corrupt database")
  const cache = path.join(tmp.path, `roo-index-cache-${hash}.json`)
  await Bun.write(cache, JSON.stringify({ "file.ts": "stale" }))

  const engine = IndexingWorker.create(dir, tmp.path, {
    status() {},
    telemetry() {},
    warning() {},
    log() {},
    failure() {},
  })
  try {
    await expect(
      engine.init({
        enabled: true,
        embedderProvider: "openai-compatible",
        openAiCompatibleBaseUrl: "http://127.0.0.1:1",
        modelId: "unknown-model",
        vectorStoreProvider: "lancedb",
      }),
    ).rejects.toThrow("Cannot determine vector dimension")
    await IndexingWorker.clear(dir, tmp.path, {
      enabled: false,
      embedderProvider: "openai",
      vectorStoreProvider: "lancedb",
    })
  } finally {
    await engine.dispose()
  }

  expect(await Bun.file(file).exists()).toBe(false)
  expect(await Bun.file(cache).json()).toEqual({})
})
