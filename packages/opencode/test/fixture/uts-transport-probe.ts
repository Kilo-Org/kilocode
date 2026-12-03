// kilocode_change - new file
import { client } from "../../src/kilocode/account/uts"
import { CacheManager, CodeIndexConfigManager, CodeIndexServiceFactory } from "@kilocode/kilo-indexing/engine"
import { randomBytes, randomUUID, generateKeyPairSync } from "node:crypto"
import { join } from "node:path"

const mode = process.argv[2]
const root = process.argv[3]
const sid = randomUUID()
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "der" })
  .toString("base64url")
const refresh =
  "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
const access =
  "eyJ9." +
  Buffer.from(
    JSON.stringify({
      iss: "http://localhost:8800",
      env: "development",
      aud: "kilo-gateway",
      client_id: "kilo-cli",
      sub: "fixture",
      sid,
      scope: "kilo-gateway:inference",
      exp: Math.floor(Date.now() / 1000) + 600,
    }),
  ).toString("base64url") +
  ".fixture"

using peer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  ...(mode.startsWith("tls") ? { tls: { key: Bun.file(join(root, "key")), cert: Bun.file(join(root, "cert")) } } : {}),
  fetch(request) {
    if (request.headers.get("Authorization") !== "Bearer " + access && new URL(request.url).pathname !== "/legacy") {
      return new Response(null, { status: 401 })
    }
    return new URL(request.url).pathname === "/api/v1/embeddings"
      ? Response.json({ data: [{ embedding: [0.25] }] })
      : new Response("scoped bearer delivered")
  },
})

let minted = 0
using issuer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname !== "/token") return new Response(null, { status: 404 })
    minted++
    const token = { access_token: access, expires_in: 600, token_type: "Bearer", scope: "kilo-gateway:inference" }
    return Response.json({ ...token, issued_tokens: [{ ...token, audience: "kilo-gateway" }] })
  },
})

// Only the local network crosses the test boundary. Preserve the caller's fetch options when redirecting the fixture.
const managed = client("development", (url, init) => {
  const { pathname } = new URL(url)
  return fetch(new URL(pathname, pathname === "/token" ? issuer.url : peer.url), init)
})
const grant = { sub: "fixture", sid, key, refresh }
if (mode.startsWith("tls")) {
  // The ordinary fetch is the control for the process-wide TLS option.
  console.log("legacy", await fetch(new URL("/legacy", peer.url)).then((reply) => reply.status))
}
const send = (path: string, init: RequestInit, signal: AbortSignal) =>
  managed.gateway(grant, "http://localhost:3010/api/v1/" + path, init, signal, () => {})
try {
  if (mode.endsWith("indexing")) {
    const config = new CodeIndexConfigManager({ enabled: true, embedderProvider: "kilo", modelId: "fixture", modelDimension: 1 }, true)
    const factory = new CodeIndexServiceFactory(config, root, new CacheManager(root, root), root, undefined, {
      managed: (body, timeout) => send("embeddings", { method: "POST", body }, AbortSignal.timeout(timeout ?? 5_000)),
    })
    const { embeddings } = await factory.createEmbedder().createEmbeddings(["fixture"])
    if (embeddings[0]?.[0] !== 0.25) throw new Error("unexpected managed embedding")
    console.log("managed embedding delivered")
  } else {
    const reply = await send("models", {}, AbortSignal.timeout(5_000))
    console.log("managed", await reply.text())
  }
} catch (error) {
  if (!mode.startsWith("tls") || process.env.NODE_EXTRA_CA_CERTS || minted !== 1) throw error
  console.log("managed certificate refused after mint")
}
