import { expect, spyOn, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto"
import { HEADER_ORGANIZATIONID } from "@kilocode/kilo-gateway"
import { generateText } from "ai"
import { z } from "zod"
import {
  HostedOrganizationRepositoryScope,
  HostedScopes,
  client,
  managedEventServiceBase,
  type Display,
  type PolicyGrant,
} from "../../src/kilocode/account/uts"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileCredentials } from "../../src/kilocode/account/file"
import { localAccount, type LocalAccount } from "../../src/kilocode/account/local"
import { managedAccount, serveAccount } from "../../src/kilocode/account/serve"
import { accountStoreVersion, withAccountStore } from "../../src/kilocode/account/store"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import * as ManagedInference from "@/kilocode/provider/managed-inference"
import {
  gatewayBase,
  invalidateCatalog,
  languageModel,
  readCatalog,
  recordModel,
  type ManagedCatalog,
} from "@/kilocode/provider/uts-gateway"
import { ModelsDev } from "@/provider/models"
import { Provider } from "@/provider/provider"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { resolve } from "@/kilocode/permission/managed-context"
import { Effect } from "effect"
import { TestConfig } from "../fixture/config"
import { createSessionIngestWriter } from "@/kilo-sessions/session-ingest-writer"

const issuer = "http://localhost:8800"
const scope = "kilo-api:profile.read"
const gatewayScope = "kilo-gateway:inference"
const liveScope = "session-ingest:live.connect"
const policyScope = "kilo-api:permission-policy.read"
const ingestScope = "session-ingest:sessions.write"
const eventScope = "event-service:events.subscribe"
const sessionReadScope = "kilo-api:cloud-agent.sessions.read"
const sub = "synthetic-subject"
const sid = randomUUID()
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "der" })
  .toString("base64url")
const refreshOf = (id: string) =>
  "kilo_rt_" + Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
const grant = { sid, sub, key, refresh: refreshOf(sid) }
const signal = new AbortController().signal

