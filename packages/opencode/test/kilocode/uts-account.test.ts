import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto"
import { client } from "../../src/kilocode/account/uts"

const ISSUER = "http://localhost:8800"
const profile = "kilo-api:profile.read"
const models = "kilo-gateway:inference"
const sub = "synthetic-subject"
const sid = randomUUID()
const signal = new AbortController().signal

function access(scope: string, extra: Record<string, unknown> = {}) {
  const audience = scope.split(":")[0]
  const claims = {
    iss: ISSUER,
    env: "development",
    client_id: "kilo-cli",
    sub,
    sid,
    aud: audience,
    scope,
    exp: Math.floor(Date.now() / 1000) + 600,
    ...extra,
  }
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url")
  return { access_token: "eyJ9." + payload + ".c2ln", expires_in: 600, token_type: "Bearer", audience, scope }
}

function response(issued: ReturnType<typeof access>[], initial = false) {
  return Response.json({
    ...issued[0],
    issued_tokens: issued,
    ...(initial ? { refresh_token: "kilo_rt_synthetic", refresh_token_expires_in: 30 * 86400 } : {}),
  })
}

const grant = {
  sub,
  sid,
  refresh: "kilo_rt_synthetic",
  key: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url"),
}

function transport(fn: (request: Request) => Response | Promise<Response>) {
  return async (url: string, init: RequestInit) => fn(new Request(url, init))
}

test("binds one loopback callback to state, issuer, PKCE and the DPoP key", async () => {
  const auth = Promise.withResolvers<URL>()
  let exchanged = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      expect(request.url).toBe(ISSUER + "/token")
      const body = new URLSearchParams(await request.text())
      const authorize = await auth.promise
      expect(body.get("grant_type")).toBe("authorization_code")
      expect(body.get("redirect_uri")).toBe(authorize.searchParams.get("redirect_uri"))
      expect(body.get("code")).toBe("approved_code")
      const verifier = body.get("code_verifier")
      if (!verifier) throw new Error("Missing code verifier")
      expect(authorize.searchParams.get("code_challenge")).toBe(
        createHash("sha256").update(verifier).digest("base64url"),
      )
      expect(body.getAll("resource")).toEqual(["urn:kilo:service:kilo-api", "urn:kilo:service:kilo-gateway"])
      expect(request.headers.get("DPoP") ?? "").toMatch(/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/)
      exchanged++
      return response([access(models), access(profile)], true)
    }),
  )
  const session = oauth.acquire(
    "browser",
    () => {},
    async (url) => {
      auth.resolve(new URL(url))
    },
    signal,
  )
  const authorize = await auth.promise
  const redirect = authorize.searchParams.get("redirect_uri")
  if (!redirect) throw new Error("Missing redirect")
  const callback = new URL(redirect)
  expect(callback.hostname).toBe("127.0.0.1")
  expect(callback.pathname).toBe("/callback")
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256")
  expect(authorize.searchParams.get("dpop_jkt") ?? "").toMatch(/^[\w-]{43}$/)
  callback.searchParams.set("code", "approved_code")
  callback.searchParams.set("state", "foreign")
  callback.searchParams.set("iss", ISSUER)
  expect((await fetch(callback)).status).toBe(400)
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
  callback.searchParams.set("iss", "https://not-the-issuer.invalid")
  expect((await fetch(callback)).status).toBe(400)
  callback.searchParams.set("iss", ISSUER)
  callback.searchParams.append("code", "duplicate")
  expect((await fetch(callback)).status).toBe(400)
  expect(exchanged).toBe(0)
  callback.searchParams.set("code", "approved_code")
  expect((await fetch(callback)).status).toBe(200)
  expect(await session).toMatchObject({ sub, sid, refresh: "kilo_rt_synthetic" })
  expect(exchanged).toBe(1)
})

test("keeps a scoped refresh private to its pinned profile receiver", async () => {
  let phase = 0
  const token = access(profile)
  const oauth = client(
    "development",
    transport(async (request) => {
      if (phase++ === 0) {
        expect(request.url).toBe(ISSUER + "/token")
        const body = new URLSearchParams(await request.text())
        expect(body.get("grant_type")).toBe("refresh_token")
        expect(body.get("scope")).toBe(profile)
        expect(body.getAll("resource")).toEqual(["urn:kilo:service:kilo-api"])
        expect(request.headers.get("Authorization")).toBeNull()
        return response([token])
      }
      expect(request.url).toBe("http://localhost:3000/api/profile")
      expect(request.headers.get("DPoP")).toBeNull()
      expect(request.headers.get("Authorization")).toBe("Bearer " + token.access_token)
      expect(request.redirect).toBe("error")
      return Response.json({ user: { email: "fixture@example.invalid", name: null } })
    }),
  )
  expect(await oauth.read("profile", grant, signal)).toEqual({ email: "fixture@example.invalid", name: null })
  expect(phase).toBe(2)
})

test.each([
  { label: "wrong audience", token: access(models) },
  { label: "organization-bound token", token: access(profile, { org: randomUUID() }) },
  { label: "different session", token: access(profile, { sid: randomUUID() }) },
])("refuses $label without calling a receiver", async ({ token }) => {
  const urls: string[] = []
  const oauth = client(
    "development",
    transport((request) => {
      urls.push(request.url)
      return response([token])
    }),
  )
  await rejects(oauth.read("profile", grant, signal))
  expect(urls).toEqual([ISSUER + "/token"])
})

test("refuses a public model response instead of treating it as authenticated", async () => {
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url === ISSUER + "/token") return response([access(models)])
      expect(request.url).toBe("http://localhost:3010/api/v1/models")
      return Response.json(
        { data: [{ id: "free" }] },
        { headers: { "Cache-Control": "private, max-age=0, must-revalidate" } },
      )
    }),
  )
  await rejects(oauth.read("models", grant, signal), /authenticated model catalog/)
})
