// kilocode_change - new file
import { client, managedFetch } from "../../src/kilocode/account/uts"
import { createPolicyClient } from "@kilocode/kilo-gateway/permission-policy"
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

using peer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  ...(mode === "tls" ? { tls: { key: Bun.file(join(root, "key")), cert: Bun.file(join(root, "cert")) } } : {}),
  fetch(request) {
    if (new URL(request.url).pathname === `/api/organizations/${org}/policy/permission`) {
      if (request.headers.get("authorization") !== `Bearer ${policyBearer}`) return new Response(null, { status: 401 })
      return Response.json(
        { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 60, managed: false, policy: {} },
        { headers: { etag: '"policy"' } },
      )
    }
    if (new URL(request.url).pathname !== "/token") return new Response("scoped bearer delivered")
    const token = { access_token: access, expires_in: 600, token_type: "Bearer", scope: "kilo-gateway:inference" }
    return Response.json({ ...token, issued_tokens: [{ ...token, audience: "kilo-gateway" }] })
  },
})

// Only the local network crosses the test boundary. Preserve the caller's fetch options when redirecting the fixture.
const managed = client("development", (url, init) => fetch(new URL(new URL(url).pathname, peer.url), init))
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
const policy = await createPolicyClient({ fetch: managedFetch }).get({
  origin: peer.url.origin,
  organization: org,
  account: grant.sub,
  token: policyBearer,
  os: "linux",
  grantVersion: "fixture-version",
})
console.log("policy", policy.status === "ok" ? "scoped bearer delivered" : policy.reason)