function tokens(refresh?: string, extra: Record<string, unknown> = {}, audience = "kilo-api") {
  const tokenScope =
    extra.scope ??
    (audience === "session-ingest"
      ? ingestScope
      : audience === "kilo-gateway"
        ? gatewayScope
        : audience === "event-service"
          ? eventScope
          : scope)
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

function transport(fn: (request: Request) => Response | Promise<Response>) {
  return async (url: string, init: RequestInit) => fn(new Request(url, init))
}

function introspection(scopes: string[]) {
  return Response.json({
    active: true,
    token_type: "refresh_token",
    iss: issuer,
    client_id: "kilo-cli",
    sub,
    sid,
    scope: scopes.join(" "),
    exp: Math.floor(Date.now() / 1000) + 600,
  })
}

test("an older grant never probes missing scopes and still supports its gateway and silent policy mints", async () => {
  const org = randomUUID()
  const mints: string[] = []
  const oauth = client("development", transport(async (request) => {
    const path = new URL(request.url).pathname
    if (path === "/introspect") return introspection([scope, gatewayScope, `${sessionReadScope}.other`])
    if (path === "/api/v1/models") return Response.json({ data: [] })
    const form = await request.formData()
    const requested = String(form.get("scope"))
    mints.push(requested)
    if (requested === gatewayScope) return tokens(undefined, {}, "kilo-gateway")
    if (requested === policyScope && form.get("org") === org) return tokens(undefined, { scope: policyScope, org })
    return failure("invalid_scope")
  }))
  expect(await oauth.status(grant, signal)).toBe(true)
  for (let i = 0; i < 2; i++) {
    await expect(oauth.sessionRead(grant, undefined, { procedure: "cliSessionsV2.list", input: {} }, signal, () => {}))
      .rejects.toMatchObject({ reason: "reconnect_required" })
    await expect(oauth.hostedCredential(grant, undefined, HostedScopes.read, signal))
      .rejects.toMatchObject({ reason: "reconnect_required" })
    await expect(oauth.ingestCredential(grant, signal)).rejects.toThrow("reconnect session sync")
    await expect(oauth.liveConnectCredential(grant, signal)).rejects.toMatchObject({ reason: "reconnect_required" })
    await expect(oauth.registerRelaySession(grant, { sessionId: "ses_fixture" }, signal, () => {}))
      .rejects.toMatchObject({ reason: "reconnect_required" })
    await expect(oauth.autoRouting(grant, "http://localhost:3000/api/auto-routing/custom-routers", {}, signal, () => {}))
      .rejects.toMatchObject({ reason: "reconnect_required" })
    expect(await oauth.exa(grant, undefined, "{}", signal, () => {})).toBeUndefined()
  }
  expect(await oauth.silentPolicy(org, grant, signal)).toEqual({ ...grant, org })
  const gateway = await oauth.gateway(grant, "http://localhost:3010/api/v1/models", {}, signal, () => {})
  expect(await gateway.json()).toEqual({ data: [] })
  expect(mints).toEqual([policyScope, gatewayScope])
})

test("only definitive scope refusals latch, including non-cacheable tickets, until the grant changes", async () => {
  const base = managedEventServiceBase("development")
  if (!base) throw new Error("No development event endpoint")
  let requests = 0
  const oauth = client("development", transport((request) => {
    if (request.url === base + "/connect-ticket") return Response.json({ ticket: "accepted" })
    requests++
    if (requests === 1) return failure("temporarily_unavailable", 503)
    if (requests === 2) return failure("invalid_scope")
    return tokens(undefined, {}, "event-service")
  }))
  await expect(oauth.eventTicket(grant, base, signal, () => {})).rejects.toMatchObject({ reason: "unavailable" })
  for (let i = 0; i < 2; i++)
    await expect(oauth.eventTicket({ ...grant }, base, signal, () => {})).rejects.toThrow("sessions you are viewing")
  expect(requests).toBe(2)
  const renewed = { ...grant, refresh: refreshOf(sid) }
  expect(await (await oauth.eventTicket(renewed, base, signal, () => {})).json()).toEqual({ ticket: "accepted" })
  expect(requests).toBe(3)
})

test("Exa requires a positive grant, pins the personal bearer and bills the managed organization", async () => {
  const exa = "kilo-api:exa.search"
  const org = randomUUID()
  const body = JSON.stringify({ query: "fixture" })
  let refused = true
  let mints = 0
  const receivers: Array<string | null> = []
  const oauth = client("development", async (url, init: BunFetchRequestInit) => {
    const request = new Request(url, init)
    if (url === issuer + "/introspect") return introspection([scope, exa])
    if (url === issuer + "/token") {
      const form = await request.formData()
      expect(form.get("scope")).toBe(exa)
      expect(form.get("resource")).toBe("urn:kilo:service:kilo-api")
      expect(form.has("org")).toBe(false)
      mints++
      if (refused) return failure("invalid_scope")
      return tokens(undefined, { scope: exa })
    }
    expect(url).toBe("http://localhost:3000/api/exa/search")
    expect(request.method).toBe("POST")
    expect(request.redirect).toBe("error")
    expect(init.verbose).toBe(false)
    expect(init.tls?.rejectUnauthorized).toBe(true)
    expect(await request.text()).toBe(body)
    const claims = JSON.parse(Buffer.from(request.headers.get("authorization")?.split(".").at(1) ?? "", "base64url").toString())
    expect(claims).toMatchObject({ scope: exa, aud: "kilo-api", sid, sub })
    receivers.push(request.headers.get(HEADER_ORGANIZATIONID))
    return Response.json({ results: [] })
  })
  expect(await oauth.exa(grant, undefined, body, signal, () => {})).toBeUndefined()
  expect(mints).toBe(0)
  expect(await oauth.status(grant, signal)).toBe(true)
  expect(await oauth.exa(grant, undefined, body, signal, () => {})).toBeUndefined()
  refused = false
  expect(await oauth.exa(grant, undefined, body, signal, () => {})).toBeUndefined()
  expect(mints).toBe(1)
  expect(await oauth.status(grant, signal)).toBe(true)
  for (const selected of [org, undefined]) {
    const response = await oauth.exa(grant, selected, body, signal, () => {})
    expect(await response?.json()).toEqual({ results: [] })
  }
  expect(mints).toBe(2)
  expect(receivers).toEqual([org, null])
})

test("keeps personal, shared organization and dedicated organization cloud session credentials separate", async () => {
  const orgA = randomUUID()
  const orgB = randomUUID()
  const orgC = randomUUID()
  const policySid = randomUUID()
  const policyRefresh = refreshOf(policySid)
  const mints: Array<string | null> = []
  const reads: Array<string | undefined> = []
  let refuse = false
  const oauth = client("development", transport(async (request) => {
    const url = new URL(request.url)
    if (url.pathname === "/token") {
      const form = await request.formData()
      expect(form.get("scope")).toBe(sessionReadScope)
      expect(form.get("resource")).toBe("urn:kilo:service:kilo-api")
      const org = form.get("org")
      expect(typeof org === "string" || org === null).toBe(true)
      mints.push(typeof org === "string" ? org : null)
      const dedicated = form.get("refresh_token") === policyRefresh
      return tokens(undefined, {
        scope: sessionReadScope,
        org: dedicated ? orgC : org ?? undefined,
        sid: dedicated ? policySid : sid,
      })
    }
    expect(url.origin).toBe(process.env.KILO_API_URL ? new URL(process.env.KILO_API_URL).origin : "http://localhost:3000")
    expect(url.pathname).toBe("/api/trpc/cliSessionsV2.list")
    expect(JSON.parse(url.searchParams.get("input") ?? "")).toEqual({ limit: 50 })
    expect(request.redirect).toBe("error")
    const claims = JSON.parse(Buffer.from(request.headers.get("authorization")?.split(".")[1] ?? "", "base64url").toString())
    reads.push(claims.org)
    return refuse ? new Response(null, { status: 403 }) : Response.json({})
  }))
  const read = (policy?: typeof grant & { org: string }) =>
    oauth.sessionRead(grant, policy, { procedure: "cliSessionsV2.list", input: { limit: 50 } }, signal, () => {})
  await read()
  await read({ ...grant, org: orgA })
  await read({ ...grant, org: orgB })
  await read({ ...grant, org: orgA })
  await read()
  await read({ ...grant, org: orgC, refresh: policyRefresh, sid: policySid })
  expect(mints).toEqual([null, orgA, orgB, null])
  expect(reads).toEqual([undefined, orgA, orgB, orgA, undefined, orgC])
  refuse = true
  expect((await read({ ...grant, org: orgA })).status).toBe(403)
  refuse = false
  await read({ ...grant, org: orgA })
  await read()
  expect(mints).toEqual([null, orgA, orgB, null, orgA])
})

test("rejects old or incorrectly bound cloud session grants without dispatching to the receiver", async () => {
  const org = randomUUID()
  const policySid = randomUUID()
  const policy = { ...grant, org, sid: policySid, refresh: refreshOf(policySid) }
  let outcome: "invalid_scope" | "invalid_grant" | "interaction_required" | "wrong_org" = "invalid_scope"
  let reads = 0
  let requests = 0
  const oauth = client("development", transport((request) => {
    if (new URL(request.url).pathname !== "/token") {
      reads++
      return Response.json({})
    }
    requests++
    if (outcome === "wrong_org") return tokens(undefined, { scope: sessionReadScope, sid: policySid })
    return Response.json({ error: outcome }, { status: 400 })
  }))
  const run = (selected?: typeof policy) =>
    oauth.sessionRead(grant, selected, { procedure: "cliSessionsV2.list", input: {} }, signal, () => {})
  await expect(run()).rejects.toMatchObject({ reason: "reconnect_required" })
  await expect(run(policy)).rejects.toMatchObject({
    reason: "reconnect_required",
    message: "Authorize the selected organization again to read cloud sessions.",
  })
  await expect(run()).rejects.toMatchObject({ reason: "reconnect_required" })
  await expect(run(policy)).rejects.toMatchObject({ reason: "reconnect_required" })
  expect(requests).toBe(2)
  oauth.forget()
  outcome = "invalid_grant"
  await expect(run(policy)).rejects.toMatchObject({
    reason: "reconnect_required",
    message: "Authorize the selected organization again to read cloud sessions.",
  })
  await expect(run()).rejects.toMatchObject({ reason: "inactive" })
  outcome = "interaction_required"
  await expect(run(policy)).rejects.toMatchObject({ reason: "organization_access_blocked" })
  outcome = "wrong_org"
  await expect(run(policy)).rejects.toThrow("Unexpected Kilo grant binding")
  expect(reads).toBe(0)
})

test("mints fresh hosted credentials from personal, shared, and dedicated organization grants", async () => {
  const shared = randomUUID()
  const dedicated = randomUUID()
  const policySid = randomUUID()
  const policyRefresh = refreshOf(policySid)
  const forms: Array<{ refresh: string; scope: string; resource: string; org: string | null }> = []
  let attempt = 0
  let failure: "interaction_required" | "invalid_grant" | "invalid_scope" | "wrong_org" | undefined
  const oauth = client(
    "development",
    transport(async (request) => {
      const form = new URLSearchParams(await request.text())
      const binding = form.get("org")
      forms.push({
        refresh: form.get("refresh_token") ?? "",
        scope: form.get("scope") ?? "",
        resource: form.get("resource") ?? "",
        org: binding,
      })
      if (failure === "invalid_grant" || failure === "invalid_scope" || failure === "interaction_required") {
        return Response.json({ error: failure }, { status: 400 })
      }
      const dedicatedGrant = form.get("refresh_token") === policyRefresh
      return tokens(
        undefined,
        {
          scope: form.get("scope"),
          jti: String(++attempt),
          ...(binding || dedicatedGrant
            ? { org: failure === "wrong_org" ? randomUUID() : dedicatedGrant ? dedicated : binding }
            : {}),
          ...(dedicatedGrant ? { sid: policySid } : {}),
        },
        form.get("resource")?.endsWith(":kilo-api") ? "kilo-api" : "cloud-agent-next",
      )
    }),
  )
  const sharedPolicy = { ...grant, org: shared }
  const dedicatedPolicy = { ...grant, org: dedicated, sid: policySid, refresh: policyRefresh }

  const personal = await oauth.hostedCredential(grant, undefined, HostedScopes.read, signal)
  const first = await oauth.hostedCredential(grant, sharedPolicy, HostedScopes.read, signal)
  const second = await oauth.hostedCredential(grant, sharedPolicy, HostedScopes.read, signal)
  const org = await oauth.hostedCredential(grant, dedicatedPolicy, HostedScopes.write, signal)
  await oauth.hostedCredential(grant, sharedPolicy, HostedOrganizationRepositoryScope, signal)

  expect(new Set([personal, first, second, org]).size).toBe(4)
  expect(forms).toEqual([
    {
      refresh: grant.refresh,
      scope: HostedScopes.read,
      resource: "urn:kilo:service:cloud-agent-next",
      org: null,
    },
    {
      refresh: grant.refresh,
      scope: HostedScopes.read,
      resource: "urn:kilo:service:cloud-agent-next",
      org: shared,
    },
    {
      refresh: grant.refresh,
      scope: HostedScopes.read,
      resource: "urn:kilo:service:cloud-agent-next",
      org: shared,
    },
    {
      refresh: policyRefresh,
      scope: HostedScopes.write,
      resource: "urn:kilo:service:cloud-agent-next",
      org: null,
    },
    {
      refresh: grant.refresh,
      scope: HostedOrganizationRepositoryScope,
      resource: "urn:kilo:service:kilo-api",
      org: shared,
    },
  ])

  failure = "wrong_org"
  await expect(oauth.hostedCredential(grant, sharedPolicy, HostedScopes.delete, signal)).rejects.toMatchObject({
    reason: "account_mismatch",
  })
  failure = "invalid_scope"
  await expect(oauth.hostedCredential(grant, sharedPolicy, HostedScopes.delete, signal)).rejects.toMatchObject({
    reason: "reconnect_required",
    message: "Authorize the selected organization again to use hosted sessions",
  })
  failure = "interaction_required"
  await expect(oauth.hostedCredential(grant, sharedPolicy, HostedScopes.delete, signal)).rejects.toMatchObject({
    reason: "reconnect_required",
  })
  await expect(oauth.hostedCredential(grant, { ...grant, org: randomUUID() }, HostedScopes.delete, signal))
    .rejects.toMatchObject({ reason: "organization_access_blocked" })
  oauth.forget(grant.sid)
  await expect(oauth.hostedCredential(grant, sharedPolicy, HostedScopes.delete, signal)).rejects.toMatchObject({
    reason: "organization_access_blocked",
    message: "Authorize the selected organization to use hosted sessions",
  })
  failure = "invalid_grant"
  await expect(oauth.hostedCredential(grant, dedicatedPolicy, HostedScopes.delete, signal)).rejects.toMatchObject({
    reason: "reconnect_required",
    message: "Authorize the selected organization again to use hosted sessions",
  })
  await expect(oauth.hostedCredential(grant, sharedPolicy, HostedScopes.delete, signal)).rejects.toMatchObject({
    reason: "inactive",
  })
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
  const payload = z
    .object({ htu: z.string(), htm: z.literal("POST"), jti: z.string().uuid(), nonce: z.string().optional() })
    .parse(decode(claims))
  expect(payload.htu).toBe(request.url)
  return {
    jti: payload.jti,
    nonce: payload.nonce,
    jkt: createHash("sha256").update(JSON.stringify(jwk)).digest("base64url"),
  }
}

function device(expiresIn = 60, interval = 1) {
  return Response.json({
    device_code: "device_code",
    user_code: "BCDF-GHJK",
    verification_uri: issuer + "/device",
    interval,
    expires_in: expiresIn,
  })
}

function failure(error: string, status = 400, retry = "0", description?: string) {
  return Response.json(description === undefined ? { error } : { error, error_description: description }, {
    status,
    headers: { "Retry-After": retry },
  })
}

const grantLimit = "too many grants; disconnect an existing sign-in and retry"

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
  expect(authorize.searchParams.get("scope")?.split(" ")).toEqual([
    scope,
    gatewayScope,
    eventScope,
    sessionReadScope,
    liveScope,
    ingestScope,
    ...Object.values(HostedScopes),
    "kilo-api:auto-routing.read",
    "kilo-api:auto-routing.write",
    "auto-routing:custom-router.decide",
    "auto-routing:custom-router.eval-plan",
    "auto-routing:custom-router.eval-case",
    "auto-routing:custom-router.eval-result",
  ])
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

test.each(["match", "wrong-organization", "wrong-subject"] as const)(
  "browser organization selection validates the issued binding: %s",
  async (binding) => {
    const org = randomUUID()
    const policySid = randomUUID()
    const policyRefresh = refreshOf(policySid)
    let challenge: URL | undefined
    let recorded: PolicyGrant | undefined
    const oauth = client("development", transport(async (request) => {
      const form = new URLSearchParams(await request.text())
      expect(request.url).toBe(issuer + "/token")
      expect(form.get("scope")).toBe(policyScope)
      expect(form.get("resource")).toBe("urn:kilo:service:kilo-api")
      const signed = proof(request)
      expect(signed.jkt).toBe(challenge?.searchParams.get("dpop_jkt") ?? "")
      if (form.get("grant_type") === "refresh_token") {
        expect(form.get("refresh_token") === policyRefresh).toBe(true)
        return tokens(undefined, { scope: policyScope, org, sid: policySid })
      }
      expect(form.get("grant_type")).toBe("authorization_code")
      const verifier = form.get("code_verifier") ?? ""
      expect(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge?.searchParams.get("code_challenge") ?? "")
      return tokens(policyRefresh, {
        scope: policyScope,
        org: binding === "wrong-organization" ? randomUUID() : org,
        sub: binding === "wrong-subject" ? "other-subject" : sub,
        sid: policySid,
      })
    }))

    const selected = oauth.acquirePolicy(
      org,
      grant,
      () => {},
      async (url) => {
        challenge = new URL(url)
        expect(challenge.searchParams.get("scope")).toBe(
          `${policyScope} ${scope} ${sessionReadScope} ${HostedScopes.read} ${HostedScopes.write} ${HostedScopes.delete}`,
        )
        expect(challenge.searchParams.get("org")).toBe(org)
        const callback = new URL(challenge.searchParams.get("redirect_uri") ?? "")
        callback.searchParams.set("code", "approved_code")
        callback.searchParams.set("state", challenge.searchParams.get("state") ?? "")
        callback.searchParams.set("iss", issuer)
        expect((await fetch(callback)).status).toBe(200)
      },
      signal,
      async (policy) => {
        recorded = policy
      },
    )
    if (binding !== "match") {
      await rejects(selected, { reason: binding === "wrong-subject" ? "account_mismatch" : "denied" })
      expect(recorded?.sid).toBe(policySid)
      return
    }
    const policy = await selected
    expect(policy.org).toBe(org)
    expect(policy.sid).toBe(policySid)
    expect((await oauth.policy(policy, signal)).expiresAt).toBeGreaterThan(Date.now())
    expect(recorded?.sid).toBe(policySid)
  },
)

test.each(["match", "wrong-organization", "wrong-subject"] as const)(
  "device organization selection validates the issued binding: %s",
  async (binding) => {
    const org = randomUUID()
    const policySid = randomUUID()
    const policyRefresh = refreshOf(policySid)
    const displayed: unknown[] = []
    let opened = false
    let recorded: { policy: PolicyGrant; authorized: boolean } | undefined
    const oauth = client(
      "development",
      transport(async (request) => {
        const form = new URLSearchParams(await request.text())
        if (request.url === issuer + "/device_authorization") {
          expect(form.get("client_id")).toBe("kilo-cli")
          expect(form.get("scope")).toBe(
            `${policyScope} ${scope} ${sessionReadScope} ${HostedScopes.read} ${HostedScopes.write} ${HostedScopes.delete}`,
          )
          expect(form.get("org")).toBe(org)
          return device()
        }
        expect(request.url).toBe(issuer + "/token")
        if (form.get("grant_type") === "refresh_token") {
          expect(form.get("refresh_token")).toBe(policyRefresh)
          expect(form.get("scope")).toBe(policyScope)
          return tokens(undefined, { scope: policyScope, org, sid: policySid })
        }
        expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code")
        expect(form.get("device_code")).toBe("device_code")
        expect(form.get("scope")).toBe(policyScope)
        expect(form.get("resource")).toBe("urn:kilo:service:kilo-api")
        proof(request)
        return tokens(policyRefresh, {
          scope: policyScope,
          org: binding === "wrong-organization" ? randomUUID() : org,
          sub: binding === "wrong-subject" ? "other-subject" : sub,
          sid: policySid,
        })
      }),
      async () => {},
    )
    const selected = oauth.acquirePolicy(
      org,
      grant,
      (challenge) => displayed.push(challenge),
      async () => {
        opened = true
      },
      signal,
      async (policy, authorized) => {
        recorded = { policy, authorized }
      },
      "device",
    )
    if (binding !== "match") {
      await rejects(selected, { reason: binding === "wrong-subject" ? "account_mismatch" : "denied" })
      expect(recorded?.policy.sid).toBe(policySid)
      expect(recorded?.authorized).toBe(false)
    } else {
      const policy = await selected
      expect(policy.org).toBe(org)
      expect(policy.sid).toBe(policySid)
      expect(recorded?.policy.sid).toBe(policySid)
      expect(recorded?.authorized).toBe(true)
      expect((await oauth.policy(policy, signal)).expiresAt).toBeGreaterThan(Date.now())
    }
    expect(opened).toBe(false)
    expect(displayed).toEqual([
      { kind: "device", url: issuer + "/device", code: "BCDF-GHJK", expiresAt: expect.any(Number) },
    ])
  },
)

test.each([
  { error: "access_denied", status: 400, retry: "0", reason: "denied" },
  { error: "expired_token", status: 400, retry: "0", reason: "expired" },
] as const)("device organization selection stops on $error", async ({ error, status, retry, reason }) => {
  const org = randomUUID()
  let polls = 0
  let received = false
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url === issuer + "/device_authorization") return device()
      polls++
      return failure(error, status, retry)
    }),
    async () => {},
  )
  const receive = async () => {
    received = true
  }
  await rejects(oauth.acquirePolicy(org, grant, () => {}, async () => {}, signal, receive, "device"), { reason })
  expect(polls).toBe(1)
  expect(received).toBe(false)
})

