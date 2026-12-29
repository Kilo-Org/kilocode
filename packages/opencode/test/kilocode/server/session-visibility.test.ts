import { expect, test } from "bun:test"
import { generateKeyPairSync, randomBytes } from "node:crypto"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import z from "zod"

const childMode = process.env.KILO_SESSION_VISIBILITY_E2E_CHILD === "1"
const windowMode = process.env.KILO_SESSION_VISIBILITY_E2E_WINDOW === "1"
const windowResolveMode = process.env.KILO_SESSION_VISIBILITY_E2E_WINDOW_RESOLVE === "1"
const ORG_A = "11111111-1111-4111-8111-111111111111"
const ORG_B = "22222222-2222-4222-8222-222222222222"
const SUBJECT = "managed-visibility-e2e"
const SID = "66666666-6666-4666-8666-666666666666"
const PASSWORD = "managed-visibility-e2e"
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const READ_SCOPE = "cloud-agent-next:sessions.read"
const WRITE_SCOPE = "cloud-agent-next:sessions.write"
const SESSION_READ_SCOPE = "kilo-api:cloud-agent.sessions.read"
const SESSION_ORG = "ses_00000000000000000000000001"
const SESSION_PERSONAL = "ses_00000000000000000000000002"
const SESSION_CLI_ORG = "ses_00000000000000000000000003"
const SESSION_CLI_PERSONAL = "ses_00000000000000000000000004"
const SESSION_CLI_BAD = "ses_00000000000000000000000005"
const SESSION_MISSING = "ses_00000000000000000000000006"
const SESSION_CLI_TENANT = "ses_00000000000000000000000007"
const SESSION_STALL = "ses_00000000000000000000000008"
const SESSION_OTHER = "ses_00000000000000000000000099"

type Deferred<T> = ReturnType<typeof Promise.withResolvers<T>>
type Claims = {
  iss: string
  env: "development"
  sub: string
  sid: string
  client_id: "kilo-cli"
  aud: "kilo-api" | "cloud-agent-next"
  scope: string
  exp: number
  org?: string
  serial: number
}
type Mint = { scope: string; resource: string | null; refresh: string | null; org: string | null; token?: string }
type CloudCall = {
  method: string
  path: string
  org: string | null
  header: string | null
  claims: Claims
}
type CliCall = { input: unknown; org: string | null; claims: Claims }
type Gate = { entered: Deferred<void>; release: Deferred<void> }
type PolicyMode = "permissive" | "hidden" | "brief" | "fail"
const Visibility = z.object({
  status: z.enum(["visible", "restricted", "unavailable"]),
  expiresAt: z.number().optional(),
})
const CliInput = z.object({ session_id: z.string().optional() })

function refresh(sid: string) {
  return (
    "kilo_rt_" +
    Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  )
}

