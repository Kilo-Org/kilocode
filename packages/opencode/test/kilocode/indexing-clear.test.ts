import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { Server } from "../../src/server/server"
import { tmpdir } from "../fixture/fixture"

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
