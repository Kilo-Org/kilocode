import { expect, setSystemTime, test } from "bun:test"
import { Database } from "bun:sqlite"
import { rejects } from "node:assert/strict"
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { accountLocation } from "../src/account/location"
import {
  AutoRoutingReauthorizationRequired,
  client,
  managedApiBase,
  managedAutoRoutingBase,
  RateLimitError,
  SignInRefusedError,
  type PolicyGrant,
} from "../src/account/uts"

const issuer = "http://localhost:8800"
const scope = "kilo-api:profile.read"
const sub = "synthetic-subject"
const sid = randomUUID()
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "der" })
  .toString("base64url")
const refreshOf = (id: string) =>
  "kilo_rt_" + Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
const grant = { sid, sub, key, refresh: refreshOf(sid) }
const signal = new AbortController().signal

test.each([
  ["darwin", { HOME: "/fixture/home" }, "/fixture/home/Library/Application Support/kilo2-uts"],
  ["linux", { HOME: "/fixture/home", XDG_DATA_HOME: "/fixture/data" }, "/fixture/data/kilo2-uts"],
  ["win32", { LOCALAPPDATA: "C:\\fixture\\local" }, "C:\\fixture\\local\\kilo2-uts"],
  ["win32", { USERPROFILE: "C:\\fixture\\home" }, "C:\\fixture\\home\\AppData\\Local\\kilo2-uts"],
] as const)("isolates the %s managed account in the configured fixture home", (platform, env, dir) => {
  expect(accountLocation(platform, { ...env, KILO_CLI_UTS_ENVIRONMENT: "development" })).toEqual({
    dir,
    env: "development",
  })
})

function tokens(refresh?: string, extra: Record<string, unknown> = {}, audience = "kilo-api") {
  const tokenScope = audience === "kilo-gateway" ? "kilo-gateway:inference" : scope
  const claims = {
    iss: issuer,
    env: "development",
    client_id: "kilo-cli",
    sub,
    sid,
    aud: audience,
    scope: tokenScope,
    exp: Math.floor(Date.now() / 1000) + 600,
    ...extra,
  }
  const access_token = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
  const standard = { access_token, expires_in: 600, token_type: "Bearer", scope: tokenScope }
  return Response.json({
    ...standard,
    issued_tokens: [{ ...standard, audience }],
    ...(refresh ? { refresh_token: refresh, refresh_token_expires_in: 30 * 86400 } : {}),
  })
}

function scopedTokens(input: {
  scope: string
  audience: string
  sid?: string
  sub?: string
  org?: string
  refresh?: string
}) {
  const claims = {
    iss: issuer,
    env: "development",
    client_id: "kilo-cli",
    sub: input.sub ?? sub,
    sid: input.sid ?? sid,
    aud: input.audience,
    scope: input.scope,
    exp: Math.floor(Date.now() / 1000) + 600,
    ...(input.org ? { org: input.org } : {}),
  }
  const access_token = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
  const standard = { access_token, expires_in: 600, token_type: "Bearer", scope: input.scope }
  return Response.json({
    ...standard,
    issued_tokens: [{ ...standard, audience: input.audience }],
    ...(input.refresh ? { refresh_token: input.refresh, refresh_token_expires_in: 30 * 86400 } : {}),
  })
}

function transport(fn: (request: Request) => Response | Promise<Response>) {
  return async (url: string, init: RequestInit) => fn(new Request(url, init))
}

test("Gateway authorization refuses foreign destinations and profile-audience tokens", async () => {
  const mintCalls: string[] = []
  let gateway = false
  const oauth = client(
    "development",
    transport(async (request) => {
      mintCalls.push(request.url)
      const fields = new URLSearchParams(await request.text())
      expect(fields.get("scope")).toBe("kilo-gateway:inference")
      expect(fields.get("resource")).toBe("urn:kilo:service:kilo-gateway")
      return tokens(undefined, {}, gateway ? "kilo-gateway" : "kilo-api")
    }),
  )
  const check = async () => {}
  await expect(
    oauth.authorizeGateway(grant, new Request("https://foreign.invalid/api/v1/models"), signal, check),
  ).rejects.toThrow()
  expect(mintCalls).toEqual([])
  const pinned = new Request("http://localhost:3010/api/v1/models")
  await expect(oauth.authorizeGateway(grant, pinned, signal, check)).rejects.toThrow()
  expect(pinned.headers.has("Authorization")).toBe(false)
  gateway = true
  await oauth.authorizeGateway(grant, pinned, signal, check)
  expect(pinned.headers.has("Authorization")).toBe(true)
  expect(mintCalls).toEqual([`${issuer}/token`, `${issuer}/token`])
})

test("a late Gateway refusal cannot evict a newer bearer for the same grant", async () => {
  let mints = 0
  const oauth = client(
    "development",
    transport(() => tokens(undefined, { jti: String(++mints) }, "kilo-gateway")),
  )
  const request = () => new Request("http://localhost:3010/api/v1/models")
  const check = async () => {}
  const first = request()
  const old = await oauth.authorizeGateway(grant, first, signal, check)
  oauth.invalidate(grant, old)
  const replacement = request()
  await oauth.authorizeGateway(grant, replacement, signal, check)
  expect(replacement.headers.get("authorization")).not.toBe(first.headers.get("authorization"))
  oauth.invalidate(grant, old)
  const next = request()
  await oauth.authorizeGateway(grant, next, signal, check)
  expect(next.headers.get("authorization")).toBe(replacement.headers.get("authorization"))
  expect(mints).toBe(2)
})

test("lists the managed Gateway catalog with a gateway-scoped mint and evicts a refused bearer", async () => {
  let mints = 0
  let refuse = false
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") return tokens(undefined, { jti: String(++mints) }, "kilo-gateway")
      expect(request.url).toBe("http://localhost:3010/api/v1/models")
      expect(request.headers.get("Authorization")?.startsWith("Bearer eyJ9.")).toBe(true)
      if (refuse) return new Response("no", { status: 403 })
      return Response.json({ data: [{ id: "kilo-auto/free" }, { id: "vendor/model", extra: true }] })
    }),
  )
  expect(await oauth.models(grant, signal)).toEqual(["kilo-auto/free", "vendor/model"])
  expect(await oauth.models(grant, signal)).toEqual(["kilo-auto/free", "vendor/model"])
  expect(mints).toBe(1)
  refuse = true
  await rejects(oauth.models(grant, signal), /model request failed \(HTTP 403\)/)
  refuse = false
  expect(await oauth.models(grant, signal)).toEqual(["kilo-auto/free", "vendor/model"])
  expect(mints).toBe(2)
})

test("a mint invalidated in flight rejects instead of handing its bearer to the waiting receiver call", async () => {
  let profileMints = 0
  let receiverCalls = 0
  let releaseHeld = () => {}
  const heldEntered = Promise.withResolvers<void>()
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        if (fields.get("scope") === "kilo-gateway:inference")
          return Response.json({ error: "invalid_grant" }, { status: 400 })
        profileMints++
        if (profileMints === 1) {
          heldEntered.resolve()
          await new Promise<void>((resolve) => (releaseHeld = resolve))
        }
        return tokens()
      }
      receiverCalls++
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  const held = oauth.profile(grant, signal).catch((failure: unknown) => failure)
  await heldEntered.promise
  await rejects(
    oauth.authorizeGateway(grant, new Request("http://localhost:3010/api/v1/models"), signal, async () => {}),
    /inactive.*account logout/,
  )
  releaseHeld()
  const failure = await held
  expect(failure).toBeInstanceOf(Error)
  expect((failure as Error).message).toMatch(/inactive.*account logout/)
  expect(receiverCalls).toBe(0)
  expect(profileMints).toBe(1)
  await oauth.profile(grant, signal)
  expect(profileMints).toBe(2)
  expect(receiverCalls).toBe(1)
})