test("device organization selection reports the issuer's refusal reason", async () => {
  const org = randomUUID()
  let received = false
  const oauth = client(
    "development",
    transport((request) =>
      request.url === issuer + "/device_authorization" ? device() : failure("access_denied", 400, "0", grantLimit),
    ),
    async () => {},
  )
  const receive = async () => {
    received = true
  }
  await rejects(oauth.acquirePolicy(org, grant, () => {}, async () => {}, signal, receive, "device"), {
    reason: "denied",
    message: "Kilo device sign-in was refused: " + grantLimit,
  })
  expect(received).toBe(false)
})

test("browser organization selection reports an unavailable callback listener", async () => {
  const org = randomUUID()
  const requests: string[] = []
  const oauth = client(
    "development",
    transport((request) => {
      requests.push(request.url)
      return failure("temporarily_unavailable", 503)
    }),
    async () => {},
    async () => undefined,
  )
  await rejects(
    oauth.acquirePolicy(org, grant, () => {}, async () => {}, signal, async () => {}),
    /Kilo callback listener unavailable/,
  )
  expect(requests).toEqual([])
})

test("organization browser launch failure points at the organization device flow", async () => {
  const org = randomUUID()
  const requests: string[] = []
  const oauth = client(
    "development",
    transport((request) => {
      requests.push(request.url)
      return failure("temporarily_unavailable", 503)
    }),
  )
  const open = async () => {
    throw new Error("no browser handler")
  }
  await rejects(oauth.acquirePolicy(org, grant, () => {}, open, signal, async () => {}), {
    reason: "browser_unavailable",
    message: new RegExp("Could not open the browser; run account select-organization " + org + " --device instead"),
  })
  expect(requests).toEqual([])
})

/** Run with a desktop session (`desktop`) or over SSH, so `auto` organization selection picks its flow from them. */
async function withHost<T>(desktop: boolean, run: () => Promise<T>) {
  const names = ["DISPLAY", "WAYLAND_DISPLAY", "SSH_CONNECTION", "SSH_TTY"] as const
  const saved = names.map((name) => [name, process.env[name]] as const)
  for (const name of names) delete process.env[name]
  if (desktop) process.env.DISPLAY = ":0"
  else process.env.SSH_CONNECTION = "198.51.100.1 22 198.51.100.2 22"
  try {
    return await run()
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test.each([
  ["a desktop host whose browser cannot open", true],
  ["a host reached over SSH", false],
] as const)("auto organization selection approves by device code on %s", async (_label, desktop) => {
  const org = randomUUID()
  const policySid = randomUUID()
  const policyRefresh = refreshOf(policySid)
  const displayed: Parameters<Display>[0][] = []
  let opens = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      const form = new URLSearchParams(await request.text())
      if (request.url === issuer + "/device_authorization") {
        expect(form.get("org")).toBe(org)
        return Response.json({
          device_code: "device_code",
          user_code: "BCDF-GHJK",
          verification_uri: issuer + "/device",
          verification_uri_complete: issuer + "/device#user_code=BCDF-GHJK",
          interval: 1,
          expires_in: 60,
        })
      }
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code")
      return tokens(policyRefresh, { scope: policyScope, org, sid: policySid })
    }),
    async () => {},
  )
  const policy = await withHost(desktop, () =>
    oauth.acquirePolicy(
      org,
      grant,
      (challenge) => displayed.push(challenge),
      async () => {
        opens++
        throw new Error("no browser handler")
      },
      signal,
      async () => {},
      "auto",
    ),
  )
  expect(policy).toMatchObject({ org, sid: policySid })
  // A desktop tries its browser first; an SSH session never does.
  expect(opens).toBe(desktop ? 1 : 0)
  expect(displayed.at(-1)).toEqual({
    kind: "device",
    url: issuer + "/device",
    completeUrl: issuer + "/device#user_code=BCDF-GHJK",
    code: "BCDF-GHJK",
    expiresAt: expect.any(Number),
  })
  expect(displayed.some((challenge) => challenge.kind === "browser")).toBe(desktop)
})

