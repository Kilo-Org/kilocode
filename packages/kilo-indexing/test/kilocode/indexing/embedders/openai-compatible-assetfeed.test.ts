import { expect, test } from "bun:test"
import { join } from "node:path"
import { getModelDimension, getModelMaxBatchInputs } from "../../../../src/indexing/model-registry"

const MODEL = "assetfeed/assetfeed-embed-v1"

test("AssetFeed embedding model has a 1024-dimension profile and a 64-input cap", () => {
  expect(getModelDimension("openai-compatible", MODEL)).toBe(1024)
  expect(getModelMaxBatchInputs("openai-compatible", MODEL)).toBe(64)
})

test("AssetFeed embeddings are sent in requests of at most 64 inputs", async () => {
  const sizes: number[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body: { input: string[]; model: string; dimensions?: number } = await req.json()
      sizes.push(body.input.length)
      if (body.model !== MODEL || body.dimensions !== 1024) return new Response("bad request", { status: 400 })
      const vector = new Float32Array(1024).fill(0.25)
      return Response.json({
        object: "list",
        data: body.input.map((_, index) => ({
          object: "embedding",
          index,
          embedding: Buffer.from(vector.buffer).toString("base64"),
        })),
        model: MODEL,
        usage: { prompt_tokens: body.input.length, total_tokens: body.input.length },
      })
    },
  })
  try {
    // A subprocess keeps the real SDK isolated from module mocks in other test files.
    const script = `
      import assert from "node:assert/strict"
      import { OpenAICompatibleEmbedder } from "./src/indexing/embedders/openai-compatible.ts"
      const embedder = new OpenAICompatibleEmbedder(${JSON.stringify(`http://127.0.0.1:${server.port}/v1`)}, "fixture-key", ${JSON.stringify(MODEL)}, undefined, { dimensions: 1024 })
      const result = await embedder.createEmbeddings(Array.from({ length: 150 }, (_, i) => "const value" + i + " = " + i))
      assert.equal(result.embeddings.length, 150)
    `
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: join(import.meta.dir, "../../../.."),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    })
    const code = await child.exited
    expect(code).toBe(0)
    expect(sizes).toEqual([64, 64, 22])
  } finally {
    await server.stop(true)
  }
})