test("a delayed invalid_grant for one grant neither rejects nor evicts a concurrent mint for its replacement", async () => {
  const sidB = randomUUID()
  const subB = "synthetic-replacement"
  const grantB = {
    sid: sidB,
    sub: subB,
    key: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url"),
    refresh: refreshOf(sidB),
  }
  let mintsB = 0
  let receiversB = 0
  let releaseB = () => {}
  const enteredB = Promise.withResolvers<void>()
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        if (fields.get("refresh_token") === grant.refresh)
          return Response.json({ error: "invalid_grant" }, { status: 400 })
        mintsB++
        if (mintsB === 1) {
          enteredB.resolve()
          await new Promise<void>((resolve) => (releaseB = resolve))
        }
        return tokens(undefined, { sub: subB, sid: sidB })
      }
      receiversB++
      return Response.json({ user: { id: subB, email: "replacement@example.invalid", name: null } })
    }),
  )
  const heldB = oauth.profile(grantB, signal)
  await enteredB.promise
  // The old grant's rejection lands while the replacement grant's mint is still in flight.
  await rejects(
    oauth.authorizeGateway(grant, new Request("http://localhost:3010/api/v1/models"), signal, async () => {}),
    /inactive.*account logout/,
  )
  releaseB()
  expect(await heldB).toEqual({ email: "replacement@example.invalid", name: null })
  expect(receiversB).toBe(1)
  await oauth.profile(grantB, signal)
  expect(mintsB).toBe(1)
  expect(receiversB).toBe(2)
})

function proof(request: Request) {
  const [header, claims, signature] = (request.headers.get("DPoP") ?? "").split(".")
  if (!header || !claims || !signature) throw new Error("Missing DPoP proof")
  const decode = (value: string): unknown => JSON.parse(Buffer.from(value, "base64url").toString())
  const { jwk } = z
    .object({
      typ: z.literal("dpop+jwt"),
      alg: z.literal("ES256"),
      jwk: z.object({
        crv: z.literal("P-256"),
        kty: z.literal("EC"),
        x: z.string(),
        y: z.string(),
      }),
    })
    .parse(decode(header))
  expect(
    verify(
      "sha256",
      Buffer.from(header + "." + claims),
      {
        key: createPublicKey({ format: "jwk", key: jwk }),
        dsaEncoding: "ieee-p1363",
      },
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true)
  const payload = z.object({ htu: z.string(), htm: z.literal("POST"), jti: z.string().uuid() }).parse(decode(claims))
  expect(payload.htu).toBe(request.url)
  return { jti: payload.jti, jkt: createHash("sha256").update(JSON.stringify(jwk)).digest("base64url") }
}

function device() {
  return Response.json({
    device_code: "device_code",
    user_code: "BCDF-GHJK",
    verification_uri: issuer + "/device",
    interval: 1,
    expires_in: 60,
  })
}

function failure(error: string, status = 400, retry = "0") {
  return Response.json({ error }, { status, headers: { "Retry-After": retry } })
}

const grantLimit = "too many grants; disconnect an existing sign-in and retry"

function refusal(description: string) {
  return Response.json({ error: "access_denied", error_description: description }, { status: 400 })
}

function deviceRefusal(description: string) {
  let polls = 0
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url.endsWith("/device_authorization")) return device()
      polls++
      return refusal(description)
    }),
    async () => {},
  )
  const error = oauth
    .acquire(
      "device",
      key,
      () => {},
      async () => {},
      signal,
    )
    .catch((value: unknown) => value)
  return { error, polls: () => polls }
}

function approveCallback(params: Record<string, string>) {
  return async (url: string) => {
    const authorize = new URL(url)
    const redirect = authorize.searchParams.get("redirect_uri")
    if (!redirect) throw new Error("Missing redirect")
    const callback = new URL(redirect)
    for (const [name, value] of Object.entries(params)) callback.searchParams.set(name, value)
    callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
    callback.searchParams.set("iss", issuer)
    expect((await fetch(callback)).status).toBe(200)
  }
}

test("a stored profile-only grant asks to reauthorize and attaches no bearer", async () => {
  const oauth = client(
    "development",
    transport(() => failure("invalid_scope")),
  )
  const request = new Request("http://localhost:3010/api/v1/models")
  await expect(oauth.authorizeGateway(grant, request, signal, async () => {})).rejects.toMatchObject({
    reason: "reauthorize_required",
    message: "Sign out of Kilo and sign in again to authorize Kilo Gateway.",
  })
  expect(request.headers.has("authorization")).toBe(false)
})

test("an auto-routing invalid_scope asks to reauthorize with the sign-out recovery", async () => {
  const oauth = client(
    "development",
    transport(() => failure("invalid_scope")),
  )
  const error = await oauth.autoRoutingToken(grant, "decide", signal).catch((value: unknown) => value)
  expect(error).toBeInstanceOf(AutoRoutingReauthorizationRequired)
  expect(error).toMatchObject({
    reason: "reauthorize_required",
    message:
      "To use custom auto routers, run `kilo account logout` and `kilo account login` so this device can authorize auto routing.",
  })
})

test("validates callback origin and state, then retries an explicit issuer outage with the same code and fresh proof", async () => {
  const auth = Promise.withResolvers<URL>()
  const ids = new Set<string>()
  const waits: number[] = []
  let previous: string | undefined
  const oauth = client(
    "development",
    transport(async (request) => {
      expect(request.url).toBe(issuer + "/token")
      const text = await request.text()
      if (previous) expect(text).toBe(previous)
      previous = text
      const body = new URLSearchParams(text)
      const authorize = await auth.promise
      expect(body.get("grant_type")).toBe("authorization_code")
      expect(body.get("redirect_uri")).toBe(authorize.searchParams.get("redirect_uri"))
      expect(body.get("code")).toBe("approved_code")
      const verifier = body.get("code_verifier")
      if (!verifier) throw new Error("Missing code verifier")
      expect(authorize.searchParams.get("code_challenge")).toBe(
        createHash("sha256").update(verifier).digest("base64url"),
      )
      expect(body.getAll("resource")).toEqual(["urn:kilo:service:kilo-api"])
      const signed = proof(request)
      expect(authorize.searchParams.get("dpop_jkt")).toBe(signed.jkt)
      expect(ids.has(signed.jti)).toBe(false)
      ids.add(signed.jti)
      return ids.size === 1 ? failure("temporarily_unavailable", 503, "3") : tokens(grant.refresh)
    }),
    async (ms) => {
      waits.push(ms)
    },
  )
  const session = oauth.acquire(
    "browser",
    key,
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
  callback.searchParams.set("code", "approved_code")
  callback.searchParams.set("state", "foreign")
  callback.searchParams.set("iss", issuer)
  expect((await fetch(callback)).status).toBe(400)
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
  callback.searchParams.set("iss", "https://foreign.invalid")
  expect((await fetch(callback)).status).toBe(400)
  callback.searchParams.set("iss", issuer)
  callback.searchParams.append("code", "duplicate")
  expect((await fetch(callback)).status).toBe(400)
  expect(ids.size).toBe(0)
  callback.searchParams.set("code", "approved_code")
  expect((await fetch(callback)).status).toBe(200)
  expect(await session).toEqual(grant)
  expect(ids.size).toBe(2)
  expect(waits).toEqual([3000])
})

test("reports a bounded rate limit from device authorization with the server Retry-After", async () => {
  const oauth = client(
    "development",
    transport((request) => {
      expect(request.url).toBe(issuer + "/device_authorization")
      return Response.json({ error: "slow_down" }, { status: 429, headers: { "Retry-After": "60" } })
    }),
  )
  const error = await oauth
    .acquire(
      "device",
      key,
      () => {},
      async () => {},
      signal,
    )
    .catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(RateLimitError)
  expect((error as RateLimitError).retryAfterSeconds).toBe(60)
  expect((error as Error).message).not.toContain("60")
})

test("backs off pending, slowdown and explicit temporary device responses; uses a fresh signing proof each time", async () => {
  const waits: number[] = []
  const proofs = new Set<string>()
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url.endsWith("/device_authorization")) {
        expect(new URLSearchParams(await request.text()).get("scope")?.split(" ")).toEqual([
          scope,
          "kilo-api:organizations.read",
          "kilo-gateway:inference",
          "kilo-api:auto-routing.read",
          "kilo-api:auto-routing.write",
          "auto-routing:custom-router.decide",
          "auto-routing:custom-router.eval-plan",
          "auto-routing:custom-router.eval-case",
          "auto-routing:custom-router.eval-result",
        ])
        return device()
      }
      const fields = new URLSearchParams(await request.text())
      expect(fields.get("device_code")).toBe("device_code")
      expect(fields.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code")
      const signed = proof(request)
      expect(proofs.has(signed.jti)).toBe(false)
      proofs.add(signed.jti)
      if (proofs.size === 1) return failure("authorization_pending")
      if (proofs.size === 2) return failure("slow_down")
      if (proofs.size === 3) return failure("temporarily_unavailable", 503, "8")
      return tokens(grant.refresh)
    }),
    async (ms) => {
      waits.push(ms)
    },
  )
  expect(
    await oauth.acquire(
      "device",
      key,
      () => {},
      async () => {},
      signal,
    ),
  ).toEqual(grant)
  expect(waits).toEqual([1000, 1000, 6000, 8000])
})