test("browser launch failure is reported instead of starting an undisclosed device flow", async () => {
  const requests: string[] = []
  const oauth = client("development", transport((request) => {
    requests.push(request.url)
    return failure("temporarily_unavailable", 503)
  }))
  await rejects(
    oauth.acquire("browser", key, () => {}, async () => { throw new Error("no browser handler") }, signal),
    /Could not open the browser; run account login --device instead/,
  )
  expect(requests).toEqual([])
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
          gatewayScope,
          eventScope,
          sessionReadScope,
          liveScope,
          ingestScope,
          ...Object.values(HostedScopes),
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

test("the displayed device deadline keeps the time already spent requesting a short code", async () => {
  const start = 1_000
  const now = spyOn(Date, "now").mockReturnValue(start)
  try {
    const oauth = client(
      "development",
      transport((request) => {
        expect(new URL(request.url).pathname).toBe("/device_authorization")
        now.mockReturnValue(start + 750)
        return device(2, 2)
      }),
    )
    const shown: unknown[] = []
    await expect(oauth.acquire("device", key, (challenge) => shown.push(challenge), async () => {}, signal))
      .rejects.toMatchObject({ reason: "expired" })
    expect(shown).toEqual([{ kind: "device", url: issuer + "/device", code: "BCDF-GHJK", expiresAt: start + 2_000 }])
  } finally {
    now.mockRestore()
  }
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

test.each([
  { name: "grant limit", description: grantLimit, message: "Kilo device sign-in was refused: " + grantLimit },
  { name: "user denial", description: "the user denied the device", message: "Kilo device sign-in was denied" },
  { name: "line break", description: "a\nb", message: "Kilo device sign-in was denied" },
  { name: "oversized", description: "x".repeat(201), message: "Kilo device sign-in was denied" },
  { name: "quote", description: 'say "hi"', message: "Kilo device sign-in was denied" },
])("device flow access_denied reports a sanitized description: $name", async ({ description, message }) => {
  let polls = 0
  const oauth = client(
    "development",
    transport((request) => {
      if (request.url.endsWith("/device_authorization")) return device()
      polls++
      return failure("access_denied", 400, "0", description)
    }),
    async () => {},
  )
  await rejects(oauth.acquire("device", key, () => {}, async () => {}, signal), { reason: "denied", message })
  expect(polls).toBe(1)
})

test("browser code exchange access_denied reports the issuer's refusal reason", async () => {
  let exchanges = 0
  const oauth = client(
    "development",
    transport((request) => {
      expect(request.url).toBe(issuer + "/token")
      exchanges++
      return failure("access_denied", 400, "0", grantLimit)
    }),
    async () => {},
    async () => ({
      code: "approved_code",
      receivedAt: Date.now(),
      redirect: "http://127.0.0.1:1/callback",
      verifier: "verifier",
    }),
  )
  await rejects(oauth.acquire("browser", key, () => {}, async () => {}, signal), {
    reason: "denied",
    message: "Kilo browser sign-in was refused: " + grantLimit,
  })
  expect(exchanges).toBe(1)
})

test.each([
  { name: "grant limit", description: grantLimit, message: "Kilo browser sign-in was refused: " + grantLimit },
  { name: "line break", description: "a\nb", message: "Kilo browser sign-in was denied" },
])("browser callback access_denied reports a sanitized description: $name", async ({ description, message }) => {
  const requests: string[] = []
  const oauth = client(
    "development",
    transport((request) => {
      requests.push(request.url)
      return failure("temporarily_unavailable", 503)
    }),
  )
  const session = oauth.acquire(
    "browser",
    key,
    () => {},
    async (url) => {
      const authorize = new URL(url)
      const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "")
      callback.searchParams.set("error", "access_denied")
      callback.searchParams.set("error_description", description)
      callback.searchParams.set("state", authorize.searchParams.get("state") ?? "")
      callback.searchParams.set("iss", issuer)
      expect((await fetch(callback)).status).toBe(200)
    },
    signal,
  )
  await rejects(session, { reason: "denied", message })
  expect(requests).toEqual([])
})

test.each([
  ["slow_down", "60", 60],
  ["rate_limited", "9999999999999999999", 600],
  ["slow_down", null, 60],
] as const)("device authorize %s preserves bounded Retry-After and does not retry", async (code, header, seconds) => {
  const paths: string[] = []
  const oauth = client("development", transport((request) => {
    paths.push(new URL(request.url).pathname)
    return Response.json({ error: code, error_description: "too many pending device codes from this address" }, {
      status: 429,
      headers: header === null ? {} : { "Retry-After": header },
    })
  }), async () => { throw new Error("device authorize must not retry") })
  const acquire = oauth.acquire("device", key, () => { throw new Error("no device challenge was issued") }, async () => {}, signal)
  await expect(acquire).rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: seconds })
  expect(paths).toEqual(["/device_authorization"])
})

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
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/introspect") return Response.json({ active: false })
      if (request.url === issuer + "/token") {
        const fields = new URLSearchParams(await request.text())
        expect(fields.get("grant_type")).toBe("refresh_token")
        expect(fields.get("scope")).toBe(scope)
        expect(fields.get("resource")).toBe("urn:kilo:service:kilo-api")
        proof(request)
        return fresh.clone()
      }
      expect(request.url).toBe("http://localhost:3000/api/profile")
      expect(request.headers.get("DPoP")).toBeNull()
      expect(request.headers.get("Authorization")?.startsWith("Bearer eyJ9.")).toBe(true)
      expect(request.redirect).toBe("error")
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
    }),
  )
  expect((await oauth.profile(grant, signal)).profile).toEqual({ email: "fixture@example.invalid", name: null })
  expect(await oauth.status(grant, signal)).toBe(false)
})

test("old consent prompts once and reconnect sends the retained diff with the write token", async () => {
  const newSid = randomUUID()
  const renewed = { ...grant, sid: newSid, refresh: refreshOf(newSid) }
  const minted = tokens(undefined, { sid: newSid }, "session-ingest")
  const { access_token } = z.object({ access_token: z.string() }).parse(await minted.clone().json())
  const mints: string[] = []
  const sent: unknown[] = []
  const notices: string[] = []
  let active = grant
  const oauth = client(
    "development",
    transport(async (request) => {
      expect(request.url).toBe(issuer + "/token")
      proof(request)
      const body = new URLSearchParams(await request.text())
      expect(body.get("scope")).toBe(ingestScope)
      expect(body.get("resource")).toBe("urn:kilo:service:session-ingest")
      const old = body.get("refresh_token") === grant.refresh
      mints.push(old ? "old" : "new")
      return old ? failure("invalid_scope") : minted.clone()
    }),
  )
  const writer = createSessionIngestWriter({
    async credential() {
      const lease = active
      return {
        token: await oauth.ingestCredential(lease, signal),
        owner: "fixture-owner",
        isCurrent: () => active === lease,
      }
    },
    notice: (message) => {
      notices.push(message)
    },
    async request(url, init) {
      const request = new Request(url, init)
      expect(request.url).toBe("http://localhost:8821/api/session/fixture/ingest")
      expect(request.headers.get("authorization")).toBe(`Bearer ${access_token}`)
      expect(request.redirect).toBe("error")
      sent.push(await request.json())
      return new Response(null, { status: 200 })
    },
  })
  const data = [{ type: "session_diff", data: [{ file: "offline.ts", additions: 1, deletions: 0 }] }]
  expect(await writer.client("development", undefined, "fixture-owner")).toBeUndefined()
  expect(await writer.client("development", undefined, "fixture-owner")).toBeUndefined()
  expect(mints).toEqual(["old"])
  expect(notices).toHaveLength(1)
  expect(notices[0]).toContain("reconnect session sync")
  expect(sent).toEqual([])

  active = renewed
  const established = await writer.client("development", undefined, "fixture-owner")
  if (!established) throw new Error("fresh grant did not enable ingest")
  await established.fetch(`${established.url}/api/session/fixture/ingest`, {
    method: "POST",
    body: JSON.stringify({ data }),
  })
  expect(mints).toEqual(["old", "new"])
  expect(sent).toEqual([{ data }])
})

