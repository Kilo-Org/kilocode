// kilocode_change - new file
import { client, HostedScopes } from "../../src/kilocode/account/uts"
import { provider } from "../../src/kilocode/session-hosting/kilo-cloud"
import { Effect } from "effect"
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
let exchanges = 0
using issuer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const scope = String((await request.formData()).get("scope"))
    const audience = scope === HostedScopes.repositories ? "kilo-api"
      : scope === HostedScopes.read ? "cloud-agent-next" : "kilo-gateway"
    const claims = {
      iss: "http://localhost:8800", env: "development", aud: audience,
      client_id: "kilo-cli", sub: "fixture", sid, scope,
      exp: Math.floor(Date.now() / 1000) + 600,
    }
    const access_token = `eyJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture${++exchanges}`
    const token = { access_token, expires_in: 600, token_type: "Bearer", scope }
    return Response.json({ ...token, issued_tokens: [{ ...token, audience }] })
  },
})

const hostedBearers = new Set<string>()
using peer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  ...(mode === "tls" ? { tls: { key: Bun.file(join(root, "key")), cert: Bun.file(join(root, "cert")) } } : {}),
  fetch(request) {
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
    return new Response("scoped bearer delivered")
  },
})

// Only the local network crosses the test boundary. Preserve the caller's fetch options when redirecting the fixture.
const managed = client("development", (url, init) => {
  const path = new URL(url).pathname
  return fetch(new URL(path, path === "/token" ? issuer.url : peer.url), init)
})
const grant = { sub: "fixture", sid, key, refresh }
if (mode === "tls") {
  // The ordinary fetch is the control for the process-wide TLS option.
  console.log("legacy", await fetch(new URL("/legacy", peer.url)).then((reply) => reply.status))
}
try {
  const reply = await managed.gateway(
    grant,
    "http://localhost:3010/api/v1/models",
    {},
    AbortSignal.timeout(5_000),
    () => {},
  )
  console.log("managed", await reply.text())
} catch (error) {
  if (mode !== "tls") throw error
  console.log("managed certificate refused")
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
    credential: (scope, signal) => managed.hostedCredential(grant, scope, signal),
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
console.log("exchanges", exchanges, "hosted deliveries", hostedBearers.size)