test.each([
  { error: "access_denied", status: 400, retry: "0", message: /sign-in was denied/ },
  { error: "expired_token", status: 400, retry: "0", message: /code expired/ },
  { error: "temporarily_unavailable", status: 503, retry: "60", message: /temporarily unavailable/ },
])("device flow stops on $error when it cannot retry", async ({ error, status, retry, message }) => {
  let polls = 0
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url.endsWith("/device_authorization")) return device()
      polls++
      return failure(error, status, retry)
    }),
    async () => {},
  )
  await rejects(
    oauth.acquire(
      "device",
      key,
      () => {},
      async () => {},
      signal,
    ),
    message,
  )
  expect(polls).toBe(1)
})

test("device flow surfaces an issuer refusal description verbatim", async () => {
  const { error, polls } = deviceRefusal(grantLimit)
  const value = await error
  expect(value).toBeInstanceOf(SignInRefusedError)
  expect(value).toMatchObject({ message: "Kilo device sign-in was refused: " + grantLimit, detail: "grant_limit" })
  expect(polls()).toBe(1)
})

test("device flow surfaces another issuer refusal without the grant_limit detail", async () => {
  const { error, polls } = deviceRefusal("account suspended")
  const value = await error
  expect(value).toBeInstanceOf(SignInRefusedError)
  expect(value).toMatchObject({ message: "Kilo device sign-in was refused: account suspended" })
  expect(value).toHaveProperty("detail", undefined)
  expect(polls()).toBe(1)
})

test.each(["the user denied the device", "a\nb", "x".repeat(201), 'say "hi"'])(
  "device flow reports a user denial or an unsafe description %j as a plain denial",
  async (description) => {
    const { error, polls } = deviceRefusal(description)
    const value = await error
    expect(value).not.toBeInstanceOf(SignInRefusedError)
    expect(value).toMatchObject({ message: "Kilo device sign-in was denied" })
    expect(polls()).toBe(1)
  },
)

test.each(["kilo_rt_short", refreshOf(randomUUID()), grant.refresh.slice(0, -1) + "B"])(
  "does not return a persistable grant with an invalid refresh token",
  async (refresh) => {
    const oauth = client(
      "development",
      transport((request) => (request.url.endsWith("/device_authorization") ? device() : tokens(refresh))),
      async () => {},
    )
    await rejects(
      oauth.acquire(
        "device",
        key,
        () => {},
        async () => {},
        signal,
      ),
      /Invalid response|refresh grant binding/,
    )
  },
)

test("keeps profile refresh private to the pinned receiver and reports inactive status", async () => {
  const fresh = tokens()
  const receivers = ["http://localhost:3000/api/profile", "http://localhost:3000/api/profile/balance"]
  let mints = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/introspect") return Response.json({ active: false })
      if (request.url === issuer + "/token") {
        mints++
        const fields = new URLSearchParams(await request.text())
        expect(fields.get("grant_type")).toBe("refresh_token")
        expect(fields.get("scope")).toBe(scope)
        expect(fields.get("resource")).toBe("urn:kilo:service:kilo-api")
        proof(request)
        return fresh.clone()
      }
      expect(request.url).toBe(receivers.shift()!)
      expect(mints).toBe(2 - receivers.length)
      expect(request.headers.get("DPoP")).toBeNull()
      expect(request.headers.get("Authorization")?.startsWith("Bearer eyJ9.")).toBe(true)
      expect(request.redirect).toBe("error")
      if (request.url.endsWith("/balance")) return Response.json({ balance: 12.5, isDepleted: false })
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  expect(await oauth.profile(grant, signal)).toEqual({ email: "fixture@example.invalid", name: null })
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 12.5, isDepleted: false, scope: "personal" })
  expect(receivers).toEqual([])
  expect(await oauth.status(grant, signal)).toBe(false)
})

test("single-flights per grant and destination while a sibling destination mints independently", async () => {
  const gate = Promise.withResolvers<void>()
  let mints = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        mints++
        await gate.promise
        return tokens()
      }
      if (request.url.endsWith("/balance")) return Response.json({ balance: 9, isDepleted: false })
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  const first = oauth.profile(grant, signal)
  const second = oauth.profile(grant, signal)
  const sibling = oauth.balance(grant, signal)
  await Promise.resolve()
  gate.resolve()
  expect(await first).toEqual({ email: "fixture@example.invalid", name: null })
  expect(await second).toEqual({ email: "fixture@example.invalid", name: null })
  expect(await sibling).toEqual({ balance: 9, isDepleted: false, scope: "personal" })
  expect(mints).toBe(2)
})

test("a waiter abort does not cancel a sibling shared mint", async () => {
  const gate = Promise.withResolvers<void>()
  let mints = 0
  let receivers = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        mints++
        await gate.promise
        return tokens()
      }
      receivers++
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  const first = new AbortController()
  const aborted = oauth.profile(grant, first.signal).catch((failure: unknown) => failure)
  const second = oauth.profile(grant, signal)
  await Promise.resolve()
  first.abort()
  gate.resolve()
  const error = await aborted
  expect((error as Error).name).toBe("AbortError")
  expect(await second).toEqual({ email: "fixture@example.invalid", name: null })
  expect(mints).toBe(1)
  expect(receivers).toBe(1)
})

test("the last waiter abort aborts the shared internal mint", async () => {
  const gate = Promise.withResolvers<void>()
  let mints = 0
  let receivers = 0
  let aborted = false
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        mints++
        await gate.promise
        if (request.signal.aborted) {
          aborted = true
          throw new DOMException("aborted", "AbortError")
        }
        return tokens()
      }
      receivers++
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  const only = new AbortController()
  const call = oauth.profile(grant, only.signal).catch((failure: unknown) => failure)
  await Promise.resolve()
  only.abort()
  gate.resolve()
  const error = await call
  expect((error as Error).name).toBe("AbortError")
  expect(mints).toBe(1)
  expect(aborted).toBe(true)
  expect(receivers).toBe(0)
})