test("mints separately for pinned balance and rejects a different receiver subject", async () => {
  const paths: string[] = []
  const proofs = new Set<string | null>()
  const oauth = client("development", transport(async (request) => {
    paths.push(request.url)
    if (request.url === issuer + "/token") {
      const body = new URLSearchParams(await request.text())
      expect(body.get("grant_type")).toBe("refresh_token")
      expect(body.get("scope")).toBe(scope)
      expect(body.get("resource")).toBe("urn:kilo:service:kilo-api")
      proof(request)
      proofs.add(request.headers.get("DPoP"))
      return tokens()
    }
    expect(request.redirect).toBe("error")
    expect(request.headers.get("DPoP")).toBeNull()
    expect(request.headers.get("Authorization")).toStartWith("Bearer eyJ9.")
    if (request.url.endsWith("/balance")) return Response.json({ balance: 17, isDepleted: false })
    return Response.json({ user: { id: "different-subject", email: "fixture@example.invalid", name: null } })
  }))
  await rejects(oauth.profile(grant, signal), /Unexpected Kilo profile identity/)
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 17, isDepleted: false, scope: "personal" })
  expect(proofs.size).toBe(2)
  expect(paths).toEqual([
    issuer + "/token", "http://localhost:3000/api/profile",
    issuer + "/token", "http://localhost:3000/api/profile/balance",
  ])
})

test("reads the organization balance with a silent org-scoped profile mint", async () => {
  const org = randomUUID()
  const policy: PolicyGrant = { ...grant, org }
  const paths: string[] = []
  const oauth = client("development", transport(async (request) => {
    paths.push(request.url)
    if (request.url === issuer + "/token") {
      const body = new URLSearchParams(await request.text())
      expect(body.get("grant_type")).toBe("refresh_token")
      expect(body.get("refresh_token")).toBe(grant.refresh)
      expect(body.get("org")).toBe(org)
      expect(body.get("scope")).toBe(scope)
      expect(body.get("resource")).toBe("urn:kilo:service:kilo-api")
      proof(request)
      return tokens(undefined, { org })
    }
    expect(request.headers.get(HEADER_ORGANIZATIONID)).toBeNull()
    expect(request.url).toBe("http://localhost:3000/api/profile/balance?organizationId=" + org)
    return Response.json({ balance: 42, isDepleted: false })
  }))
  expect(await oauth.balance(grant, signal, undefined, policy)).toEqual({
    balance: 42,
    isDepleted: false,
    scope: "organization",
  })
  expect(paths).toEqual([issuer + "/token", "http://localhost:3000/api/profile/balance?organizationId=" + org])
})

test("reads the organization balance from a dedicated org-bound grant with no mint org parameter", async () => {
  const org = randomUUID()
  const policySid = randomUUID()
  const policy: PolicyGrant = { sub, sid: policySid, key, refresh: refreshOf(policySid), org }
  const oauth = client("development", transport(async (request) => {
    if (request.url === issuer + "/token") {
      const body = new URLSearchParams(await request.text())
      expect(body.get("grant_type")).toBe("refresh_token")
      expect(body.get("refresh_token")).toBe(policy.refresh)
      expect(body.get("org")).toBeNull()
      expect(body.get("scope")).toBe(scope)
      expect(body.get("resource")).toBe("urn:kilo:service:kilo-api")
      proof(request)
      return tokens(undefined, { org, sid: policySid })
    }
    expect(request.headers.get(HEADER_ORGANIZATIONID)).toBeNull()
    expect(request.url).toBe("http://localhost:3000/api/profile/balance?organizationId=" + org)
    return Response.json({ balance: 43, isDepleted: false })
  }))
  expect(await oauth.balance(grant, signal, undefined, policy)).toEqual({
    balance: 43,
    isDepleted: false,
    scope: "organization",
  })
})

test("falls back to the personal balance when the organization mint is refused and keeps the grant", async () => {
  const org = randomUUID()
  const policy: PolicyGrant = { ...grant, org }
  let mints = 0
  const oauth = client("development", transport(async (request) => {
    if (request.url === issuer + "/token") {
      const body = new URLSearchParams(await request.text())
      mints++
      if (body.get("org") === org) return failure("invalid_scope", 400)
      expect(body.get("org")).toBeNull()
      return tokens()
    }
    expect(request.url).toBe("http://localhost:3000/api/profile/balance")
    return Response.json({ balance: 17, isDepleted: false })
  }))
  expect(await oauth.balance(grant, signal, undefined, policy)).toEqual({
    balance: 17,
    isDepleted: false,
    scope: "personal",
  })
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 17, isDepleted: false, scope: "personal" })
  expect(mints).toBe(2)
})

test("falls back to the personal balance when the organization balance read is refused", async () => {
  const org = randomUUID()
  const policy: PolicyGrant = { ...grant, org }
  const paths: string[] = []
  const oauth = client("development", transport(async (request) => {
    paths.push(request.url)
    if (request.url === issuer + "/token") {
      const body = new URLSearchParams(await request.text())
      return body.get("org") === org ? tokens(undefined, { org }) : tokens()
    }
    expect(request.headers.get(HEADER_ORGANIZATIONID)).toBeNull()
    if (request.url.includes("organizationId=")) return Response.json({ error: "org_mismatch" }, { status: 403 })
    expect(request.url).toBe("http://localhost:3000/api/profile/balance")
    return Response.json({ balance: 17, isDepleted: false })
  }))
  expect(await oauth.balance(grant, signal, undefined, policy)).toEqual({
    balance: 17,
    isDepleted: false,
    scope: "personal",
  })
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 17, isDepleted: false, scope: "personal" })
  expect(paths).toEqual([
    issuer + "/token",
    "http://localhost:3000/api/profile/balance?organizationId=" + org,
    issuer + "/token",
    "http://localhost:3000/api/profile/balance",
    "http://localhost:3000/api/profile/balance",
  ])
})

test("falls back to the personal balance on silent access_denied and dedicated org invalid_grant", async () => {
  const org = randomUUID()
  const silent: PolicyGrant = { ...grant, org }
  const oauth1 = client("development", transport(async (request) => {
    if (request.url === issuer + "/token") {
      const body = new URLSearchParams(await request.text())
      if (body.get("org") === org) return failure("access_denied", 400)
      return tokens()
    }
    expect(request.url).toBe("http://localhost:3000/api/profile/balance")
    return Response.json({ balance: 13, isDepleted: false })
  }))
  expect(await oauth1.balance(grant, signal, undefined, silent)).toEqual({
    balance: 13,
    isDepleted: false,
    scope: "personal",
  })

  const policySid = randomUUID()
  const dedicated: PolicyGrant = { sub, sid: policySid, key, refresh: refreshOf(policySid), org }
  const oauth2 = client("development", transport(async (request) => {
    if (request.url === issuer + "/token") {
      const body = new URLSearchParams(await request.text())
      if (body.get("refresh_token") === dedicated.refresh) return failure("invalid_grant", 400)
      return tokens()
    }
    expect(request.url).toBe("http://localhost:3000/api/profile/balance")
    return Response.json({ balance: 19, isDepleted: false })
  }))
  expect(await oauth2.balance(grant, signal, undefined, dedicated)).toEqual({
    balance: 19,
    isDepleted: false,
    scope: "personal",
  })
})

test("caches each exact-scope token separately and never falls back when the receiver is closed", async () => {
  let mints = 0
  let responseStatus = 200
  const paths: string[] = []
  const oauth = client("development", transport((request) => {
    const path = new URL(request.url).pathname
    paths.push(path)
    if (path === "/token") { mints++; return tokens() }
    if (responseStatus !== 200) return new Response("private receiver diagnostic", {
      status: responseStatus,
      headers: responseStatus === 401 ? { "WWW-Authenticate": 'Bearer error="invalid_token"' } : {},
    })
    return path.endsWith("/balance") ? Response.json({ balance: 12, isDepleted: false })
      : Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
  }))
  await oauth.profile(grant, signal)
  await oauth.profile(grant, signal)
  await oauth.balance(grant, signal)
  await oauth.balance(grant, signal)
  expect(mints).toBe(2)
  responseStatus = 401
  await expect(oauth.profile(grant, signal)).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
  responseStatus = 503
  await expect(oauth.balance(grant, signal)).rejects.toMatchObject({ reason: "unavailable" })
  expect(paths).toEqual([
    "/token", "/api/profile", "/api/profile", "/token", "/api/profile/balance", "/api/profile/balance",
    "/api/profile", "/api/profile/balance",
  ])
})

test("fences the pinned receiver after an in-flight access mint loses its account generation", async () => {
  const mint = Promise.withResolvers<Response>()
  const entered = Promise.withResolvers<void>()
  let current = true
  let receiverRequests = 0
  const oauth = client("development", transport((request) => {
    if (request.url === issuer + "/token") {
      entered.resolve()
      return mint.promise
    }
    receiverRequests++
    return Response.json({ balance: 12, isDepleted: false })
  }))
  const reading = oauth.balance(grant, signal, () => {
    if (!current) throw new Error("account generation changed")
  }).catch((error: unknown) => error)
  await entered.promise
  current = false
  mint.resolve(tokens())
  expect(await reading).toMatchObject({ message: "account generation changed" })
  expect(receiverRequests).toBe(0)
})

test("plain receiver 401 is closed mode only while the exact grant remains active", async () => {
  let active = true
  let requests = 0
  const oauth = client("development", transport((request) => {
    if (request.url === issuer + "/token") return tokens()
    if (request.url === issuer + "/introspect") return Response.json(active ? {
      active, sub, sid, iss: issuer, client_id: "kilo-cli", token_type: "refresh_token", scope,
      exp: Math.floor(Date.now() / 1000) + 600,
    } : { active })
    expect(request.url).toBe("http://localhost:3000/api/profile")
    requests++
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }))
  await expect(oauth.profile(grant, signal)).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
  active = false
  await expect(oauth.profile(grant, signal)).rejects.toMatchObject({ reason: "inactive" })
  expect(requests).toBe(2)
})

