import { expect, test } from "bun:test"
import { KiloEmbedder, probeKiloEmbeddingModel } from "@kilocode/kilo-indexing/kilo-embedder"

/** A target origin that must never see a managed embedding request, its bearer, or its source text. */
function target() {
  const seen: { path: string; authorization: string | null; body: string }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      seen.push({
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        body: await request.text(),
      })
      return Response.json({ data: [{ embedding: [0.1, 0.2, 0.3] }], usage: { prompt_tokens: 1, total_tokens: 1 } })
    },
  })
  return { server, seen }
}

/** A managed origin that answers every request with a redirect to the target. */
function redirector(destination: string, status: 302 | 307) {
  const seen: { path: string; authorization: string | null }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      seen.push({
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
      })
      return new Response(null, { status, headers: { location: `${destination}/embeddings` } })
    },
  })
  return { server, seen }
}

test("a pinned managed embedding request refuses a redirect instead of replaying bearer and source text", async () => {
  const destination = target()
  const managed = redirector(destination.server.url.origin, 307)
  const embedder = new KiloEmbedder({
    apiKey: "managed-secret",
    baseUrl: managed.server.url.origin,
    modelId: "embed-1",
    pinned: true,
  })

  const failure = await embedder.createEmbeddings(["private source text"]).catch((error: unknown) => error)

  // The managed origin received the request (so the refusal is the transport's, not a missing route), and the
  // bearer and source text never reached the redirect target.
  expect(failure).toBeInstanceOf(Error)
  expect(managed.seen.length).toBeGreaterThan(0)
  expect(managed.seen.every((hit) => hit.authorization === "Bearer managed-secret")).toBe(true)
  expect(destination.seen).toEqual([])
  managed.server.stop(true)
  destination.server.stop(true)
})

test("the managed embedding model probe refuses redirects too", async () => {
  const destination = target()
  const managed = redirector(destination.server.url.origin, 302)

  const probe = await probeKiloEmbeddingModel({
    apiKey: "managed-secret",
    baseUrl: managed.server.url.origin,
    modelId: "embed-1",
    pinned: true,
  })

  expect(probe.valid).toBe(false)
  expect(managed.seen.length).toBeGreaterThan(0)
  expect(destination.seen).toEqual([])
  managed.server.stop(true)
  destination.server.stop(true)
})