test("reuses the destination token for fresh balances and forget mints again", async () => {
  let mints = 0
  const receivers: string[] = []
  const balances = [
    { balance: 4, isDepleted: false },
    { balance: 0, isDepleted: true },
  ]
  const balanceTokens: (string | null)[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        expect(fields.get("grant_type")).toBe("refresh_token")
        expect(fields.get("scope")).toBe(scope)
        expect(fields.get("resource")).toBe("urn:kilo:service:kilo-api")
        proof(request)
        return tokens(undefined, { jti: String(++mints) })
      }
      receivers.push(request.url)
      if (request.url.endsWith("/balance")) {
        balanceTokens.push(request.headers.get("Authorization"))
        return Response.json(balances.shift())
      }
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  expect(await oauth.profile(grant, signal)).toEqual({ email: "fixture@example.invalid", name: null })
  expect(mints).toBe(1)
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 4, isDepleted: false, scope: "personal" })
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 0, isDepleted: true, scope: "personal" })
  expect(balanceTokens[0]).toMatch(/^Bearer eyJ/)
  expect(balanceTokens[1]).toBe(balanceTokens[0])
  expect(mints).toBe(2)
  oauth.forget()
  await oauth.profile(grant, signal)
  expect(mints).toBe(3)
  expect(receivers).toEqual([
    "http://localhost:3000/api/profile",
    "http://localhost:3000/api/profile/balance",
    "http://localhost:3000/api/profile/balance",
    "http://localhost:3000/api/profile",
  ])
})

test("does not send a receiver request when the caller rejects a stale mint", async () => {
  let mints = 0
  let receivers = 0
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url === issuer + "/token") {
        mints++
        return tokens()
      }
      receivers++
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  await rejects(
    oauth.profileSession(grant, signal, () => {
      throw new Error("stale")
    }),
    /stale/,
  )
  expect(mints).toBe(1)
  expect(receivers).toBe(0)
})

test("distinguishes a closed receiver from a transient receiver failure", async () => {
  const statuses = [401, 403, 503]
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url === issuer + "/token") return tokens()
      const status = statuses.shift()!
      return new Response("refused", { status })
    }),
  )
  await rejects(oauth.profile(grant, signal), /does not accept UTS/)
  await rejects(oauth.profile(grant, signal), /does not accept UTS/)
  await rejects(oauth.profile(grant, signal), /profile request failed \(HTTP 503\)/)
})

test("refuses a profile identity that does not match the grant subject", async () => {
  let receivers = 0
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url === issuer + "/token") return tokens()
      receivers++
      expect(request.url).toBe("http://localhost:3000/api/profile")
      return Response.json({ user: { id: "foreign-subject", email: "fixture@example.invalid", name: null } })
    }),
  )
  await rejects(oauth.profile(grant, signal), /Unexpected Kilo profile identity/)
  expect(receivers).toBe(1)
})

test.each([{ aud: "kilo-gateway" }, { org: randomUUID() }, { sid: randomUUID() }])(
  "refuses the wrong token binding before sending a receiver request",
  async (claims) => {
    const called: string[] = []
    const oauth = client(
      "development",
      transport((request) => {
        called.push(request.url)
        return tokens(undefined, claims)
      }),
    )
    await rejects(oauth.profile(grant, signal))
    expect(called).toEqual([issuer + "/token"])
  },
)

test("does not replay an ambiguous browser exchange failure", async () => {
  let exchanges = 0
  const oauth = client(
    "development",
    transport(() => {
      exchanges++
      throw new TypeError("connection reset")
    }),
  )
  await rejects(
    oauth.acquire(
      "browser",
      key,
      () => {},
      async (url) => {
        const authorize = new URL(url)
        const redirect = authorize.searchParams.get("redirect_uri")
        if (!redirect) throw new Error("Missing redirect")
        const callback = new URL(redirect)
        callback.searchParams.set("code", "approved_code")
        callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
        callback.searchParams.set("iss", issuer)
        expect((await fetch(callback)).status).toBe(200)
      },
      signal,
    ),
    /connection reset/,
  )
  expect(exchanges).toBe(1)
})

test("browser code exchange surfaces an issuer refusal description", async () => {
  let exchanges = 0
  const oauth = client(
    "development",
    transport(() => {
      exchanges++
      return refusal(grantLimit)
    }),
  )
  const error = await oauth
    .acquire("browser", key, () => {}, approveCallback({ code: "approved_code" }), signal)
    .catch((value: unknown) => value)
  expect(error).toBeInstanceOf(SignInRefusedError)
  expect(error).toMatchObject({ message: "Kilo browser sign-in was refused: " + grantLimit, detail: "grant_limit" })
  expect(exchanges).toBe(1)
})

test.each([
  { description: grantLimit, refused: true, message: "Kilo browser sign-in was refused: " + grantLimit },
  { description: "a\nb", refused: false, message: "Kilo browser sign-in was denied" },
])("browser callback access_denied with $description", async ({ description, refused, message }) => {
  let exchanges = 0
  const oauth = client(
    "development",
    transport(() => {
      exchanges++
      return tokens(grant.refresh)
    }),
  )
  const error = await oauth
    .acquire(
      "browser",
      key,
      () => {},
      approveCallback({ error: "access_denied", error_description: description }),
      signal,
    )
    .catch((value: unknown) => value)
  expect(error instanceof SignInRefusedError).toBe(refused)
  expect(error).toMatchObject({ message })
  expect(exchanges).toBe(0)
})

test("retries revoke only on explicit unavailability and does not refresh an inactive grant", async () => {
  const delays: number[] = []
  let revoked = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") return failure("invalid_grant")
      expect(request.url).toBe(issuer + "/revoke")
      expect(new URLSearchParams(await request.text()).get("token")).toBe(grant.refresh)
      expect(request.headers.get("DPoP")).toBeNull()
      return ++revoked === 1 ? failure("temporarily_unavailable", 503, "2") : new Response(null, { status: 200 })
    }),
    async (ms) => {
      delays.push(ms)
    },
  )
  await rejects(oauth.profile(grant, signal), /inactive.*account logout/)
  await oauth.revoke(grant.refresh, signal)
  expect(delays).toEqual([2000])
  expect(revoked).toBe(2)
})