test("introspect accepts active response when optional token_type is omitted (RFC 7662 section 2.2)", async () => {
  const oauth = client("development", transport((request) => {
    if (request.url === issuer + "/token") return tokens()
    if (request.url === issuer + "/introspect") return Response.json({
      active: true, sub, sid, iss: issuer, client_id: "kilo-cli", scope,
      exp: Math.floor(Date.now() / 1000) + 600,
    })
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }))
  await expect(oauth.profile(grant, signal)).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
})

test("status validates grant binding before local expiry and distinguishes active:false from local clock skew", async () => {
  let reply: Record<string, unknown> = {
    active: true,
    sub,
    sid,
    iss: issuer,
    client_id: "kilo-cli",
    scope,
    exp: Math.floor(Date.now() / 1000) - 10,
  }
  const oauth = client("development", transport((request) => {
    expect(request.url).toBe(issuer + "/introspect")
    return Response.json(reply)
  }))

  // Fast local clock: unusable for normal reads, but NOT authoritatively inactive for destructive retirement.
  expect(await oauth.status(grant, signal)).toBe(false)
  expect(await oauth.status(grant, signal, { checkLocalExpiry: false })).toBe(true)

  // Binding mismatch with a past exp must fail closed instead of returning false.
  reply = { ...reply, sub: "different-subject" }
  await expect(oauth.status(grant, signal)).rejects.toThrow("Unexpected Kilo grant binding")
  await expect(oauth.status(grant, signal, { checkLocalExpiry: false })).rejects.toThrow("Unexpected Kilo grant binding")

  // Explicit issuer active:false is authoritatively inactive.
  reply = { active: false }
  expect(await oauth.status(grant, signal, { checkLocalExpiry: false })).toBe(false)
})

test("caches the issuer DPoP-Nonce and sends it in later proofs (RFC 9449 section 8)", async () => {
  const nonces: Array<string | undefined> = []
  const oauth = client("development", transport((request) => {
    expect(request.url).toBe(issuer + "/introspect")
    nonces.push(proof(request).nonce)
    return Response.json({ active: false }, { headers: { "DPoP-Nonce": `nonce-${nonces.length}` } })
  }))
  expect(await oauth.status(grant, signal)).toBe(false)
  expect(await oauth.status(grant, signal)).toBe(false)
  expect(await oauth.status(grant, signal)).toBe(false)
  expect(nonces).toEqual([undefined, "nonce-1", "nonce-2"])
})

test("answers one use_dpop_nonce challenge with a fresh proof carrying the issued nonce", async () => {
  const proofs: Array<{ jti: string; nonce?: string; refresh: string | null }> = []
  const oauth = client("development", transport(async (request) => {
    if (request.url !== issuer + "/token") return Response.json({ balance: 17, isDepleted: false })
    const { jti, nonce } = proof(request)
    proofs.push({ jti, nonce, refresh: new URLSearchParams(await request.text()).get("refresh_token") })
    if (proofs.length === 1) {
      return Response.json({ error: "use_dpop_nonce" }, { status: 400, headers: { "DPoP-Nonce": "fresh-nonce" } })
    }
    return tokens()
  }))
  expect(await oauth.balance(grant, signal)).toEqual({ balance: 17, isDepleted: false, scope: "personal" })
  expect(proofs.map(({ nonce, refresh }) => ({ nonce, refresh }))).toEqual([
    { nonce: undefined, refresh: grant.refresh },
    { nonce: "fresh-nonce", refresh: grant.refresh },
  ])
  expect(proofs[0]?.jti).not.toBe(proofs[1]?.jti)
})

test("a concurrent introspection cannot overwrite the challenge nonce on a pending retry", async () => {
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const proofs: Array<{ jti: string; nonce?: string }> = []
  const oauth = client("development", transport((request) => {
    proofs.push(proof(request))
    if (proofs.length !== 1)
      return Response.json({ active: false }, { headers: { "DPoP-Nonce": "other" } })
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        reading.resolve()
        await release.promise
        controller.enqueue(new TextEncoder().encode('{"error":"use_dpop_nonce"}'))
        controller.close()
      },
    }, { highWaterMark: 0 })
    return new Response(stream, { status: 400, headers: { "DPoP-Nonce": "challenge" } })
  }))
  const first = oauth.status(grant, signal)
  await reading.promise
  expect(await oauth.status(grant, signal)).toBe(false)
  release.resolve()
  expect(await first).toBe(false)
  expect(proofs.map((item) => item.nonce)).toEqual([undefined, "challenge", "challenge"])
  expect(new Set(proofs.map((item) => item.jti)).size).toBe(3)
})

test("surfaces a repeated use_dpop_nonce challenge after one retry", async () => {
  const nonces: Array<string | undefined> = []
  const oauth = client("development", transport((request) => {
    nonces.push(proof(request).nonce)
    return Response.json(
      { error: "use_dpop_nonce" },
      { status: 400, headers: { "DPoP-Nonce": `nonce-${nonces.length}` } },
    )
  }))
  await expect(oauth.status(grant, signal)).rejects.toMatchObject({ status: 400, code: "use_dpop_nonce" })
  expect(nonces).toEqual([undefined, "nonce-1"])
})

test("one held mint serves concurrent same-destination callers without inheriting a caller's abort", async () => {
  const mint = Promise.withResolvers<Response>()
  const entered = Promise.withResolvers<void>()
  const requestPaths: string[] = []
  let tokenRequests = 0
  let sharedSignal: AbortSignal | undefined
  const otherSid = randomUUID()
  const other = { ...grant, sid: otherSid, refresh: refreshOf(otherSid) }
  const oauth = client("development", transport(async (request) => {
    const path = new URL(request.url).pathname
    requestPaths.push(path)
    if (path === "/token") {
      if (++tokenRequests !== 1) {
        const fields = new URLSearchParams(await request.text())
        return tokens(undefined, { sid: fields.get("refresh_token") === other.refresh ? otherSid : sid })
      }
      sharedSignal = request.signal
      entered.resolve()
      return mint.promise
    }
    return path.endsWith("/balance") ? Response.json({ balance: 12, isDepleted: false })
      : Response.json({ user: { id: sub, email: "fixture@example.invalid", name: null } })
  }))
  const cancelled = new AbortController()
  const first = oauth.balance(grant, cancelled.signal).catch((error: unknown) => error)
  await entered.promise
  const second = oauth.balance({ ...grant }, signal)
  cancelled.abort()
  expect(await first).toBe(cancelled.signal.reason)
  expect(tokenRequests).toBe(1)
  expect(sharedSignal?.aborted).toBe(false)
  await oauth.profile(grant, signal)
  await oauth.balance(other, signal)
  expect(tokenRequests).toBe(3)
  mint.resolve(tokens())
  expect(await second).toEqual({ balance: 12, isDepleted: false, scope: "personal" })
  await oauth.balance(grant, signal)
  expect(requestPaths).toEqual([
    "/token", "/token", "/api/profile", "/token", "/api/profile/balance", "/api/profile/balance", "/api/profile/balance",
  ])
})