function token(claims: Claims) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(claims)}.fixture`
}

function bearer(request: Request) {
  const value = request.headers.get("authorization")
  return value?.startsWith("Bearer ") ? value.slice("Bearer ".length) : undefined
}

function sessionInfo(id: string) {
  return {
    id,
    slug: id,
    projectID: "cloud-agent",
    directory: `/cloud-agent/sessions/${id}`,
    title: `Hosted ${id}`,
    version: "cloud-agent",
    time: { created: 100, updated: 200 },
  }
}

async function within<T>(promise: Promise<T>, label: string, ms = 10_000) {
  const timeout = Promise.withResolvers<never>()
  const timer = setTimeout(() => timeout.reject(new Error(`Timed out waiting for ${label}`)), ms)
  try {
    return await Promise.race([promise, timeout.promise])
  } finally {
    clearTimeout(timer)
  }
}

async function waitUntil(check: () => boolean, label: string, ms = 5_000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await Bun.sleep(5)
  }
}

async function runChild() {
  const root = process.env.KILO_SESSION_VISIBILITY_E2E_ROOT
  if (!root) throw new Error("Missing Session Visibility E2E root")
  const home = join(root, "home")
  const workspaceDir = join(root, "workspace")
  const dirs = {
    data: join(root, "data"),
    config: join(root, "config"),
    cache: join(root, "cache"),
    state: join(root, "state"),
    managed: join(root, "managed"),
  }
  await Promise.all([home, workspaceDir, ...Object.values(dirs)].map((dir) => mkdir(dir, { recursive: true })))
  expect(Bun.spawnSync(["git", "init", "-q", workspaceDir]).exitCode).toBe(0)

  Object.assign(process.env, {
    HOME: home,
    XDG_DATA_HOME: dirs.data,
    XDG_CONFIG_HOME: dirs.config,
    XDG_CACHE_HOME: dirs.cache,
    XDG_STATE_HOME: dirs.state,
    KILO_TEST_HOME: home,
    KILO_TEST_MANAGED_CONFIG_DIR: dirs.managed,
    KILO_DB: join(root, "kilo.sqlite"),
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_DISABLE_PRESENCE: "1",
    KILO_DISABLE_SESSION_INGEST: "true",
    KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace",
    KILO_DISABLE_DEFAULT_PLUGINS: "true",
    KILO_DISABLE_MODELS_FETCH: "1",
    KILO_EXPERIMENTAL_DISABLE_FILEWATCHER: "true",
    KILO_TELEMETRY_LEVEL: "off",
    KILO_SERVER_PASSWORD: PASSWORD,
  })
  for (const name of [
    "KILO_CONFIG",
    "KILO_CONFIG_CONTENT",
    "KILO_ORG_ID",
    "KILO_ORGANIZATION_ID",
    "KILO_ORGANIZATION_SCOPE",
  ]) {
    delete process.env[name]
  }
  if (windowMode || windowResolveMode) process.env.KILO_ORGANIZATION_SCOPE = "window"

  const accountRefresh = refresh(SID)
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const issuerState: { mints: Mint[]; tokens: Map<string, Claims>; serial: number } = {
    mints: [],
    tokens: new Map(),
    serial: 0,
  }
  const cliCalls: CliCall[] = []
  const cliRows: Record<string, { tenant: string | null; id?: string; responseOrganization?: string | null }> = {
    [SESSION_CLI_ORG]: { tenant: ORG_A },
    [SESSION_CLI_PERSONAL]: { tenant: null },
    [SESSION_CLI_BAD]: { tenant: ORG_A, id: SESSION_OTHER },
    [SESSION_CLI_TENANT]: { tenant: ORG_A, responseOrganization: ORG_B },
    [SESSION_STALL]: { tenant: ORG_A },
  }
  const policy: { mode: PolicyMode; generation: number } = { mode: "permissive", generation: 0 }
  const setPolicy = (mode: PolicyMode) => {
    policy.mode = mode
    policy.generation++
  }
  const policyGate: { gate?: Gate } = {}

  const issuer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/trpc/cliSessionsV2.get" && request.method === "GET") {
        const binding = issuerState.tokens.get(bearer(request) ?? "")
        if (!binding || binding.scope !== SESSION_READ_SCOPE || binding.aud !== "kilo-api") {
          return Response.json({ error: { data: { httpStatus: 401 } } }, { status: 401 })
        }
        const parsed = CliInput.safeParse(JSON.parse(url.searchParams.get("input") ?? "{}"))
        const raw = parsed.success ? { session_id: parsed.data.session_id ?? "" } : { session_id: "" }
        const id = raw.session_id
        cliCalls.push({ input: raw, org: binding.org ?? null, claims: binding })
        const row = cliRows[id]
        if (!row) {
          return Response.json({ error: { json: { data: { code: "NOT_FOUND", httpStatus: 404 } } } })
        }
        if ((binding.org ?? null) !== row.tenant) {
          return Response.json({ error: { json: { data: { code: "UNAUTHORIZED", httpStatus: 403 } } } })
        }
        return Response.json({
          result: {
            data: { json: { session_id: row.id ?? id, organization_id: row.responseOrganization ?? row.tenant } },
          },
        })
      }
      if (url.pathname === "/api/profile") {
        const binding = issuerState.tokens.get(bearer(request) ?? "")
        if (!binding || binding.scope !== PROFILE_SCOPE || binding.org !== undefined) {
          return new Response(null, { status: 401 })
        }
        const user = { id: SUBJECT, email: "visibility-e2e@example.invalid", name: "Visibility E2E" }
        if (url.searchParams.get("client_context") !== "v1") return Response.json({ user })
        return Response.json({
          user,
          organizations: [ORG_A, ORG_B].map((id) => ({
            id,
            name: `Organization ${id === ORG_A ? "A" : "B"}`,
            role: "member",
          })),
          hasPersonalAccount: true,
          clientContext: {
            status: "available",
            lockedOrganizationId: null,
            organizations: [ORG_A, ORG_B].map((id) => ({ id, managed: true })),
          },
        })
      }
      const org = /^\/api\/organizations\/([^/]+)\/policy\/permission$/.exec(url.pathname)?.at(1)
      if (org) {
        const binding = issuerState.tokens.get(bearer(request) ?? "")
        if (request.method !== "GET" || binding?.scope !== POLICY_SCOPE || binding.org !== org) {
          return new Response(null, { status: 403 })
        }
        if (policyGate.gate) {
          policyGate.gate.entered.resolve()
          await policyGate.gate.release.promise
          if (request.signal.aborted) return new Response(null, { status: 499 })
        }
        if (policy.mode === "fail") return new Response(null, { status: 503 })
        const base = {
          schema_version: 2,
          organization_id: org,
          revision: policy.generation + 1,
          max_age_seconds: policy.mode === "brief" ? 1 : 120,
          managed: true,
        }
        return Response.json(
          {
            ...base,
            policy: policy.mode === "hidden" ? { client_configuration: { hide_session_dollar_values: true } } : {},
          },
          { headers: { etag: `"visibility-${policy.generation}-${policy.mode}"` } },
        )
      }
      if (request.method !== "POST" || !request.headers.has("dpop")) return new Response(null, { status: 404 })
      const form = await request.formData()
      const field = (key: string) => {
        const value = form.get(key)
        return typeof value === "string" ? value : null
      }
      if (url.pathname === "/introspect") {
        if (form.get("token") !== accountRefresh) return Response.json({ active: false })
        return Response.json({
          active: true,
          iss: url.origin,
          sub: SUBJECT,
          sid: SID,
          client_id: "kilo-cli",
          token_type: "refresh_token",
          scope: [PROFILE_SCOPE, POLICY_SCOPE, READ_SCOPE, WRITE_SCOPE, SESSION_READ_SCOPE].join(" "),
          exp: Math.floor(Date.now() / 1000) + 600,
        })
      }
      if (url.pathname !== "/token") return new Response(null, { status: 404 })
      const scope = field("scope") ?? ""
      const orgParam = field("org")
      const attempt: Mint = {
        scope,
        org: orgParam,
        refresh: field("refresh_token"),
        resource: field("resource"),
      }
      issuerState.mints.push(attempt)
      const audience = scope.startsWith("cloud-agent-next:") ? "cloud-agent-next" : "kilo-api"
      if (
        attempt.refresh !== accountRefresh ||
        attempt.resource !== `urn:kilo:service:${audience}` ||
        ![PROFILE_SCOPE, POLICY_SCOPE, READ_SCOPE, WRITE_SCOPE, SESSION_READ_SCOPE].includes(scope)
      ) {
        return Response.json({ error: "invalid_target" }, { status: 400 })
      }
      const binding: Claims = {
        iss: url.origin,
        env: "development",
        sub: SUBJECT,
        sid: SID,
        client_id: "kilo-cli",
        aud: audience,
        scope,
        exp: Math.floor(Date.now() / 1000) + 600,
        ...(orgParam ? { org: orgParam } : {}),
        serial: ++issuerState.serial,
      }
      const access = token(binding)
      issuerState.tokens.set(access, binding)
      attempt.token = access
      const issued = { access_token: access, expires_in: 600, token_type: "Bearer", scope }
      return Response.json({ ...issued, issued_tokens: [{ ...issued, audience }] })
    },
  })

  const hostedRows: Record<string, { tenant: string | null }> = {
    [SESSION_ORG]: { tenant: ORG_A },
    [SESSION_PERSONAL]: { tenant: null },
  }
  const cloudCalls: CloudCall[] = []
  const receiverGate: { id?: string; gate?: Gate } = {}
  const receiver = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const access = bearer(request)
      const binding = access ? issuerState.tokens.get(access) : undefined
      if (!access || !binding) return new Response(null, { status: 401 })
      const header = request.headers.get("x-kilocode-organizationid")
      const org = binding.org ?? null
      if (org !== header) return Response.json({ error: "organization_mismatch" }, { status: 403 })
      if (binding.scope !== READ_SCOPE) return new Response(null, { status: 403 })
      cloudCalls.push({ method: request.method, path: url.pathname, org, header, claims: binding })
      const id = /^\/kilo\/session\/([^/]+)$/.exec(url.pathname)?.at(1)
      if (!id) return new Response(null, { status: 404 })
      if (receiverGate.id === id && receiverGate.gate) {
        receiverGate.gate.entered.resolve()
        await receiverGate.gate.release.promise
        if (request.signal.aborted) return new Response(null, { status: 499 })
      }
      const row = hostedRows[id]
      if (!row || row.tenant !== org) {
        return Response.json({ error: "KILO_SESSION_NOT_FOUND" }, { status: 404 })
      }
      return Response.json(sessionInfo(id))
    },
  })

  Object.assign(process.env, {
    KILO_CLI_UTS_DEV_ISSUER: issuer.url.origin,
    KILO_CLI_UTS_DEV_PROFILE: issuer.url.origin + "/api/profile",
    KILO_API_URL: issuer.url.origin,
    CLOUD_AGENT_NEXT_BASE_URL: receiver.url.origin,
    KILO_WEB_APP_URL: receiver.url.origin,
  })

  let listener: Awaited<ReturnType<(typeof import("../../../src/server/server"))["Server"]["listen"]>> | undefined
  try {
    const [{ accountLocation }, { fileCredentials }, { withAccountStore }, { serveAccount }, { Server }] =
      await Promise.all([
        import("../../../src/kilocode/account/local"),
        import("../../../src/kilocode/account/file"),
        import("../../../src/kilocode/account/store"),
        import("../../../src/kilocode/account/serve"),
        import("../../../src/server/server"),
      ])
    const location = accountLocation()
    expect(location.dir.startsWith(root)).toBe(true)
    const factory = fileCredentials(location.dir)
    await withAccountStore(
      location.dir,
      location.env,
      async (store) => {
        store.verify(SUBJECT)
        await store.write({
          phase: "active",
          grant: { sub: SUBJECT, sid: SID, key, refresh: accountRefresh },
        })
        if (windowMode || windowResolveMode) store.rememberWindowOrganization(SUBJECT, ORG_A)
      },
      undefined,
      async () => ({ name: "file", factory }),
    )

    if (windowResolveMode) {
      const [{ Effect }, { Auth }, { TestConfig }, { resolve }] = await Promise.all([
        import("effect"),
        import("../../../src/auth"),
        import("../../fixture/config"),
        import("../../../src/kilocode/permission/managed-context"),
      ])
      const auth = await Effect.runPromise(Auth.Service.pipe(Effect.provide(Auth.defaultLayer)))
      const state = await Effect.runPromise(resolve(auth, TestConfig.make(), ORG_A))
      expect(state.status).toBe("active")
      if (state.status === "active") {
        expect(state.organization).toBe(ORG_A)
        expect(state.policy.policy.client_configuration?.hide_session_dollar_values).toBeUndefined()
      }
      expect(serveAccount.windowScope()).toBe(`org:${ORG_A}`)
      return
    }

    listener = await Server.listen({ hostname: "127.0.0.1", port: 0 })
    const authorization = `Basic ${Buffer.from(`kilo:${PASSWORD}`).toString("base64")}`
    const host = (path: string, method = "GET", payload?: object) =>
      fetch(new URL(path, listener!.url), {
        method,
        headers: {
          authorization,
          "content-type": "application/json",
          "x-kilo-directory": workspaceDir,
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(15_000),
      })
    const select = (org: string | null) => host("/kilo/organization?scope=policy", "POST", { organizationId: org })
    const reload = () => host("/instance/reload", "POST", {})
    const visibility = async (id: string) => {
      const response = await host(`/kilocode/session-visibility/cloud/${id}`)
      expect(response.status, await response.clone().text()).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      return Visibility.parse(await response.json())
    }
    const choose = async (org: string | null) => {
      const response = await select(org)
      expect(response.status, await response.clone().text()).toBe(200)
      expect(await response.json()).toBe(true)
      return true
    }
    const sync = async () => {
      const response = await reload()
      expect(response.status, await response.clone().text()).toBe(200)
    }

    if (windowMode) {
      setPolicy("hidden")
      expect(serveAccount.windowScope()).toBe("inherited")
      expect(await visibility(SESSION_ORG)).toEqual({ status: "restricted" })
      expect(serveAccount.windowScope()).toBe(`org:${ORG_A}`)

      setPolicy("brief")
      await sync()
      const warmNow = Date.now()
      const warm = await visibility(SESSION_ORG)
      expect(warm.status).toBe("visible")
      expect(warm.expiresAt).toBeGreaterThan(warmNow)
      expect(warm.expiresAt).toBeLessThanOrEqual(warmNow + 2_000)
      await Bun.sleep(1_200)

      const gate: Gate = {
        entered: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
      }
      policyGate.gate = gate
      try {
        const pending = visibility(SESSION_ORG)
        await within(gate.entered.promise, "blocked policy refresh")
        const switching = choose(null)
        await waitUntil(() => serveAccount.windowScope() === "personal", "window organization switch")
        gate.release.resolve()
        const [switched, raced] = await Promise.all([
          within(switching, "window organization switch"),
          within(pending, "switched window visibility read"),
        ])
        expect(switched).toBe(true)
        expect(raced).toEqual({ status: "unavailable" })
      } finally {
        gate.release.resolve()
        policyGate.gate = undefined
      }
      return
    }

    await choose(null)
    const personalNow = Date.now()
    const personal = await visibility(SESSION_PERSONAL)
    expect(personal.status).toBe("visible")
    expect(personal.expiresAt).toBeGreaterThan(personalNow)
    expect(personal.expiresAt).toBeLessThanOrEqual(personalNow + 61_000)
    expect(cloudCalls.at(-1)).toMatchObject({
      method: "GET",
      path: `/kilo/session/${SESSION_PERSONAL}`,
      org: null,
      header: null,
    })
    expect(cloudCalls.at(-1)?.claims).not.toHaveProperty("org")

    expect(await visibility(SESSION_ORG)).toEqual({ status: "unavailable" })

    const cliPersonalNow = Date.now()
    const cliPersonal = await visibility(SESSION_CLI_PERSONAL)
    expect(cliPersonal.status).toBe("visible")
    expect(cliPersonal.expiresAt).toBeGreaterThan(cliPersonalNow)
    expect(cliPersonal.expiresAt).toBeLessThanOrEqual(cliPersonalNow + 61_000)
    expect(cliCalls.at(-1)).toMatchObject({ input: { session_id: SESSION_CLI_PERSONAL }, org: null })
    expect(cliCalls.at(-1)?.claims.scope).toBe(SESSION_READ_SCOPE)
    expect(cliCalls.at(-1)?.claims).not.toHaveProperty("org")

    setPolicy("permissive")
    await choose(ORG_A)
    await sync()
    const hostedNow = Date.now()
    const hosted = await visibility(SESSION_ORG)
    expect(hosted.status).toBe("visible")
    expect(hosted.expiresAt).toBeGreaterThan(hostedNow)
    expect(hosted.expiresAt).toBeLessThanOrEqual(hostedNow + 61_000)
    expect(cloudCalls.at(-1)).toMatchObject({
      method: "GET",
      path: `/kilo/session/${SESSION_ORG}`,
      org: ORG_A,
      header: ORG_A,
    })
    expect(cloudCalls.at(-1)?.claims).toMatchObject({ scope: READ_SCOPE, org: ORG_A })

    const cliNow = Date.now()
    const cli = await visibility(SESSION_CLI_ORG)
    expect(cli.status).toBe("visible")
    expect(cli.expiresAt).toBeGreaterThan(cliNow)
    expect(cli.expiresAt).toBeLessThanOrEqual(cliNow + 61_000)
    expect(cliCalls.at(-1)).toMatchObject({ input: { session_id: SESSION_CLI_ORG }, org: ORG_A })
    expect(cliCalls.at(-1)?.claims).toMatchObject({ scope: SESSION_READ_SCOPE, org: ORG_A })

    expect(await visibility(SESSION_CLI_BAD)).toEqual({ status: "unavailable" })
    expect(await visibility(SESSION_CLI_TENANT)).toEqual({ status: "unavailable" })

    const stalledGate: Gate = {
      entered: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    }
    receiverGate.id = SESSION_STALL
    receiverGate.gate = stalledGate
    try {
      const started = Date.now()
      const stalled = visibility(SESSION_STALL)
      await within(stalledGate.entered.promise, "stalled hosted visibility read")
      const bounded = await within(stalled, "bounded hosted visibility fallback", 8_000)
      const elapsed = Date.now() - started
      expect(bounded.status).toBe("visible")
      expect(elapsed).toBeGreaterThanOrEqual(2_500)
      expect(elapsed).toBeLessThan(8_000)
      expect(cliCalls.at(-1)).toMatchObject({ input: { session_id: SESSION_STALL }, org: ORG_A })
    } finally {
      stalledGate.release.resolve()
      receiverGate.id = undefined
      receiverGate.gate = undefined
    }

    setPolicy("hidden")
    await sync()
    expect(await visibility(SESSION_ORG)).toEqual({ status: "restricted" })
    expect(await visibility(SESSION_CLI_ORG)).toEqual({ status: "restricted" })

    setPolicy("permissive")
    await choose(ORG_B)
    await sync()
    expect(await visibility(SESSION_ORG)).toEqual({ status: "unavailable" })
    expect(await visibility(SESSION_MISSING)).toEqual({ status: "unavailable" })

    const fallbackCalls = cloudCalls.length
    const personalFallback = await visibility(SESSION_PERSONAL)
    expect(personalFallback.status).toBe("visible")
    expect(personalFallback.expiresAt).toBeGreaterThan(Date.now())
    const fallbackAttempts = cloudCalls.slice(fallbackCalls)
    expect(fallbackAttempts).toHaveLength(2)
    expect(fallbackAttempts[0]).toMatchObject({ path: `/kilo/session/${SESSION_PERSONAL}`, org: ORG_B, header: ORG_B })
    expect(fallbackAttempts[1]).toMatchObject({ path: `/kilo/session/${SESSION_PERSONAL}`, org: null, header: null })
    expect(fallbackAttempts[1]?.claims).not.toHaveProperty("org")

    setPolicy("hidden")
    await choose(ORG_A)
    await sync()
    expect(await visibility(SESSION_ORG)).toEqual({ status: "restricted" })
    await choose(null)
    expect(await visibility(SESSION_ORG)).toEqual({ status: "unavailable" })
    expect(await visibility(SESSION_PERSONAL)).toMatchObject({ status: "visible" })

    setPolicy("brief")
    await choose(ORG_A)
    await sync()
    const briefNow = Date.now()
    const brief = await visibility(SESSION_ORG)
    expect(brief.status).toBe("visible")
    expect(brief.expiresAt).toBeGreaterThan(briefNow)
    expect(brief.expiresAt).toBeLessThanOrEqual(briefNow + 2_000)
    setPolicy("fail")
    await Bun.sleep(1_200)
    expect(await visibility(SESSION_ORG)).toEqual({ status: "unavailable" })

    setPolicy("hidden")
    await sync()
    const gate: Gate = {
      entered: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    }
    receiverGate.id = SESSION_ORG
    receiverGate.gate = gate
    const pending = visibility(SESSION_ORG)
    await within(gate.entered.promise, "blocked hosted visibility read")
    const beforeSwitch = `${serveAccount.revision()}:${serveAccount.windowScope()}`
    const switching = choose(null)
    await waitUntil(
      () => `${serveAccount.revision()}:${serveAccount.windowScope()}` !== beforeSwitch,
      "organization switch selection",
    )
    gate.release.resolve()
    const [switched, raced] = await Promise.all([
      within(switching, "organization switch"),
      within(pending, "switched visibility read"),
    ])
    expect(switched).toBe(true)
    expect(raced).toEqual({ status: "unavailable" })
    receiverGate.id = undefined
    receiverGate.gate = undefined

    const hostedReads = issuerState.mints.filter((mint) => mint.scope === READ_SCOPE)
    expect(hostedReads.some((mint) => mint.org === ORG_A)).toBe(true)
    expect(hostedReads.some((mint) => mint.org === ORG_B)).toBe(true)
    expect(hostedReads.some((mint) => mint.org === null)).toBe(true)
    expect(hostedReads.some((mint) => mint.token !== undefined)).toBe(true)
  } finally {
    await listener?.stop(true)
    await receiver.stop(true)
    await issuer.stop(true)
  }
}

if (childMode) {
  try {
    await runChild()
    console.log("KILO_SESSION_VISIBILITY_E2E_OK")
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
} else {
  const run = async (mode?: "window" | "window-resolve") => {
    const root = await mkdtemp(join(tmpdir(), "kilo-session-visibility-e2e-"))
    try {
      const child = Bun.spawn([process.execPath, "--conditions=browser", import.meta.path], {
        cwd: join(import.meta.dir, "../../.."),
        env: {
          ...process.env,
          HOME: join(root, "home"),
          XDG_DATA_HOME: join(root, "data"),
          XDG_CONFIG_HOME: join(root, "config"),
          XDG_CACHE_HOME: join(root, "cache"),
          XDG_STATE_HOME: join(root, "state"),
          KILO_DB: join(root, "kilo.sqlite"),
          KILO_SESSION_VISIBILITY_E2E_CHILD: "1",
          KILO_SESSION_VISIBILITY_E2E_ROOT: root,
          ...(mode === "window" ? { KILO_SESSION_VISIBILITY_E2E_WINDOW: "1" } : {}),
          ...(mode === "window-resolve" ? { KILO_SESSION_VISIBILITY_E2E_WINDOW_RESOLVE: "1" } : {}),
        },
        stdout: "pipe",
        stderr: "pipe",
      })
      const killed = setTimeout(() => child.kill(), 60_000)
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      clearTimeout(killed)
      expect(exit, stderr || stdout).toBe(0)
      expect(stdout).toContain("KILO_SESSION_VISIBILITY_E2E_OK")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
  test.skipIf(process.platform === "win32")(
    "binds Cloud history visibility to the authorized viewer, session tenant, and managed policy",
    () => run(),
    65_000,
  )
  test.skipIf(process.platform === "win32")(
    "detects a window-scoped organization switch during policy refresh after startup adoption",
    () => run("window"),
    65_000,
  )
  test.skipIf(process.platform === "win32")(
    "resolves a fresh window-scoped process using its adopted stored window default",
    () => run("window-resolve"),
    65_000,
  )
}