const compiledBinary = process.env.KILO_TEST_BINARY
test.skipIf(!compiledBinary || process.platform !== "linux")(
  "the compiled account login and status drain retired files before exiting",
  async () => {
    if (!compiledBinary) throw new Error("Expected a compiled test binary")
    let enrollments = 0
    let statusChecks = 0
    const home = await mkdtemp(join(tmpdir(), "kilo-compiled-account-"))
    const servers: Bun.Server<undefined>[] = []
    try {
      servers.push(
        Bun.serve({
          hostname: "127.0.0.1",
          port: 8800,
          async fetch(request) {
            const path = new URL(request.url).pathname
            const form = new URLSearchParams(await request.text())
            if (path === "/device_authorization") {
              enrollments++
              return device()
            }
            proof(request)
            if (path === "/token") {
              if (form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code")
                return tokens(grant.refresh)
              expect(form.get("refresh_token") === grant.refresh).toBe(true)
              return tokens()
            }
            if (path === "/introspect") {
              statusChecks++
              expect(form.get("token") === grant.refresh).toBe(true)
              return Response.json({
                active: true,
                iss: issuer,
                client_id: "kilo-cli",
                token_type: "refresh_token",
                scope: scope + " kilo-gateway:inference",
                sub,
                sid,
                exp: Math.floor(Date.now() / 1000) + 600,
              })
            }
            return new Response(null, { status: 404 })
          },
        }),
      )
      servers.push(
        Bun.serve({
          hostname: "127.0.0.1",
          port: 3000,
          fetch(request) {
            expect(new URL(request.url).pathname).toBe("/api/profile")
            return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
          },
        }),
      )
      const env = {
        HOME: home,
        XDG_DATA_HOME: join(home, "data"),
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_CACHE_HOME: join(home, "cache"),
        XDG_STATE_HOME: join(home, "state"),
        XDG_RUNTIME_DIR: join(home, "no-dbus"),
        KILO2_DB: join(home, "native.sqlite"),
        KILO_CLI_UTS_ENVIRONMENT: "development",
        KILO_TELEMETRY_LEVEL: "off",
        KILO_API_BASE: "http://127.0.0.1:3000",
        KILO_AI_GATEWAY_URL: "http://127.0.0.1:1",
      }
      const command = (action: string, ...options: string[]) =>
        Bun.spawn([compiledBinary, "account", action, ...options], {
          cwd: home,
          env,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          signal: AbortSignal.timeout(10_000),
        }).exited
      expect(await command("login", "--device")).toBe(0)
      expect(enrollments).toBe(1)
      const custody = join(env.XDG_DATA_HOME, "kilo2-uts")
      const records = join(custody, "development.secrets")
      using metadata = new Database(join(custody, "development.keyring.sqlite"))
      const row = metadata
        .query<{ handle: string; backend: string }, []>("SELECT handle, backend FROM account WHERE id=1")
        .get()
      if (!row || row.backend !== "file") throw new Error("Expected file custody")
      const live = row.handle + ".json"
      expect(await readdir(records)).toHaveLength(1)
      expect(await readdir(records)).toEqual([live])
      expect(metadata.query("SELECT handle FROM retired").all()).toEqual([])

      const abandoned = randomUUID()
      metadata.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 0, 'file')", [abandoned])
      await writeFile(join(records, abandoned + "." + randomUUID() + ".tmp"), "synthetic interrupted write", {
        mode: 0o600,
      })
      expect(await command("status")).toBe(0)
      expect(statusChecks).toBe(1)
      expect(await readdir(records)).toEqual([live])
      expect(metadata.query("SELECT handle FROM retired").all()).toEqual([])
    } finally {
      for (const server of servers) server.stop(true)
      await rm(home, { recursive: true, force: true })
    }
  },
  15_000,
)

const orgId = randomUUID()
const policySid = randomUUID()
const policyGrant: PolicyGrant = { sub, sid: policySid, key, refresh: refreshOf(policySid), org: orgId }

test("managed bases stay pinned outside loopback development overrides", () => {
  expect(managedApiBase("production")).toBe("https://api.kilo.ai")
  expect(managedApiBase("development", { KILO_API_URL: "http://localhost:4321" })).toBe("http://localhost:4321")
  expect(() => managedApiBase("development", { KILO_API_URL: "https://foreign.invalid" })).toThrow()
  expect(managedAutoRoutingBase("staging")).toBeUndefined()
  expect(managedAutoRoutingBase("production", { KILO_AUTO_ROUTING_URL: "http://localhost:9999" })).toBe(
    "https://auto-routing.kiloapps.io",
  )
  expect(managedAutoRoutingBase("development", { KILO_AUTO_ROUTING_URL: "http://127.0.0.1:8811" })).toBe(
    "http://127.0.0.1:8811",
  )
  expect(() => managedAutoRoutingBase("development", { KILO_AUTO_ROUTING_URL: "https://foreign.invalid" })).toThrow()
})

test.each([
  " http://localhost:8810",
  "http://localhost:8810 ",
  "http://localhost:8810/\u0001",
  "http://user:pass@localhost:8810",
  "http://localhost:8810?next=https://foreign.invalid",
  "http://localhost:8810#fragment",
  "http://localhost:8810/path",
])("managed auto-routing base rejects a malformed development override %j", (value) => {
  expect(() => managedAutoRoutingBase("development", { KILO_AUTO_ROUTING_URL: value })).toThrow(
    "Invalid development auto-routing endpoint",
  )
})

test("worker auto-routing tokens refuse staging before any mint request", async () => {
  let calls = 0
  const oauth = client(
    "staging",
    transport(() => {
      calls++
      return tokens()
    }),
  )
  await expect(oauth.autoRoutingToken(grant, "decide", signal)).rejects.toThrow(
    "Auto-routing is not available in this environment",
  )
  await expect(oauth.autoRoutingToken(grant, "evalResult", signal)).rejects.toThrow(
    "Auto-routing is not available in this environment",
  )
  expect(calls).toBe(0)
})

test("Gateway authorization deletes a stale organization header for a personal request", async () => {
  const oauth = client(
    "development",
    transport(() => tokens(undefined, {}, "kilo-gateway")),
  )
  const request = new Request("http://localhost:3010/api/v1/models", {
    headers: { "X-KILOCODE-ORGANIZATIONID": randomUUID() },
  })
  await oauth.authorizeGateway(grant, request, signal, async () => {})
  expect(request.headers.get("X-KILOCODE-ORGANIZATIONID")).toBeNull()
  expect(request.headers.has("Authorization")).toBe(true)
  const scoped = new Request("http://localhost:3010/api/v1/models")
  await oauth.authorizeGateway(grant, scoped, signal, async () => {}, orgId)
  expect(scoped.headers.get("X-KILOCODE-ORGANIZATIONID")).toBe(orgId)
})

test("models routes to the selected organization when one is passed", async () => {
  const seen: (string | null)[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") return tokens(undefined, {}, "kilo-gateway")
      seen.push(request.headers.get("X-KILOCODE-ORGANIZATIONID"))
      return Response.json({ data: [{ id: "org/model" }] })
    }),
  )
  expect(await oauth.models(grant, signal, orgId)).toEqual(["org/model"])
  expect(seen).toEqual([orgId])
})

test("policy token mints the permission-policy scope and requires the matching org claim", async () => {
  let issuedOrg: string | undefined = orgId
  const oauth = client(
    "development",
    transport(async (request) => {
      const fields = new URLSearchParams(await request.text())
      expect(fields.get("scope")).toBe("kilo-api:permission-policy.read")
      expect(fields.get("resource")).toBe("urn:kilo:service:kilo-api")
      return scopedTokens({
        scope: "kilo-api:permission-policy.read",
        audience: "kilo-api",
        sid: policySid,
        org: issuedOrg,
      })
    }),
  )
  const minted = await oauth.policyToken(policyGrant, signal)
  expect(minted.access.startsWith("eyJ9.")).toBe(true)
  expect(minted.origin).toBe("http://localhost:3000")
  issuedOrg = randomUUID()
  oauth.forget(policyGrant.refresh)
  await expect(oauth.policy(policyGrant, signal)).rejects.toThrow(/grant binding/)
  issuedOrg = undefined
  await expect(oauth.policy(policyGrant, signal)).rejects.toThrow(/grant binding/)
})

test("a 600s policy mint re-mints when under 30s remain instead of at the 1s cliff", async () => {
  const start = Date.now()
  setSystemTime(start)
  try {
    let mints = 0
    const oauth = client(
      "development",
      transport(async () => {
        mints++
        return scopedTokens({
          scope: "kilo-api:permission-policy.read",
          audience: "kilo-api",
          sid: policySid,
          org: orgId,
        })
      }),
    )
    await oauth.policyToken(policyGrant, signal)
    await oauth.policyToken(policyGrant, signal)
    expect(mints).toBe(1)
    setSystemTime(start + 571_000)
    await oauth.policyToken(policyGrant, signal)
    expect(mints).toBe(2)
  } finally {
    setSystemTime()
  }
})