test("aborting the final waiter cancels its mint without replacing a newer generation", async () => {
  const held = Promise.withResolvers<Response>()
  const entered = Promise.withResolvers<AbortSignal>()
  let mints = 0
  let receiverRequests = 0
  const oauth = client("development", transport((request) => {
    if (request.url === issuer + "/token") {
      if (++mints > 1) return tokens()
      entered.resolve(request.signal)
      return held.promise
    }
    receiverRequests++
    return Response.json({ balance: 12, isDepleted: false })
  }))
  const cancel = new AbortController()
  const abandoned = oauth.balance(grant, cancel.signal).catch((error: unknown) => error)
  const mintSignal = await entered.promise
  cancel.abort()
  expect(await abandoned).toBe(cancel.signal.reason)
  expect(mintSignal.aborted).toBe(true)
  await oauth.balance(grant, signal)
  held.resolve(tokens())
  await oauth.balance(grant, signal)
  expect(mints).toBe(2)
  expect(receiverRequests).toBe(2)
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

test("the Gateway receives only its own scoped token and a denial is not retried anonymously", async () => {
  const requests: string[] = []
  const answer = tokens(undefined, {}, "kilo-gateway")
  const { access_token: access } = await answer.clone().json()
  const oauth = client("development", transport(async (request) => {
    requests.push(request.url)
    if (request.url === `${issuer}/token`) {
      proof(request)
      const fields = new URLSearchParams(await request.text())
      expect(fields.get("scope")).toBe(gatewayScope)
      expect(fields.get("resource")).toBe("urn:kilo:service:kilo-gateway")
      return answer.clone()
    }
    expect(request.headers.get("Authorization")).toBe(`Bearer ${access}`)
    expect(request.redirect).toBe("error")
    return new Response(null, { status: 401 })
  }))
  const target = "http://localhost:3010/api/v1/models"
  await rejects(oauth.gateway(grant, "https://foreign.invalid/api/v1/models", {}, signal, () => {}))
  const result = await oauth.gateway(grant, target, { headers: { Authorization: "Bearer legacy-fixture" } }, signal, () => {})
  expect(result.status).toBe(401)
  expect(requests).toEqual([`${issuer}/token`, target])
})

test("the managed Gateway fences organization scope for catalog and chat without a Personal fallback", async () => {
  const env = "development"
  const org = randomUUID()
  const id = randomUUID()
  const policy = { ...grant, org, sid: id, refresh: refreshOf(id) }
  const model = { id: "fixture/model", name: "Fixture", context_length: 4_096 }
  const headers = { [HEADER_ORGANIZATIONID.toLowerCase()]: randomUUID() }
  const answer = tokens(undefined, {}, "kilo-gateway")
  const access = (await answer.clone().json()).access_token
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const requests: [string, string, string | null][] = []
  let pause = false
  let deny = false
  const oauth = client(
    env,
    transport(async (request) => {
      const path = new URL(request.url).pathname
      if (path === "/introspect") {
        return Response.json({
          active: true,
          iss: issuer,
          sub,
          sid,
          client_id: "kilo-cli",
          token_type: "refresh_token",
          scope: `${scope} ${gatewayScope}`,
          exp: Math.floor(Date.now() / 1000) + 600,
        })
      }
      if (path === "/token") {
        const form = new URLSearchParams(await request.text())
        if (form.get("scope") === scope) return tokens()
        expect(form.get("scope")).toBe(gatewayScope)
        expect(form.getAll("resource")).toEqual(["urn:kilo:service:kilo-gateway"])
        expect(form.get("refresh_token")).toBe(grant.refresh)
        if (pause) {
          entered.resolve()
          await release.promise
        }
        return answer.clone()
      }
      if (path === "/api/profile") {
        return Response.json({
          user: { id: sub, name: "Fixture", email: "fixture@example.invalid" },
          hasPersonalAccount: true,
          clientContext: { status: "available", organizations: [], lockedOrganizationId: null },
        })
      }
      if (path === "/revoke") {
        expect(new URLSearchParams(await request.text()).get("token")).toBe(policy.refresh)
        return new Response(null, { status: 200 })
      }
      const target = request.headers.get(HEADER_ORGANIZATIONID)
      requests.push([request.method, path, target])
      expect(request.headers.get("Authorization")).toBe(`Bearer ${access}`)
      if (deny && target !== null) return Response.json({ error: { message: "Not a member" } }, { status: 403 })
      if (path === "/api/v1/models") return Response.json({ data: [model] })
      expect(path).toBe("/api/v1/chat/completions")
      expect((await request.json()).model).toBe(model.id)
      return Response.json({
        id: "fixture-chat",
        model: model.id,
        choices: [{ index: 0, message: { role: "assistant", content: "fixture reply" }, finish_reason: "stop" }],
      })
    }),
  )
  // This test uses only account storage. A workspace fixture would start the app runtime during cleanup.
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-gateway-scope-"))
  // Let the account store create the leaf with its private ACL on Windows.
  const dir = join(root, "account")
  const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
  const account = managedAccount(run, () => accountStoreVersion(dir, env))

  using read = spyOn(serveAccount, "read").mockImplementation(account.read)
  using gateway = spyOn(serveAccount, "gateway").mockImplementation(account.gateway)
  const prior = process.env.KILO_CLI_UTS_ENVIRONMENT
  process.env.KILO_CLI_UTS_ENVIRONMENT = env
  const chat = (catalog: ManagedCatalog) => {
    const provider = Provider.fromModelsDevProvider({ id: "kilo", name: "Kilo", env: [], models: catalog.models })
    const selected = provider.models[model.id]
    if (!selected) throw new Error("Missing fixture model")
    recordModel(selected, catalog.stamp)
    return generateText({ model: languageModel(selected, false), prompt: "fixture prompt", headers })
  }
  try {
    await run(async (store) => {
      store.verify(grant.sub)
      await store.write({ phase: "active", grant, policy })
    })
    const catalog = await readCatalog()
    if (catalog?.status !== "managed") throw new Error("Missing managed catalog")
    expect((await chat(catalog)).text).toBe("fixture reply")

    const url = `${gatewayBase()}/models`
    const send = (stamp: string) => account.gateway(stamp, url, { headers })
    expect((await send(catalog.stamp)).status).toBe(200)
    const scoped: typeof requests = [
      ["GET", "/api/v1/models", org],
      ["POST", "/api/v1/chat/completions", org],
      ["GET", "/api/v1/models", org],
    ]
    expect(requests).toEqual(scoped)

    deny = true
    await expect(chat(catalog)).rejects.toMatchObject({ statusCode: 403 })
    scoped.push(["POST", "/api/v1/chat/completions", org])
    expect(requests).toEqual(scoped)

    oauth.forget(grant.sid)
    pause = true
    const pending = send(catalog.stamp).catch((error: unknown) => error)
    try {
      await Promise.race([
        entered.promise,
        pending.then(() => {
          throw new Error("Gateway request settled before its mint was paused")
        }),
      ])
      const clear = () =>
        account.organization(
          null,
          async () => {
            throw new Error("Clearing opened a browser")
          },
          signal,
        )
      expect(await clear()).toBe(true)
    } finally {
      pause = false
      release.resolve()
      await pending
    }
    expect(await pending).toMatchObject({ reason: "inactive" })
    await expect(send(catalog.stamp)).rejects.toMatchObject({ reason: "inactive" })
    expect(requests).toEqual(scoped)

    const cleared = await readCatalog()
    if (cleared?.status !== "managed") throw new Error("Missing Personal catalog")
    expect(cleared.stamp).not.toBe(catalog.stamp)
    expect((await send(cleared.stamp)).status).toBe(200)
    expect((await chat(cleared)).text).toBe("fixture reply")
    expect(requests).toEqual([
      ...scoped,
      ["GET", "/api/v1/models", null],
      ["GET", "/api/v1/models", null],
      ["POST", "/api/v1/chat/completions", null],
    ])
  } finally {
    invalidateCatalog()
    if (prior === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
    else process.env.KILO_CLI_UTS_ENVIRONMENT = prior
    await rm(root, { recursive: true, force: true })
  }
})

test("refresh throttling keeps the issuer's bounded retry window without dispatching an embedding", async () => {
  const requests: string[] = []
  const oauth = client("development", transport((request) => {
    requests.push(request.url)
    return failure("rate_limited", 429, "9876")
  }))
  await expect(oauth.gateway(grant, "http://localhost:3010/api/v1/embeddings", { method: "POST" }, signal, () => {}))
    .rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: 600 })
  expect(requests).toEqual([issuer + "/token"])
})

test.each([400, 401, 403])("a Gateway mint refusal (%d) is terminal only for embeddings", async (status) => {
  const requests: string[] = []
  const oauth = client("development", transport((request) => {
    requests.push(request.url)
    return failure("invalid_target", status)
  }))
  const gateway = "http://localhost:3010/api/v1/"
  await expect(oauth.gateway(grant, gateway + "embeddings", { method: "POST" }, signal, () => {}))
    .rejects.toMatchObject({ reason: "not_available_in_this_mode" })
  await expect(oauth.gateway(grant, gateway + "models", {}, signal, () => {}))
    .rejects.toMatchObject({ reason: "unavailable" })
  expect(requests).toEqual([issuer + "/token", issuer + "/token"])
})
test.each([401, 403])("an embeddings %d evicts the rejected gateway bearer", async (status) => {
  let mints = 0
  let requests = 0
  let current: string | undefined
  let rejected: string | undefined
  const oauth = client("development", transport(async (request) => {
    if (request.url === issuer + "/token") {
      const answer = tokens(undefined, { jti: ++mints }, "kilo-gateway")
      current = "Bearer " + (await answer.clone().json()).access_token
      return answer
    }
    const sent = request.headers.get("Authorization")
    expect(sent === current).toBe(true)
    if (++requests === 1) {
      rejected = current
      return new Response(null, { status })
    }
    expect(sent === rejected).toBe(false)
    return new Response(null, { status: 200 })
  }))
  const target = "http://localhost:3010/api/v1/embeddings"
  const dispatch = () => oauth.gateway(grant, target, { method: "POST" }, signal, () => {})
  expect((await dispatch()).status).toBe(status)
  expect((await dispatch()).status).toBe(200)
  expect({ mints, requests }).toEqual({ mints: 2, requests: 2 })
})

test("does not send a profile-scoped token to the Gateway", async () => {
  const called: string[] = []
  const oauth = client("development", transport((request) => {
    called.push(request.url)
    return tokens()
  }))
  await rejects(oauth.gateway(grant, "http://localhost:3010/api/v1/models", {}, signal, () => {}))
  expect(called).toEqual([`${issuer}/token`])
})

test("a stored profile-only grant gives a sign-out and sign-in remedy without sending to the Gateway", async () => {
  const targets: string[] = []
  const oauth = client("development", transport((request) => {
    targets.push(request.url)
    return failure("invalid_scope")
  }))
  await expect(oauth.gateway(grant, "http://localhost:3010/api/v1/models", {}, signal, () => {})).rejects.toThrow(
    "Sign out of Kilo and sign in again to authorize Kilo Gateway.",
  )
  expect(targets).toEqual([`${issuer}/token`])
})

test("presence mints a fresh scoped bearer on every ticket request over the pinned transport", async () => {
  const mints: string[] = []
  const jtis: string[] = []
  const base = "https://events.kiloapps.io"
  const oauth = client("production", async (url, init: BunFetchRequestInit) => {
    const request = new Request(url, init)
    if (url === "https://uts.kiloapps.io/token") {
      const form = new URLSearchParams(await request.text())
      expect(form.get("scope")).toBe(eventScope)
      expect(form.get("resource")).toBe("urn:kilo:service:event-service")
      const jti = randomUUID()
      mints.push(jti)
      return tokens(undefined, { iss: "https://uts.kiloapps.io", env: "production", jti }, "event-service")
    }
    expect(url).toBe(base + "/connect-ticket")
    expect(init.redirect).toBe("error")
    expect(init.verbose).toBe(false)
    expect(init.tls?.rejectUnauthorized).toBe(true)
    const payload = request.headers.get("Authorization")?.split(".")[1] ?? ""
    const claims = z.object({ jti: z.uuid() }).parse(JSON.parse(Buffer.from(payload, "base64url").toString()))
    jtis.push(claims.jti)
    return new Response(null, { status: jtis.length === 1 ? 503 : 200 })
  })
  await expect(oauth.eventTicket(grant, "https://untrusted.invalid", signal, () => {})).rejects.toThrow()
  expect((await oauth.eventTicket(grant, base, signal, () => {})).status).toBe(503)
  expect((await oauth.eventTicket(grant, base, signal, () => {})).status).toBe(200)
  expect(jtis).toEqual(mints)
  expect(new Set(jtis).size).toBe(2)
})

test("Event Service overrides cannot change the production receiver or enable a non-loopback development receiver", () => {
  const prior = process.env.KILO_EVENT_SERVICE_URL
  process.env.KILO_EVENT_SERVICE_URL = "https://untrusted.invalid"
  try {
    expect(managedEventServiceBase("production")).toBe("https://events.kiloapps.io")
    expect(managedEventServiceBase("staging")).toBeUndefined()
    expect(() => managedEventServiceBase("development")).toThrow("Invalid development Event Service endpoint")
  } finally {
    if (prior === undefined) delete process.env.KILO_EVENT_SERVICE_URL
    else process.env.KILO_EVENT_SERVICE_URL = prior
  }
})

test("a grant without the event scope gives a sign-in remedy", async () => {
  const oauth = client("development", transport(() => failure("invalid_scope")))
  const base = managedEventServiceBase("development")
  if (!base) throw new Error("No development event endpoint")
  await expect(oauth.eventTicket(grant, base, signal, () => {})).rejects.toThrow(
    "run `kilo account logout` and `kilo account login`",
  )
})

test.skipIf(process.platform !== "linux")("Gateway mint is shared across native account read leases", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-gateway-lease-"))
  const priorDir = process.env.XDG_DATA_HOME
  const priorEnv = process.env.KILO_CLI_UTS_ENVIRONMENT
  process.env.XDG_DATA_HOME = root
  process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
  const retained = Promise.withResolvers<Response>()
  let mints = 0
  let sends = 0
  const fetchFixture = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    if (String(input) === `${issuer}/token`) {
      mints++
      return (await retained.promise).clone()
    }
    sends++
    return new Response(null, { status: 204 })
  }, { preconnect: fetch.preconnect }))
  try {
    const first = await localAccount(async (_store, oauth) => oauth)
    const next = await localAccount(async (_store, oauth) => oauth)
    const send = (oauth: typeof first) => oauth.gateway(grant, "http://localhost:3010/api/v1/models", {}, signal, () => {})
    const both = Promise.all([send(first), send(next)])
    retained.resolve(tokens(undefined, {}, "kilo-gateway"))
    expect((await both).map((reply) => reply.status)).toEqual([204, 204])
    expect(mints).toBe(1)
    expect(sends).toBe(2)
  } finally {
    fetchFixture.mockRestore()
    if (priorDir === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = priorDir
    if (priorEnv === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
    else process.env.KILO_CLI_UTS_ENVIRONMENT = priorEnv
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "linux")("policy checks share an issuer mint and respect the account version", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-policy-lease-"))
  const priorDir = process.env.XDG_DATA_HOME
  const priorEnv = process.env.KILO_CLI_UTS_ENVIRONMENT
  process.env.XDG_DATA_HOME = root
  process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
  const org = randomUUID()
  const policySid = randomUUID()
  const policy = { ...grant, org, sid: policySid, refresh: refreshOf(policySid) }
  let entered = Promise.withResolvers<void>()
  let release = Promise.withResolvers<void>()
  let mints = 0
  let requests = 0
  const fetchFixture = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === `${issuer}/introspect`) {
      return Response.json({
        active: true, iss: issuer, sub, sid, client_id: "kilo-cli", token_type: "refresh_token",
        scope: `${scope} ${gatewayScope}`, exp: Math.floor(Date.now() / 1000) + 600,
      })
    }
    if (String(input) === "http://localhost:3000/api/profile") {
      return Response.json({ user: { id: sub, email: "fixture@example.invalid", name: "Fixture" } })
    }
    if (String(input) === "http://localhost:3010/api/v1/models") {
      return Response.json({ data: [{ id: "fixture/model", name: "Fixture", context_length: 4_096 }] })
    }
    if (String(input) === `${issuer}/token`) {
      const requested = init?.body instanceof URLSearchParams ? init.body.get("scope") : undefined
      if (requested === scope) return tokens()
      if (requested === gatewayScope) return tokens(undefined, {}, "kilo-gateway")
      mints++
      entered.resolve()
      await release.promise
      return tokens(undefined, { scope: policyScope, org, sid: policySid })
    }
    if (String(input) !== `http://localhost:3000/api/organizations/${org}/policy/permission?os=linux`) {
      return new Response(null, { status: 404 })
    }
    requests++
    return Response.json(
      { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 60, managed: false, policy: {} },
      { headers: { etag: '"policy"' } },
    )
  }, { preconnect: fetch.preconnect }))
  try {
    await localAccount(async (store) => {
      store.verify(grant.sub)
      await store.write({ phase: "active", grant, policy })
    })
    const auth = await Effect.runPromise(Auth.Service.pipe(Effect.provide(Auth.defaultLayer)))
    const config = TestConfig.make()
    const check = () => Effect.runPromise(resolve(auth, config))
    const first = check()
    await entered.promise
    // A credential lease is available while the issuer is deciding the mint.
    await localAccount(async (store) => expect((await store.read())?.phase).toBe("active"))
    const second = check()
    release.resolve()
    expect((await Promise.all([first, second])).map(({ status }) => status)).toEqual(["disabled", "disabled"])
    expect(mints).toBe(1)
    expect(requests).toBe(1)

    const checkInference = ManagedInference.check(auth, config)
    const verifyCatalog = Effect.gen(function* () {
      const models = yield* ModelsDev.Service
      yield* checkInference({ credential: { local: false }, verify: ManagedInference.verify(models, "fixture/model") })
      const denied = yield* checkInference({
        credential: { local: false },
        verify: ManagedInference.verify(models, "fixture/unknown"),
      }).pipe(Effect.flip)
      expect(denied.reason).toBe("catalog")
    })
    await Effect.runPromise(verifyCatalog.pipe(
      Effect.provide(AppNodeBuilder.build(ModelsDev.node, [[Config.node, TestConfig.layer()]])),
    ))

    await localAccount(async (_store, oauth) => oauth.forget(policySid))
    entered = Promise.withResolvers<void>()
    release = Promise.withResolvers<void>()
    const inFlight = check()
    await entered.promise
    await localAccount(async (store) => store.fenceRevocation())
    release.resolve()
    expect((await inFlight).status).toBe("unavailable")
    expect(requests).toBe(1)
  } finally {
    release.resolve()
    fetchFixture.mockRestore()
    if (priorDir === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = priorDir
    if (priorEnv === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
    else process.env.KILO_CLI_UTS_ENVIRONMENT = priorEnv
    await rm(root, { recursive: true, force: true })
  }
})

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

