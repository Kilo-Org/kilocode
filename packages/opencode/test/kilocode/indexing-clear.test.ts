import { expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { Server } from "../../src/server/server"
import { provideTestInstance, tmpdir } from "../fixture/fixture"
import { Effect } from "effect"
import { Config } from "../../src/config/config"
import { KiloIndexing } from "../../src/kilocode/indexing"

test("DELETE /indexing/cache clears corrupt data when indexing is disabled", async () => {
  await using tmp = await tmpdir({
    git: true,
    config: { indexing: { enabled: false, vectorStore: "lancedb" } },
  })
  const hash = createHash("sha256").update(tmp.path).digest("hex")
  const root = path.join(Global.Path.state, "indexing")
  const file = path.join(root, "lancedb", `${path.basename(tmp.path)}-${hash.slice(0, 16)}`, "vector.lance", "corrupt")
  const cache = path.join(root, `roo-index-cache-${hash}.json`)
  await Bun.write(file, "corrupt data")
  await Bun.write(cache, JSON.stringify({ "file.ts": "stale" }))

  const app = Server.Default().app
  for (const _ of [0, 1]) {
    const response = await app.request("/indexing/cache", {
      method: "DELETE",
      headers: { "x-kilo-directory": encodeURIComponent(tmp.path) },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toBe(true)
  }
  expect(await Bun.file(file).exists()).toBe(false)
  expect(await Bun.file(cache).json()).toEqual({})

  const config = await app.request(`/config?directory=${encodeURIComponent(tmp.path)}`)
  expect(config.status).toBe(200)
  expect((await config.json()).indexing.enabled).toBe(false)
})

test("CLI clear completes without bootstrapping enabled indexing", async () => {
  const requests: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(req.url)
      return new Response("Embedding must not be initialized", { status: 500 })
    },
  })
  await using tmp = await tmpdir({
    git: true,
    config: {
      plugin: ["@kilocode/kilo-indexing"],
      indexing: {
        enabled: true,
        provider: "openai-compatible",
        model: "fixture-model",
        dimension: 3,
        vectorStore: "lancedb",
        "openai-compatible": { baseUrl: server.url.toString() },
      },
    },
  })
  const hash = createHash("sha256").update(tmp.path).digest("hex")
  const root = path.join(Global.Path.state, "indexing")
  const file = path.join(root, "lancedb", `${path.basename(tmp.path)}-${hash.slice(0, 16)}`, "vector.lance", "corrupt")
  await Bun.write(file, "corrupt data")
  try {
    const child = Bun.spawn(
      [process.execPath, "--conditions=browser", "src/index.ts", "indexing", "clear", "--workspace", tmp.path],
      {
        cwd: path.resolve(import.meta.dir, "../.."),
        env: { ...process.env, KILO_PLATFORM: "cli" },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    )
    const timer = setTimeout(() => child.kill(), 15_000)
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).finally(() => clearTimeout(timer))
    expect({ code, stderr }).toMatchObject({ code: 0 })
    expect(stdout + stderr).toContain("Indexing data cleared")
    expect(await Bun.file(file).exists()).toBe(false)
    expect(requests).toEqual([])
  } finally {
    server.stop(true)
  }
}, 20_000)

test("clears data even when the boot being retired rejects", async () => {
  await using tmp = await tmpdir({ config: { indexing: { enabled: false, vectorStore: "lancedb" } } })
  const hash = createHash("sha256").update(tmp.path).digest("hex")
  const file = path.join(Global.Path.state, "indexing", `roo-index-cache-${hash}.json`)
  await Bun.write(file, JSON.stringify({ "old.ts": "stale" }))
  await provideTestInstance({
    directory: tmp.path,
    fn: async () => {
      const entered = Promise.withResolvers<void>()
      const failed = Promise.withResolvers<never>()
      const read = spyOn(Config.Service, "use").mockImplementationOnce(() =>
        Effect.promise(() => {
          entered.resolve()
          return failed.promise
        }),
      )
      const boot = KiloIndexing.init().catch((err) => err)
      try {
        await entered.promise
        const clearing = KiloIndexing.clear()
        failed.reject(new Error("broken prior boot"))
        await boot
        await clearing
        expect(await Bun.file(file).json()).toEqual({})
      } finally {
        read.mockRestore()
      }
    },
  })
})