test("a 600s gateway mint keeps its 1s reuse cutoff instead of forcing an early refresh at 20s remaining", async () => {
  const start = Date.now()
  setSystemTime(start)
  try {
    let mints = 0
    const oauth = client(
      "development",
      transport(async (request) => {
        if (request.url === issuer + "/token") {
          mints++
          if (mints > 1) return Response.json({ error: "temporarily_unavailable" }, { status: 503 })
          return scopedTokens({ scope: "kilo-gateway:inference", audience: "kilo-gateway" })
        }
        return Response.json({ data: [{ id: "model-a" }] })
      }),
    )
    expect(await oauth.models(grant, signal)).toEqual(["model-a"])
    expect(mints).toBe(1)
    setSystemTime(start + 580_000)
    expect(await oauth.models(grant, signal)).toEqual(["model-a"])
    expect(mints).toBe(1)
  } finally {
    setSystemTime()
  }
})

test("a personal mint rejects an org-scoped token", async () => {
  const oauth = client(
    "development",
    transport(() => scopedTokens({ scope, audience: "kilo-api", org: orgId })),
  )
  await expect(oauth.profile(grant, signal)).rejects.toThrow(/grant binding/)
})

test("auto-routing tokens use the API audience for read and the worker audience for decide", async () => {
  const seen: string[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      const fields = new URLSearchParams(await request.text())
      const requested = fields.get("scope") ?? ""
      seen.push(requested + " " + fields.get("resource"))
      return scopedTokens({
        scope: requested,
        audience: requested.startsWith("auto-routing:") ? "auto-routing" : "kilo-api",
      })
    }),
  )
  expect((await oauth.autoRoutingToken(grant, "read", signal)).access.startsWith("eyJ9.")).toBe(true)
  expect((await oauth.autoRoutingToken(grant, "decide", signal)).access.startsWith("eyJ9.")).toBe(true)
  expect(seen).toEqual([
    "kilo-api:auto-routing.read urn:kilo:service:kilo-api",
    "auto-routing:custom-router.decide urn:kilo:service:auto-routing",
  ])
})

test("auto-routing fetch routes API and worker destinations and refuses foreign ones", async () => {
  const destinations: string[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const requested = new URLSearchParams(await request.text()).get("scope") ?? ""
        return scopedTokens({
          scope: requested,
          audience: requested.startsWith("auto-routing:") ? "auto-routing" : "kilo-api",
        })
      }
      destinations.push(request.method + " " + request.url)
      expect(request.headers.get("Authorization")?.startsWith("Bearer eyJ9.")).toBe(true)
      return Response.json({ ok: true })
    }),
  )
  const check = () => {}
  await expect(
    oauth.autoRouting(grant, "https://foreign.invalid/api/auto-routing/custom-routers", {}, signal, check),
  ).rejects.toThrow(/unexpected destination/)
  expect(
    await (
      await oauth.autoRouting(grant, "http://localhost:3000/api/auto-routing/custom-routers", {}, signal, check)
    ).json(),
  ).toEqual({ ok: true })
  expect(
    await (await oauth.autoRouting(grant, "http://localhost:8810/v1/decide", { method: "POST" }, signal, check)).json(),
  ).toEqual({ ok: true })
  expect(destinations).toEqual([
    "GET http://localhost:3000/api/auto-routing/custom-routers",
    "POST http://localhost:8810/v1/decide",
  ])
})

test("client context parses an available profile and a lock conflict", async () => {
  let conflict = false
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") return tokens(undefined, { jti: randomUUID() })
      expect(request.url).toBe("http://localhost:3000/api/profile?client_context=v1")
      if (conflict)
        return Response.json(
          { code: "ORGANIZATION_LOCK_CONFLICT", organizations: [{ id: orgId, name: "Fixture Org" }] },
          { status: 409 },
        )
      return Response.json({
        user: { id: sub, email: "fixture@example.invalid", name: "Fixture" },
        organizations: [{ id: orgId, name: "Fixture Org", role: "member" }],
        selectedOrganizationId: null,
        hasPersonalAccount: true,
        clientContext: {
          status: "available",
          organizations: [{ id: orgId, managed: true }],
          lockedOrganizationId: null,
        },
      })
    }),
  )
  const available = await oauth.clientContext(grant, signal, true)
  expect(available.state).toEqual({
    status: "available",
    organizations: [{ id: orgId, managed: true }],
    lockedOrganizationId: null,
    hasPersonalAccount: true,
  })
  expect(available.account).toBe(sub)
  expect(available.profile?.organizations).toEqual([{ id: orgId, name: "Fixture Org", role: "member" }])
  conflict = true
  const blocked = await oauth.organizations(grant, signal, true)
  expect(blocked.state.status).toBe("conflict")
})

test("acquirePolicy authorizes the org over loopback PKCE and journals through receive", async () => {
  const auth = Promise.withResolvers<URL>()
  let issuedOrg = orgId
  const oauth = client(
    "development",
    transport(async (request) => {
      expect(request.url).toBe(issuer + "/token")
      const body = new URLSearchParams(await request.text())
      expect(body.get("scope")).toBe("kilo-api:permission-policy.read")
      expect(body.get("code")).toBe("policy_code")
      return scopedTokens({
        scope: "kilo-api:permission-policy.read",
        audience: "kilo-api",
        sid: policySid,
        org: issuedOrg,
        refresh: policyGrant.refresh,
      })
    }),
  )
  const received: { policy: PolicyGrant; authorized: boolean }[] = []
  const session = oauth.acquirePolicy(
    orgId,
    grant,
    () => {},
    async (url) => {
      auth.resolve(new URL(url))
    },
    signal,
    async (policy, authorized) => {
      received.push({ policy, authorized })
    },
  )
  const authorize = await auth.promise
  expect(authorize.searchParams.get("org")).toBe(orgId)
  expect(authorize.searchParams.get("scope")).toBe("kilo-api:permission-policy.read kilo-api:profile.read kilo-api:organizations.read")
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "")
  callback.searchParams.set("code", "policy_code")
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
  callback.searchParams.set("iss", issuer)
  expect((await fetch(callback)).status).toBe(200)
  expect(await session).toEqual(policyGrant)
  expect(received).toEqual([{ policy: policyGrant, authorized: true }])

  issuedOrg = randomUUID()
  const denied = Promise.withResolvers<URL>()
  const refused = oauth.acquirePolicy(
    orgId,
    grant,
    () => {},
    async (url) => {
      denied.resolve(new URL(url))
    },
    signal,
    async (policy, authorized) => {
      received.push({ policy, authorized })
    },
  )
  // Attach a handler before driving the callback, so the prompt refusal is never unhandled.
  void refused.catch(() => {})
  const second = await denied.promise
  const retry = new URL(second.searchParams.get("redirect_uri") ?? "")
  retry.searchParams.set("code", "policy_code")
  retry.searchParams.set("state", second.searchParams.get("state") ?? "")
  retry.searchParams.set("iss", issuer)
  expect((await fetch(retry)).status).toBe(200)
  await expect(refused).rejects.toThrow(/did not authorize the selected organization/)
  expect(received.at(-1)?.authorized).toBe(false)
})