test("acquire falls back to device flow when browser open fails and browserFallback is enabled", async () => {
  const displayed: Parameters<Display>[0][] = []
  let deviceCalls = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      const form = new URLSearchParams(await request.text())
      if (request.url === issuer + "/device_authorization") {
        deviceCalls++
        return Response.json({
          device_code: "dev_fallback",
          user_code: "BCDF-GHJK",
          verification_uri: issuer + "/device",
          verification_uri_complete: issuer + "/device#user_code=BCDF-GHJK",
          interval: 1,
          expires_in: 60,
        })
      }
      expect(request.url).toBe(issuer + "/token")
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code")
      return tokens(grant.refresh)
    }),
    async () => {},
  )
  let openCalls = 0
  const failingOpen = async () => {
    openCalls++
    throw new Error("xdg-open failed")
  }
  const acquired = await oauth.acquire(
    "browser",
    key,
    (challenge) => displayed.push(challenge),
    failingOpen,
    signal,
    true,
  )
  expect(acquired).toEqual(grant)
  expect(openCalls).toBe(1)
  expect(deviceCalls).toBe(1)
  expect(displayed.map((c) => c.kind)).toEqual(["browser", "device"])
  expect(displayed[1]).toMatchObject({ kind: "device", code: "BCDF-GHJK" })

  // With browserFallback=false, browser launch failure must stay a typed browser_unavailable refusal.
  await rejects(oauth.acquire("browser", key, () => {}, failingOpen, signal, false), {
    reason: "browser_unavailable",
  })
})
