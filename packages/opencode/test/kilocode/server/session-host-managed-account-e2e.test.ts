import { expect, test } from "bun:test"
import { generateKeyPairSync, randomBytes } from "node:crypto"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const childMode = process.env.KILO_SESSION_HOST_MANAGED_E2E_CHILD === "1"
const ORG_A = "11111111-1111-4111-8111-111111111111"
const ORG_B = "22222222-2222-4222-8222-222222222222"
const PROFILE = "33333333-3333-4333-8333-333333333333"
const OPERATION = "44444444-4444-4444-8444-444444444444"
const WORKSPACE = "worktree_55555555-5555-4555-8555-555555555555"
const SESSION = "ses_00000000000000000000000001"
const SUBJECT = "managed-session-host-e2e"
const SID = "66666666-6666-4666-8666-666666666666"
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const READ_SCOPE = "cloud-agent-next:sessions.read"
const WRITE_SCOPE = "cloud-agent-next:sessions.write"
const PASSWORD = "managed-session-host-e2e"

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
type Mint = {
  scope: string
  resource: string | null
  refresh: string | null
  org: string | null
  token?: string
}
type Gate = {
  scope: string
  org: string
  entered: Deferred<void>
  release: Deferred<void>
  finished: Deferred<void>
}
type Refusal = { scope: string; org: string; code: "invalid_scope" | "interaction_required" }
type CloudCall = {
  method: string
  procedure: string
  org: string | null
  header: string | null
  token: string
  claims: Claims
  input: unknown
}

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

function claims(value: string): Claims {
  return JSON.parse(Buffer.from(value.split(".").at(1) ?? "", "base64url").toString()) as Claims
}

function bearer(request: Request) {
  const value = request.headers.get("authorization")
  return value?.startsWith("Bearer ") ? value.slice("Bearer ".length) : undefined
}

function input(url: URL, request: Request, body: string) {
  if (request.method === "GET") return JSON.parse(url.searchParams.get("input") ?? "{}") as unknown
  return JSON.parse(body || "{}") as unknown
}