test("a loopback refusal for an organization keeps its blocked reason", async () => {
  const auth = Promise.withResolvers<URL>()
  const oauth = client("development", transport(async () => new Response(null, { status: 500 })))
  const refused = oauth.acquirePolicy(
    orgId,
    grant,
    () => {},
    async (url) => {
      auth.resolve(new URL(url))
    },
    signal,
    async () => {},
  )
  void refused.catch(() => {})
  const authorize = await auth.promise
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "")
  callback.searchParams.set("error", "access_denied")
  callback.searchParams.set("error_description", "the account cannot authorize")
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
  callback.searchParams.set("iss", issuer)
  expect((await fetch(callback)).status).toBe(200)
  const error = await refused.catch((value: unknown) => value)
  expect(error).toMatchObject({ reason: "organization_access_blocked" })
  expect(error instanceof Error ? error.message : "").toMatch(
    /could not authorize this account for the selected organization/,
  )
})

test("acquirePolicy lets an already-dispatched /token exchange finish on cancel so receive can journal and revoke it", async () => {
  const auth = Promise.withResolvers<URL>()
  const tokenStarted = Promise.withResolvers<void>()
  const finishToken = Promise.withResolvers<void>()
  const cancel = new AbortController()
  const oauth = client(
    "development",
    transport(async (request) => {
      expect(request.url).toBe(issuer + "/token")
      tokenStarted.resolve()
      await finishToken.promise
      expect(request.signal.aborted).toBe(false)
      return scopedTokens({
        scope: "kilo-api:permission-policy.read",
        audience: "kilo-api",
        sid: policySid,
        org: orgId,
        refresh: policyGrant.refresh,
      })
    }),
  )
  const received: PolicyGrant[] = []
  const session = oauth.acquirePolicy(
    orgId,
    grant,
    () => {},
    async (url) => {
      auth.resolve(new URL(url))
    },
    cancel.signal,
    async (policy) => {
      received.push(policy)
      cancel.signal.throwIfAborted()
    },
  )
  void session.catch(() => {})
  const authorize = await auth.promise
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "")
  callback.searchParams.set("code", "policy_code")
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
  callback.searchParams.set("iss", issuer)
  expect((await fetch(callback)).status).toBe(200)
  await tokenStarted.promise
  // User cancels after /token has already been dispatched: the exchange completes and hands the grant to receive.
  cancel.abort()
  finishToken.resolve()
  await expect(session).rejects.toThrow()
  expect(received).toEqual([policyGrant])
})

test("balance with a silent org policy mints an org-scoped profile token and reads the org balance", async () => {
  const silent: PolicyGrant = { ...grant, org: orgId }
  let mints = 0
  const receivers: string[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        mints++
        const fields = new URLSearchParams(await request.text())
        expect(fields.get("grant_type")).toBe("refresh_token")
        expect(fields.get("scope")).toBe(scope)
        expect(fields.get("resource")).toBe("urn:kilo:service:kilo-api")
        proof(request)
        if (fields.get("org")) {
          expect(fields.get("refresh_token")).toBe(grant.refresh)
          expect(fields.get("org")).toBe(orgId)
          return scopedTokens({ scope, audience: "kilo-api", org: orgId })
        }
        expect(fields.get("refresh_token")).toBe(grant.refresh)
        return tokens()
      }
      receivers.push(request.url)
      expect(request.headers.get("X-KILOCODE-ORGANIZATIONID")).toBeNull()
      expect(request.headers.get("Authorization")?.startsWith("Bearer eyJ9.")).toBe(true)
      return Response.json(
        request.url.includes("organizationId=")
          ? { balance: 42, isDepleted: false }
          : { balance: 7, isDepleted: false },
      )
    }),
  )
  const orgURL = "http://localhost:3000/api/profile/balance?organizationId=" + encodeURIComponent(orgId)
  expect(await oauth.balance(grant, signal, undefined, silent)).toEqual({
    balance: 42,
    isDepleted: false,
    scope: "organization",
  })
  expect(await oauth.balance(grant, signal, undefined, silent)).toEqual({
    balance: 42,
    isDepleted: false,
    scope: "organization",
  })
  expect(mints).toBe(1)
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 7, isDepleted: false, scope: "personal" })
  expect(mints).toBe(2)
  expect(receivers).toEqual([orgURL, orgURL, "http://localhost:3000/api/profile/balance"])
})

test.each(["primary", "interactive"])("local session policy uses the %s grant's member receiver", async (mode) => {
  const interactive = mode === "interactive"
  const selected = interactive ? policyGrant : { ...grant, org: orgId }
  let settings: unknown = { localSessionSync: "deny" }
  let id = orgId
  let status = 200
  let mints = 0
  const oauth = client("development", transport(async (request) => {
    if (request.url === issuer + "/token") {
      mints++
      const fields = new URLSearchParams(await request.text())
      expect(fields.get("refresh_token")).toBe(selected.refresh)
      expect(fields.get("org")).toBeNull()
      expect(fields.get("scope")).toBe("kilo-api:organizations.read")
      expect(fields.get("resource")).toBe("urn:kilo:service:kilo-api")
      return scopedTokens({
        scope: "kilo-api:organizations.read",
        audience: "kilo-api",
        sid: selected.sid,
        org: interactive ? orgId : undefined,
      })
    }
    const url = new URL(request.url)
    expect(url.origin).toBe("http://localhost:3000")
    expect(url.pathname).toBe(interactive ? `/api/organizations/${orgId}` : "/api/trpc/organizations.withMembers")
    expect(url.searchParams.get("input")).toBe(interactive ? null : JSON.stringify({ organizationId: orgId }))
    expect(request.method).toBe("GET")
    expect(request.redirect).toBe("error")
    expect(request.headers.get("authorization")).toStartWith("Bearer eyJ")
    expect(request.headers.get("X-KILOCODE-ORGANIZATIONID")).toBeNull()
    const organization = { id, name: "Fixture", settings, members: ["private"] }
    return Response.json(interactive ? organization : { result: { data: organization } }, { status })
  }))
  const read = () => oauth.sessionSyncPolicy(grant, selected, signal, async () => {})
  const scope = { organizationID: orgId, organizationName: "Fixture" }
  expect(await read()).toEqual({ ...scope, denied: true })
  settings = { localSessionSync: "allow" }
  expect(await read()).toEqual({ ...scope, denied: false })
  settings = {}
  expect(await read()).toEqual({ ...scope, denied: false })
  settings = { localSessionSync: false }
  await expect(read()).rejects.toThrow("Invalid response from Kilo")
  settings = { localSessionSync: "deny" }
  id = randomUUID()
  expect(await read()).toBeNull()
  id = orgId
  expect(mints).toBe(1)
  for (const refusal of [401, 403]) {
    const before = mints
    status = refusal
    expect(await read()).toBeNull()
    expect(mints).toBe(before)
    status = 200
    expect(await read()).toEqual({ ...scope, denied: true })
    expect(mints).toBe(before + 1)
  }
})

test("policy read cannot reuse another scope, wrong org binding or an unconsented grant", async () => {
  const silent = { ...grant, org: orgId }
  for (const response of [
    () => tokens(),
    () => scopedTokens({ scope: "kilo-api:organizations.read", audience: "kilo-api", org: orgId }),
    () => failure("invalid_scope", 400),
  ]) {
    const requests: string[] = []
    const oauth = client("development", transport((request) => {
      requests.push(request.url)
      return response()
    }))
    await expect(oauth.sessionSyncPolicy(grant, silent, signal, async () => {})).rejects.toThrow()
    expect(requests).toEqual([issuer + "/token"])
  }
})

