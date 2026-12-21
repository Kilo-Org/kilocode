// kilocode_change - new file
import { client, HostedScopes, managedFetch } from "../../src/kilocode/account/uts"
import { provider } from "../../src/kilocode/session-hosting/kilo-cloud"
import { Effect } from "effect"
import { createPolicyClient } from "@kilocode/kilo-gateway/permission-policy"
import { CacheManager, CodeIndexConfigManager, CodeIndexServiceFactory } from "@kilocode/kilo-indexing/engine"
import { createSessionIngestWriter } from "../../src/kilo-sessions/session-ingest-writer"
import { randomBytes, randomUUID, generateKeyPairSync } from "node:crypto"
import { join } from "node:path"

const mode = process.argv[2]
const root = process.argv[3]
const sid = randomUUID()
const org = randomUUID()
const policyBearer = "fixture-policy-" + randomUUID()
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
const uploadBearer = "synthetic-session-upload"
const uploadPath = "/api/session/fixture/ingest"

const hostedBearers = new Set<string>()
using peer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  ...(mode.startsWith("tls") ? { tls: { key: Bun.file(join(root, "key")), cert: Bun.file(join(root, "cert")) } } : {}),
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/kilo/session" || path.startsWith("/api/trpc/")) {
      const bearer = request.headers.get("authorization")
      if (!bearer) return new Response(null, { status: 401 })
      hostedBearers.add(bearer)
      if (path === "/kilo/session") {
        return hostedBearers.size === 1 ? new Response(null, { status: 403 }) : Response.json([])
      }
      return Response.json({ result: { data: { integrationInstalled: false, repositories: [] } } })
    }
    if (path === `/api/organizations/${org}/policy/permission`) {
      if (request.headers.get("authorization") !== `Bearer ${policyBearer}`) return new Response(null, { status: 401 })
      return Response.json(
        { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 60, managed: false, policy: {} },
        { headers: { etag: '"policy"' } },
      )
    }
    if (path === uploadPath) {
      if (
        request.method !== "POST" ||
        request.headers.get("authorization") !== `Bearer ${uploadBearer}` ||
        (await request.text()) !== '{"data":[]}'
      )
        return new Response("wrong upload", { status: 400 })
      return new Response("scoped upload delivered")
    }
    if (path !== "/legacy" && path !== "/trace-control" && request.headers.get("Authorization") !== "Bearer " + access) {
      return new Response(null, { status: 401 })
    }
    return path === "/api/v1/embeddings"
      ? Response.json({ data: [{ embedding: [0.25] }] })
      : new Response("scoped bearer delivered")
  },
})

let minted = 0
let hostedMinted = 0
using issuer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== "/token") return new Response(null, { status: 404 })
    const scope = String((await request.formData()).get("scope"))
    if (scope === "kilo-gateway:inference") {
      minted++
      const token = { access_token: access, expires_in: 600, token_type: "Bearer", scope }
      return Response.json({ ...token, issued_tokens: [{ ...token, audience: "kilo-gateway" }] })
    }
    const audience = scope === HostedScopes.repositories ? "kilo-api" : "cloud-agent-next"
    const claims = {
      iss: "http://localhost:8800", env: "development", aud: audience,
      client_id: "kilo-cli", sub: "fixture", sid, scope,
      exp: Math.floor(Date.now() / 1000) + 600,
    }
    const access_token = `eyJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture${++hostedMinted}`
    const token = { access_token, expires_in: 600, token_type: "Bearer", scope }
    return Response.json({ ...token, issued_tokens: [{ ...token, audience }] })
  },
})

// Only the local network crosses the test boundary. Preserve the caller's fetch options when redirecting the fixture.
const loopbackRequest = (url: string, init: BunFetchRequestInit) => {
  const { pathname } = new URL(url)
  return fetch(new URL(pathname, pathname === "/token" ? issuer.url : peer.url), init)
}
const managed = client("development", loopbackRequest)
const grant = { sub: "fixture", sid, key, refresh }
if (mode.startsWith("tls")) {
  // The ordinary fetch is the control for the process-wide TLS option.
  console.log("legacy", await fetch(new URL("/legacy", peer.url)).then((reply) => reply.status))
} else {
  await fetch(new URL("/trace-control", peer.url)).then((reply) => reply.text())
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
const policy = await createPolicyClient({ fetch: managedFetch }).get({
  origin: peer.url.origin,
  organization: org,
  account: grant.sub,
  token: policyBearer,
  os: "linux",
  grantVersion: "fixture-version",
})
console.log("policy", policy.status === "ok" ? "scoped bearer delivered" : policy.reason)

const writer = createSessionIngestWriter({
  credential: async (owner) => ({ token: uploadBearer, owner, isCurrent: () => true }),
  notice: () => {},
  request: loopbackRequest,
})
const upload = await writer.client("development", undefined, "fixture-owner")
if (!upload) throw new Error("upload credential unavailable")
try {
  const reply = await upload.fetch(upload.url + uploadPath, { method: "POST", body: '{"data":[]}' })
  console.log(await reply.text())
} catch (error) {
  if (!mode.startsWith("tls") || process.env.NODE_EXTRA_CA_CERTS) throw error
  console.log("upload certificate refused")
}

const lifetime = new AbortController()
const cloud = provider({
  env: { KILO_CLI_UTS_ENVIRONMENT: "development" },
  account: async () => ({
    userID: grant.sub,
    ingestOwner: "fixture-owner",
    signal: lifetime.signal,
    check: () => lifetime.signal.throwIfAborted(),
    hold: () => () => {},
    credential: (scope, signal) => managed.hostedCredential(grant, undefined, scope, signal),
  }),
  fetch: Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(String(input))
    return fetch(new URL(pathname + search, peer.url), init)
  }, { preconnect: fetch.preconnect }),
})
for (const [label, operation] of [
  ["worker", Effect.asVoid(cloud.list())],
  ["worker again", Effect.asVoid(cloud.list())],
  ["web", Effect.asVoid(cloud.listWorkspaceRepositoryCatalog!({ personal: true }))],
] as const) {
  const result = await Effect.runPromise(Effect.result(operation))
  console.log(label, result._tag === "Success" ? "delivered" : "refused")
}
console.log("hosted exchanges", hostedMinted, "hosted deliveries", hostedBearers.size)