function workspace(org: string | null) {
  return {
    workspaceId: WORKSPACE,
    userId: SUBJECT,
    organizationId: org,
    name: "Managed E2E workspace",
    repositoryProvider: "github",
    gitUrl: "https://github.com/Kilo-Org/kilocode",
    gitBranch: "main",
    profileId: PROFILE,
    deletionState: "active",
    created: 100,
    updated: 200,
    lastActivity: 300,
    sessions: [
      {
        kiloSessionId: SESSION,
        cloudAgentSessionId: "cloud-managed-e2e",
        workspaceId: WORKSPACE,
        userId: SUBJECT,
        organizationId: org,
        title: "Root chat",
        gitUrl: "https://github.com/Kilo-Org/kilocode",
        gitBranch: "main",
        profileId: PROFILE,
        createdOnPlatform: "agent-manager",
        created: 100,
        updated: 200,
      },
    ],
    nextSessionCursor: null,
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

async function runChild() {
  const root = process.env.KILO_SESSION_HOST_MANAGED_E2E_ROOT
  if (!root) throw new Error("Missing managed Session Host E2E root")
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

  const accountRefresh = refresh(SID)
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const issuerState: {
    attempts: Mint[]
    mints: Required<Mint>[]
    tokens: Map<string, Claims>
    serial: number
    gate?: Gate
    refusal?: Refusal
  } = { attempts: [], mints: [], tokens: new Map(), serial: 0 }

  const issuer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/profile") {
        const access = bearer(request)
        const binding = access ? issuerState.tokens.get(access) : undefined
        if (!binding || binding.scope !== PROFILE_SCOPE || binding.org !== undefined) {
          return new Response(null, { status: 401 })
        }
        const user = { id: SUBJECT, email: "managed-e2e@example.invalid", name: "Managed E2E" }
        if (url.searchParams.get("client_context") !== "v1") return Response.json({ user })
        const organizations = [ORG_A, ORG_B].map((id) => ({ id, name: `Organization ${id === ORG_A ? "A" : "B"}`, role: "member" }))
        return Response.json({
          user,
          organizations,
          hasPersonalAccount: true,
          clientContext: {
            status: "available",
            lockedOrganizationId: null,
            organizations: [ORG_A, ORG_B].map((id) => ({ id, managed: true })),
          },
        })
      }
      const policy = /^\/api\/organizations\/([^/]+)\/policy\/permission$/.exec(url.pathname)?.at(1)
      if (policy) {
        const access = bearer(request)
        const binding = access ? issuerState.tokens.get(access) : undefined
        if (request.method !== "GET" || binding?.scope !== POLICY_SCOPE || binding.org !== policy) {
          return new Response(null, { status: 403 })
        }
        return Response.json(
          {
            schema_version: 2,
            organization_id: policy,
            revision: 1,
            max_age_seconds: 60,
            managed: true,
            policy: {},
          },
          { headers: { etag: '"managed-session-host-e2e"' } },
        )
      }
      if (request.method !== "POST" || !request.headers.has("dpop")) return new Response(null, { status: 404 })
      const form = await request.formData()
      if (url.pathname === "/introspect") {
        if (form.get("token") !== accountRefresh) return Response.json({ active: false })
        return Response.json({
          active: true,
          iss: url.origin,
          sub: SUBJECT,
          sid: SID,
          client_id: "kilo-cli",
          token_type: "refresh_token",
          scope: [PROFILE_SCOPE, READ_SCOPE, WRITE_SCOPE].join(" "),
          exp: Math.floor(Date.now() / 1000) + 600,
        })
      }
      if (url.pathname !== "/token") return new Response(null, { status: 404 })

      const scope = String(form.get("scope") ?? "")
      const org = typeof form.get("org") === "string" ? String(form.get("org")) : null
      const attempt: Mint = {
        scope,
        org,
        refresh: typeof form.get("refresh_token") === "string" ? String(form.get("refresh_token")) : null,
        resource: typeof form.get("resource") === "string" ? String(form.get("resource")) : null,
      }
      issuerState.attempts.push(attempt)
      const audience = scope.startsWith("cloud-agent-next:") ? "cloud-agent-next" : "kilo-api"
      if (
        attempt.refresh !== accountRefresh ||
        attempt.resource !== `urn:kilo:service:${audience}` ||
        ![PROFILE_SCOPE, POLICY_SCOPE, READ_SCOPE, WRITE_SCOPE].includes(scope)
      ) {
        return Response.json({ error: "invalid_target" }, { status: 400 })
      }

      const gate = issuerState.gate?.scope === scope && issuerState.gate.org === org ? issuerState.gate : undefined
      if (gate) {
        issuerState.gate = undefined
        gate.entered.resolve()
        await gate.release.promise
        if (request.signal.aborted) {
          gate.finished.resolve()
          return new Response(null, { status: 499 })
        }
      }
      const refusal = issuerState.refusal?.scope === scope && issuerState.refusal.org === org ? issuerState.refusal : undefined
      if (refusal) {
        issuerState.refusal = undefined
        gate?.finished.resolve()
        return Response.json({ error: refusal.code }, { status: 400 })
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
        ...(org ? { org } : {}),
        serial: ++issuerState.serial,
      }
      const access = token(binding)
      issuerState.tokens.set(access, binding)
      issuerState.mints.push({ ...attempt, token: access })
      gate?.finished.resolve()
      const issued = { access_token: access, expires_in: 600, token_type: "Bearer", scope }
      return Response.json({ ...issued, issued_tokens: [{ ...issued, audience }] })
    },
  })

  const cloud = { calls: [] as CloudCall[] }
  const receiver = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const access = bearer(request)
      if (!access) return new Response(null, { status: 401 })
      const binding = issuerState.tokens.get(access)
      if (!binding) return new Response(null, { status: 401 })
      const header = request.headers.get("x-kilocode-organizationid")
      if ((binding.org ?? null) !== header) return Response.json({ error: "organization_mismatch" }, { status: 403 })
      if (request.method === "GET" && binding.scope !== READ_SCOPE) return new Response(null, { status: 403 })
      if (request.method === "POST" && binding.scope !== WRITE_SCOPE) return new Response(null, { status: 403 })
      const procedure = url.pathname.replace(/^\/trpc\//, "")
      const body = request.method === "POST" ? await request.text() : ""
      const value = input(url, request, body)
      cloud.calls.push({ method: request.method, procedure, org: binding.org ?? null, header, token: access, claims: binding, input: value })
      const result = (data: unknown) => Response.json({ result: { data } })
      if (procedure === "listHostedWorkspaceProfiles") {
        return result({
          personalProfiles: [],
          organizationProfiles: [
            {
              id: PROFILE,
              name: "Organization profile",
              description: null,
              ownerType: "organization",
              isPersonalDefault: false,
              isOrganizationDefault: true,
            },
          ],
          personalDefaultProfileId: null,
          organizationDefaultProfileId: PROFILE,
          effectiveDefaultProfileId: PROFILE,
        })
      }
      if (procedure === "createHostedWorkspace") {
        return result({
          workspaceId: WORKSPACE,
          cloudAgentSessionId: "cloud-managed-e2e",
          kiloSessionId: SESSION,
          replayed: false,
        })
      }
      if (procedure === "listHostedWorkspaces") {
        return result({ items: [workspace(binding.org ?? null)], nextCursor: null })
      }
      if (procedure === "getHostedWorkspace") return result(workspace(binding.org ?? null))
      return new Response(null, { status: 404 })
    },
  })

  Object.assign(process.env, {
    KILO_CLI_UTS_DEV_ISSUER: issuer.url.origin,
    KILO_CLI_UTS_DEV_PROFILE: issuer.url.origin + "/api/profile",
    KILO_API_URL: issuer.url.origin,
    CLOUD_AGENT_NEXT_BASE_URL: receiver.url.origin,
    KILO_WEB_APP_URL: receiver.url.origin,
  })

  let listener: Awaited<ReturnType<typeof import("../../../src/server/server")["Server"]["listen"]>> | undefined
  try {
    const [{ accountLocation }, { fileCredentials }, { withAccountStore }, { Server }] = await Promise.all([
      import("../../../src/kilocode/account/local"),
      import("../../../src/kilocode/account/file"),
      import("../../../src/kilocode/account/store"),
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
      },
      undefined,
      async () => ({ name: "file", factory }),
    )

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
    const select = (org: string) => host("/kilo/organization?scope=policy", "POST", { organizationId: org })
    const profiles = (org: string) => host(`/kilocode/session-host/workspace/profiles?organizationID=${org}`)

    const selectedA = await select(ORG_A)
    expect(selectedA.status, await selectedA.clone().text()).toBe(200)
    expect(await selectedA.json()).toBe(true)

    const profilesA = await profiles(ORG_A)
    expect(profilesA.status, await profilesA.clone().text()).toBe(200)
    expect(await profilesA.json()).toMatchObject({
      organizationProfiles: [{ id: PROFILE, ownerType: "organization" }],
      organizationDefaultProfileID: PROFILE,
      effectiveDefaultProfileID: PROFILE,
    })
    const profileCall = cloud.calls.at(-1)
    expect(profileCall).toMatchObject({
      procedure: "listHostedWorkspaceProfiles",
      org: ORG_A,
      header: ORG_A,
      input: { kilocodeOrganizationId: ORG_A },
      claims: { org: ORG_A, scope: READ_SCOPE },
    })
    expect(issuerState.mints.some((mint) => mint.scope === READ_SCOPE && mint.org === ORG_A && mint.token === profileCall?.token)).toBe(true)

    const createBody = {
      repository: { type: "github", repo: "Kilo-Org/kilocode", branch: "main" },
      profile: { id: PROFILE },
      agent: { mode: "build", model: "test/fake" },
      operationKey: OPERATION,
      organizationID: ORG_A,
    }
    const created = await host("/kilocode/session-host/workspace", "POST", createBody)
    expect(created.status, await created.clone().text()).toBe(200)
    expect(await created.json()).toMatchObject({
      workspace: { providerID: "kilo-cloud", workspaceID: WORKSPACE },
      session: { providerID: "kilo-cloud", sessionID: SESSION },
      replayed: false,
    })
    expect(cloud.calls.at(-1)).toMatchObject({
      method: "POST",
      procedure: "createHostedWorkspace",
      org: ORG_A,
      header: ORG_A,
      input: {
        operationKey: OPERATION,
        repository: { type: "github", repo: "Kilo-Org/kilocode", branch: "main" },
        profile: { id: PROFILE },
        options: { kilocodeOrganizationId: ORG_A },
      },
      claims: { org: ORG_A, scope: WRITE_SCOPE },
    })

    const listed = await host(`/kilocode/session-host/workspace?organizationID=${ORG_A}`)
    expect(listed.status, await listed.clone().text()).toBe(200)
    expect(await listed.json()).toMatchObject({ items: [{ id: { workspaceID: WORKSPACE }, profileID: PROFILE }] })
    expect(cloud.calls.at(-1)).toMatchObject({
      procedure: "listHostedWorkspaces",
      org: ORG_A,
      header: ORG_A,
      input: {},
      claims: { org: ORG_A, scope: READ_SCOPE },
    })
    const read = await host(`/kilocode/session-host/workspace/kilo-cloud/${WORKSPACE}?organizationID=${ORG_A}`)
    expect(read.status, await read.clone().text()).toBe(200)
    expect(await read.json()).toMatchObject({ id: { workspaceID: WORKSPACE }, profileID: PROFILE })
    expect(cloud.calls.at(-1)).toMatchObject({
      procedure: "getHostedWorkspace",
      org: ORG_A,
      header: ORG_A,
      input: { workspaceId: WORKSPACE },
      claims: { org: ORG_A, scope: READ_SCOPE },
    })

    const mismatchCloud = cloud.calls.length
    const mismatchIssuer = issuerState.attempts.length
    const mismatch = await profiles(ORG_B)
    expect(mismatch.status).toBe(400)
    expect(await mismatch.json()).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "organization_mismatch",
      message: expect.stringContaining(ORG_B),
    })
    expect(cloud.calls).toHaveLength(mismatchCloud)
    expect(issuerState.attempts).toHaveLength(mismatchIssuer)

    const gate: Gate = {
      scope: READ_SCOPE,
      org: ORG_A,
      entered: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
      finished: Promise.withResolvers<void>(),
    }
    issuerState.gate = gate
    const staleCloud = cloud.calls.length
    const pending = profiles(ORG_A)
    await within(gate.entered.promise, "blocked organization A hosted mint")
    const selectedB = await select(ORG_B)
    expect(selectedB.status, await selectedB.clone().text()).toBe(200)
    expect(await selectedB.json()).toBe(true)
    const cancelled = await within(pending, "cancelled organization A profile request")
    expect(cancelled.status).not.toBe(200)
    expect(cloud.calls).toHaveLength(staleCloud)
    gate.release.resolve()
    await within(gate.finished.promise, "blocked issuer handler cleanup")

    const profilesB = await profiles(ORG_B)
    expect(profilesB.status, await profilesB.clone().text()).toBe(200)
    await profilesB.body?.cancel()
    const profileBCall = cloud.calls.at(-1)
    expect(profileBCall).toMatchObject({
      procedure: "listHostedWorkspaceProfiles",
      org: ORG_B,
      header: ORG_B,
      input: { kilocodeOrganizationId: ORG_B },
      claims: { org: ORG_B, scope: READ_SCOPE },
    })
    const tokensA = new Set(cloud.calls.filter((call) => call.org === ORG_A).map((call) => call.token))
    const tokensB = new Set(cloud.calls.filter((call) => call.org === ORG_B).map((call) => call.token))
    expect(tokensA.size).toBeGreaterThan(0)
    expect(tokensB.size).toBeGreaterThan(0)
    expect([...tokensA].some((value) => tokensB.has(value))).toBe(false)

    const personal = await host("/kilocode/session-host/workspace?personal=true")
    expect(personal.status, await personal.clone().text()).toBe(200)
    expect(await personal.json()).toMatchObject({ items: [{ id: { workspaceID: WORKSPACE }, organizationID: null }] })
    const personalCall = cloud.calls.at(-1)
    expect(personalCall).toMatchObject({
      procedure: "listHostedWorkspaces",
      org: null,
      header: null,
      input: {},
      claims: { scope: READ_SCOPE },
    })
    expect(personalCall?.claims).not.toHaveProperty("org")

    issuerState.refusal = { scope: READ_SCOPE, org: ORG_B, code: "invalid_scope" }
    const rejectedCloud = cloud.calls.length
    const rejectedIssuer = issuerState.attempts.length
    const rejected = await profiles(ORG_B)
    expect(rejected.status).toBe(400)
    expect(await rejected.json()).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "organization_sign_in_required",
      message: expect.stringContaining("Authorize the selected organization"),
    })
    expect(cloud.calls).toHaveLength(rejectedCloud)
    expect(issuerState.attempts.slice(rejectedIssuer)).toEqual([
      expect.objectContaining({ scope: READ_SCOPE, org: ORG_B, refresh: accountRefresh }),
    ])

    const hosted = issuerState.mints.filter((mint) => mint.scope === READ_SCOPE || mint.scope === WRITE_SCOPE)
    expect(new Set(hosted.map((mint) => mint.token)).size).toBe(hosted.length)
    expect(hosted.some((mint) => mint.org === ORG_A)).toBe(true)
    expect(hosted.some((mint) => mint.org === ORG_B)).toBe(true)
    expect(hosted.some((mint) => mint.org === null)).toBe(true)
  } finally {
    await listener?.stop(true)
    await receiver.stop(true)
    await issuer.stop(true)
  }
}

if (childMode) {
  try {
    await runChild()
    console.log("KILO_SESSION_HOST_MANAGED_E2E_OK")
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
} else {
  test.skipIf(process.platform === "win32")(
    "uses the real managed account, UTS, TCP Session Host, and Cloud path for organization workspaces",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "kilo-session-host-managed-e2e-"))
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
            KILO_SESSION_HOST_MANAGED_E2E_CHILD: "1",
            KILO_SESSION_HOST_MANAGED_E2E_ROOT: root,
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
        expect(stdout).toContain("KILO_SESSION_HOST_MANAGED_E2E_OK")
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
    65_000,
  )
}