test("balance with an interactive org policy mints profile.read from the policy refresh without org", async () => {
  const receivers: string[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        expect(fields.get("refresh_token")).toBe(policyGrant.refresh)
        expect(fields.get("org")).toBeNull()
        expect(fields.get("scope")).toBe(scope)
        proof(request)
        return scopedTokens({ scope, audience: "kilo-api", sid: policySid, org: orgId })
      }
      receivers.push(request.url)
      expect(request.headers.get("X-KILOCODE-ORGANIZATIONID")).toBeNull()
      return Response.json({ balance: 3, isDepleted: false })
    }),
  )
  expect(await oauth.balance(grant, signal, undefined, policyGrant)).toEqual({
    balance: 3,
    isDepleted: false,
    scope: "organization",
  })
  expect(receivers).toEqual([
    "http://localhost:3000/api/profile/balance?organizationId=" + encodeURIComponent(orgId),
  ])
})

test("balance falls back to the personal read when the org mint is refused invalid_scope", async () => {
  const silent: PolicyGrant = { ...grant, org: orgId }
  let orgMints = 0
  let personalMints = 0
  const receivers: string[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        if (fields.get("org")) {
          orgMints++
          return failure("invalid_scope", 400)
        }
        personalMints++
        proof(request)
        return tokens()
      }
      receivers.push(request.url)
      expect(request.url).toBe("http://localhost:3000/api/profile/balance")
      return Response.json({ balance: 5, isDepleted: false })
    }),
  )
  expect(await oauth.balance(grant, signal, undefined, silent)).toEqual({
    balance: 5,
    isDepleted: false,
    scope: "personal",
  })
  expect(await oauth.balance(grant, signal, undefined, silent)).toEqual({
    balance: 5,
    isDepleted: false,
    scope: "personal",
  })
  expect(orgMints).toBe(2)
  expect(personalMints).toBe(1)
  expect(receivers).toHaveLength(2)
})

test("balance falls back to the personal read when the org receiver refuses org_mismatch and evicts the org token", async () => {
  const silent: PolicyGrant = { ...grant, org: orgId }
  let orgMints = 0
  const receivers: string[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        proof(request)
        if (fields.get("org")) {
          orgMints++
          return scopedTokens({ scope, audience: "kilo-api", org: orgId })
        }
        return tokens()
      }
      receivers.push(request.url)
      if (request.url.includes("organizationId="))
        return Response.json({ error: "org_mismatch" }, { status: 403 })
      return Response.json({ balance: 11, isDepleted: false })
    }),
  )
  expect(await oauth.balance(grant, signal, undefined, silent)).toEqual({
    balance: 11,
    isDepleted: false,
    scope: "personal",
  })
  expect(await oauth.balance(grant, signal, undefined, silent)).toEqual({
    balance: 11,
    isDepleted: false,
    scope: "personal",
  })
  expect(orgMints).toBe(2)
  expect(receivers).toEqual([
    "http://localhost:3000/api/profile/balance?organizationId=" + encodeURIComponent(orgId),
    "http://localhost:3000/api/profile/balance",
    "http://localhost:3000/api/profile/balance?organizationId=" + encodeURIComponent(orgId),
    "http://localhost:3000/api/profile/balance",
  ])
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 11, isDepleted: false, scope: "personal" })
})

test("org-balance invalid_grant preserves the warm primary mint cache and org 500 does not substitute personal", async () => {
  const silent: PolicyGrant = { ...grant, org: orgId }
  let personalMints = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        if (fields.get("org")) return failure("invalid_grant", 400)
        personalMints++
        return tokens()
      }
      return Response.json({ balance: 9, isDepleted: false })
    }),
  )
  // Warm the personal balance token first.
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 9, isDepleted: false, scope: "personal" })
  expect(personalMints).toBe(1)
  // An org-scoped invalid_grant falls back and reuses the warm primary token instead of flushing it.
  expect(await oauth.balance(grant, signal, undefined, silent)).toEqual({
    balance: 9,
    isDepleted: false,
    scope: "personal",
  })
  expect(personalMints).toBe(1)

  // HTTP 500 from the org balance endpoint fails instead of substituting personal balance.
  const failing = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        return fields.get("org") ? scopedTokens({ scope, audience: "kilo-api", org: orgId }) : tokens()
      }
      if (request.url.includes("organizationId=")) return new Response("boom", { status: 500 })
      return Response.json({ balance: 9, isDepleted: false })
    }),
  )
  await expect(failing.balance(grant, signal, undefined, silent)).rejects.toThrow(/HTTP 500/)
})

test("policy({ fresh: true }) bypasses the cached bearer without aborting an in-flight mint", async () => {
  let calls = 0
  const secondStarted = Promise.withResolvers<void>()
  const finishSecond = Promise.withResolvers<void>()
  const oauth = client(
    "development",
    transport(async (request) => {
      expect(request.url).toBe(issuer + "/token")
      const n = ++calls
      if (n === 2) {
        secondStarted.resolve()
        await finishSecond.promise
        expect(request.signal.aborted).toBe(false)
      }
      return scopedTokens({
        scope: "kilo-api:permission-policy.read",
        audience: "kilo-api",
        sid: policySid,
        org: orgId,
      })
    }),
  )
  // Warm the in-memory bearer cache; ordinary policy() reuses it, while fresh: true hits /token live.
  await oauth.policy(policyGrant, signal)
  await oauth.policy(policyGrant, signal)
  expect(calls).toBe(1)

  const freshMint = oauth.policy(policyGrant, signal, { fresh: true })
  await secondStarted.promise
  // A concurrent caller shares the in-flight mint without either call aborting the other.
  const joined = oauth.policy(policyGrant, signal, { fresh: true })
  finishSecond.resolve()
  const [first, second] = await Promise.all([freshMint, joined])
  expect(calls).toBe(2)
  expect(first.access).toBe(second.access)
})

test("policy mint maps 401/invalid_scope to denied while still evicting 401 invalid_grant", async () => {
  let mode: "401" | "invalid_scope" | "401_invalid_grant" | "ok" = "ok"
  let hits = 0
  const oauth = client(
    "development",
    transport(async () => {
      hits++
      if (mode === "401") return new Response("unauthorized", { status: 401 })
      if (mode === "invalid_scope") return failure("invalid_scope", 400)
      if (mode === "401_invalid_grant") return failure("invalid_grant", 401)
      return scopedTokens({
        scope: "kilo-api:permission-policy.read",
        audience: "kilo-api",
        sid: policySid,
        org: orgId,
      })
    }),
  )
  // Warm cache first so we can verify 401 + invalid_grant evicts it.
  await oauth.policy(policyGrant, signal)
  mode = "401"
  await rejects(oauth.policy(policyGrant, signal, { fresh: true }), /denied organization policy access/)
  mode = "invalid_scope"
  await rejects(oauth.policy(policyGrant, signal, { fresh: true }), /denied organization policy access/)
  mode = "401_invalid_grant"
  await rejects(oauth.policy(policyGrant, signal, { fresh: true }), /sign-in is inactive/)
  // Cache was evicted by 401 + invalid_grant, so a non-fresh policy() call hits /token again instead of serving the evicted bearer.
  const before = hits
  mode = "401"
  await rejects(oauth.policy(policyGrant, signal), /denied organization policy access/)
  expect(hits).toBe(before + 1)
})

test("device polling retries after a TransportError network failure and succeeds", async () => {
  let polls = 0
  const waits: number[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url.endsWith("/device_authorization")) return device()
      if (++polls === 1) throw new TypeError("connection reset")
      return tokens(grant.refresh)
    }),
    async (ms) => {
      waits.push(ms)
    },
  )
  expect(
    await oauth.acquire(
      "device",
      key,
      () => {},
      async () => {},
      signal,
    ),
  ).toEqual(grant)
  expect(polls).toBe(2)
  expect(waits).toEqual([1000, 2000])
})
