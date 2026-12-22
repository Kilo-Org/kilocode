import { afterAll, beforeAll, expect, test } from "bun:test"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js"
import { Effect } from "effect"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import contract from "../../../kilo-gateway/test/fixtures/permission-policy-v2.json"
import customer from "../../../kilo-gateway/test/fixtures/customer-shell-layers.json"
import { fileCredentials } from "../../src/kilocode/account/file"
import { accountLocation } from "../../src/kilocode/account/local"
import { withAccountStore } from "../../src/kilocode/account/store"
import { cliIt } from "../lib/cli-process"
import { pollWithTimeout } from "../lib/effect"
import { testProviderConfig } from "../lib/test-provider"

const linux = test.skipIf(process.platform !== "linux")
const entry = join(import.meta.dir, "../../src/index.ts")
let issuer = ""
let profile = ""
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const policyTokens = new Map<string, string>()
const policies = new Map<string, (req: Request) => Response>()
let authorizing: PromiseWithResolvers<void> | undefined
let authorizeRequests = 0

const grants = new Map<string, { sub: string; sid: string; org?: string }>()
const subjects = new Map<string, string>()
const emails = new Map<string, string>()
const devices = new Map<string, { scope: string; org?: string }>()
let deviceSubject: string | undefined
let devicePolicySid: string | undefined
// The subject of the newest personal device grant, so an organization approval in the same sign-in binds to it.
let signedInSubject: string | undefined
let organizationDenied = false
let defaultOrg: string | undefined
let revokes = 0
let inactive = false
let lockedOrg: string | undefined
let personalDisabled = false
let profileSubjectOverride: string | undefined
let profileGate: { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined

function token(sub: string, sid: string, org?: string, scope = org ? POLICY_SCOPE : PROFILE_SCOPE) {
  const jwt =
    "eyJ9." +
    Buffer.from(
      JSON.stringify({
        iss: issuer,
        env: "development",
        client_id: "kilo-cli",
        sub,
        sid,
        aud: "kilo-api",
        scope,
        ...(org && { org }),
        exp: Math.floor(Date.now() / 1000) + 600,
      }),
    ).toString("base64url") +
    ".c2ln"
  subjects.set(jwt, sub)
  if (org) policyTokens.set(jwt, org)
  return jwt
}

function access(sub: string, sid: string, org?: string, scope?: string) {
  const jwt = token(sub, sid, org, scope)
  const data = {
    access_token: jwt,
    expires_in: 600,
    token_type: "Bearer",
    scope: scope ?? (org ? POLICY_SCOPE : PROFILE_SCOPE),
  }
  return { ...data, issued_tokens: [{ ...data, audience: "kilo-api" }] }
}

const servers: Array<{ stop(closeActiveConnections?: boolean): void }> = []

/** Bind the issuer on a private port and register it for cleanup before any later setup can fail. */
function startIssuer() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/authorize") {
        authorizeRequests++
        if (authorizing) {
          authorizing.resolve()
          return new Response("Awaiting organization approval")
        }
      }
      const form = new URLSearchParams(await req.text())
      if (path === "/device_authorization") {
        const deviceCode = "code_" + randomUUID()
        devices.set(deviceCode, { scope: form.get("scope") ?? "", org: form.get("org") ?? undefined })
        return Response.json({
          device_code: deviceCode,
          user_code: "BCDF-GHJK",
          verification_uri: issuer + "/device",
          interval: 1,
          expires_in: 60,
        })
      }
      if (path === "/introspect") {
        const grant = grants.get(form.get("token") ?? "")
        if (!grant || inactive) return Response.json({ active: false })
        return Response.json({
          active: true,
          iss: issuer,
          client_id: "kilo-cli",
          token_type: "refresh_token",
          scope: PROFILE_SCOPE,
          sub: grant.sub,
          sid: grant.sid,
          exp: Math.floor(Date.now() / 1000) + 600,
        })
      }
      if (path === "/revoke") {
        revokes++
        return new Response(null, { status: 200 })
      }
      expect(path).toBe("/token")
      expect(req.headers.get("DPoP")).toBeTruthy()
      if (form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
        const pending = devices.get(form.get("device_code") ?? "")
        if (!pending) throw new Error("Unknown device code")
        if (pending.org) {
          expect(form.get("scope")).toBe(POLICY_SCOPE)
          if (organizationDenied) return Response.json({ error: "access_denied" }, { status: 400 })
          const subject = deviceSubject ?? signedInSubject
          if (!subject) throw new Error("No device subject was configured")
          const sid = randomUUID()
          devicePolicySid = sid
          const refresh =
            "kilo_rt_" +
            Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
            randomBytes(32).toString("base64url")
          grants.set(refresh, { sub: subject, sid, org: pending.org })
          return Response.json({
            ...access(subject, sid, pending.org),
            refresh_token: refresh,
            refresh_token_expires_in: 2_592_000,
          })
        }
        expect(form.get("scope")).toBe(PROFILE_SCOPE)
        const sid = randomUUID()
        const sub = "synthetic-" + randomUUID()
        signedInSubject = sub
        emails.set(sub, sub + "@example.invalid")
        const refresh =
          "kilo_rt_" +
          Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
          randomBytes(32).toString("base64url")
        grants.set(refresh, { sub, sid })
        return Response.json({
          ...access(sub, sid),
          refresh_token: refresh,
          refresh_token_expires_in: 2_592_000,
        })
      }
      const grant = grants.get(form.get("refresh_token") ?? "")
      expect(grant).toBeDefined()
      // This issuer predates silent organization mints, so the account grant cannot mint a policy credential.
      if (!grant?.org && form.get("scope") === POLICY_SCOPE)
        return Response.json({ error: "invalid_scope" }, { status: 400 })
      // An org-bound grant can mint the profile scope, but this issuer predates the organization balance read.
      if (grant?.org && form.get("scope") === PROFILE_SCOPE)
        return Response.json(access(grant.sub, grant.sid, grant.org, PROFILE_SCOPE))
      expect(form.get("scope")).toBe(grant?.org ? POLICY_SCOPE : PROFILE_SCOPE)
      return Response.json(access(grant!.sub, grant!.sid, grant!.org))
    },
  })
  servers.push(server)
  issuer = "http://127.0.0.1:" + server.port
}

function startProfile() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const path = url.pathname
      const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "")
      const org = policyTokens.get(bearer)
      if (org && path === `/api/organizations/${org}/policy/permission`) {
        const respond = policies.get(org)
        if (respond) return respond(req)
        return Response.json(
          { schema_version: 2, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
          { headers: { etag: '"policy"' } },
        )
      }
      if (path === "/api/profile/balance") {
        expect(subjects.get(bearer)).toBeDefined()
        if (url.searchParams.has("organizationId")) return Response.json({ error: "org_mismatch" }, { status: 403 })
        return Response.json({ balance: 0, isDepleted: false })
      }
      expect(path).toBe("/api/profile")
      const sub = subjects.get(bearer)
      expect(sub).toBeDefined()
      if (url.searchParams.get("client_context") === "v1") {
        if (profileGate) {
          const gate = profileGate
          gate.entered.resolve()
          await gate.release.promise
        }
        const known = [...new Set([...grants.values()].flatMap((grant) => (grant.org ? [grant.org] : [])))]
        return Response.json({
          user: { id: profileSubjectOverride ?? sub, email: emails.get(sub!), name: "Synthetic" },
          organizations: known.map((id) => ({ id, name: "Synthetic Org", role: "member" })),
          ...(defaultOrg && { selectedOrganizationId: defaultOrg }),
          hasPersonalAccount: !personalDisabled && !lockedOrg,
          clientContext: {
            status: "available",
            organizations: known.map((id) => ({ id, managed: true })),
            lockedOrganizationId: lockedOrg ?? null,
            ...(lockedOrg && { lockedOrganization: { name: "Required Organization", status: "available" } }),
          },
        })
      }
      return Response.json({ user: { id: sub, email: emails.get(sub!), name: "Synthetic" } })
    },
  })
  servers.push(server)
  profile = "http://127.0.0.1:" + server.port + "/api/profile"
}

beforeAll(() => {
  startIssuer()
  startProfile()
})

afterAll(() => {
  for (const server of servers) server.stop(true)
})

function environment(home: string) {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_DATA_HOME: join(home, "data"),
    KILO_TEST_HOME: home,
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_ISSUER: issuer,
    KILO_CLI_UTS_DEV_PROFILE: profile,
    KILO_CLI_UTS_DEV_GATEWAY: "http://127.0.0.1:1/api/v1",
    KILO_API_URL: "http://127.0.0.1:1",
    KILO_AI_GATEWAY_URL: "http://127.0.0.1:1/ignored",
    KILO_DISABLE_MODELS_FETCH: "1",
    KILO_DISABLE_DEFAULT_PLUGINS: "true",
    KILO_TELEMETRY_LEVEL: "off",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  }
}

function command(args: string[]) {
  return [process.execPath, "--conditions=browser", entry, ...args]
}

async function run(home: string, args: string[], stdin: "ignore" | "pipe" = "ignore") {
  const child = Bun.spawn(command(args), {
    cwd: home,
    env: environment(home),
    stdin,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { exit, stdout, stderr }
}

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

/** Runs under a real terminal so the approval prompt is interactive, like the CLI's actual sign-in. */
function runTerminal(home: string, args: string[]) {
  return Bun.spawn(["script", "-qec", command(args).map(quote).join(" "), "/dev/null"], {
    cwd: home,
    env: environment(home),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
}

function terminalInput(home: string, args: string[], answer: string) {
  const child = runTerminal(home, args)
  child.stdin.write(answer)
  child.stdin.flush()
  return child
}

async function settle(child: Bun.Subprocess<"pipe", "pipe", "pipe">) {
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { exit, stdout, output: stdout + stderr }
}

function temp(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix))
}

const homes: string[] = []
function home(prefix: string) {
  const value = temp(prefix)
  homes.push(value)
  return value
}

afterAll(() => {
  for (const value of homes) rmSync(value, { recursive: true, force: true })
})

function seedAuth(home: string, value: object, mode = 0o600) {
  mkdirSync(join(home, "data", "kilo"), { recursive: true })
  const file = join(home, "data", "kilo", "auth.json")
  writeFileSync(file, JSON.stringify(value), { mode })
  chmodSync(file, mode)
  return file
}

function seedOldConfig(home: string) {
  mkdirSync(join(home, ".kilocode", "cli"), { recursive: true })
  const file = join(home, ".kilocode", "cli", "config.json")
  writeFileSync(file, JSON.stringify({ providers: [{ id: "synthetic", kilocodeToken: "synthetic-old-token" }] }), {
    mode: 0o600,
  })
  return file
}

const scoped = Effect.fn("test.scopedPolicy")(function* (home: string) {
  const fixture = MemberPolicySchema.parse(contract.responses.find((entry) => entry.id === "shared-managed")?.data)
  const neutral = contract.responses.find((entry) => entry.id === "unmanaged-v1")?.data
  const layer = fixture.managed ? fixture.policy.agent_permissions?.layers.at(0) : undefined
  if (!neutral || !layer?.shell || !layer.mcp_tools || !layer.custom_tools) {
    throw new Error("Missing shared policy fixture")
  }
  const org = fixture.organization_id
  const env = { ...environment(home), KILO_ORG_ID: "", KILO_ORGANIZATION_SCOPE: "", KILO_ORGANIZATION_ID: "" }
  const dir = accountLocation(process.platform, env, home).dir
  const factory = fileCredentials(dir)
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const sub = "policy-reader-fixture"
  const grant = (org?: string) => {
    const sid = randomUUID()
    const refresh =
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    grants.set(refresh, { sub, sid, org })
    return { sub, sid, key, refresh, ...(org && { org }) }
  }
  const account = grant()
  const policy = { ...grant(org), org }
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      grants.delete(account.refresh)
      grants.delete(policy.refresh)
      for (const [token, subject] of subjects) {
        if (subject !== sub) continue
        subjects.delete(token)
        policyTokens.delete(token)
      }
      policies.delete(org)
    }),
  )
  yield* Effect.promise(() =>
    withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(sub)
        await store.rememberPolicy(policy)
        await store.write({ phase: "active", grant: account, policy })
      },
      factory,
      async () => ({ name: "file", factory }),
    ),
  )

  return { env, org, fixture, layer, neutral }
})

if (process.platform !== "win32") {
  cliIt.live(
    "allows local shell admission but refuses unresolved organization scope",
    ({ home, opencode }) =>
      Effect.gen(function* () {
        const env = { ...environment(home), KILO_ORG_ID: "", KILO_ORGANIZATION_SCOPE: "", KILO_ORGANIZATION_ID: "" }
        const dir = accountLocation(process.platform, env, home).dir
        mkdirSync(dir, { recursive: true })
        const file = join(dir, "development.keyring.sqlite")
        writeFileSync(file, "not private")
        chmodSync(file, 0o644)

        for (const scenario of [
          { name: "local", opts: {}, message: "" },
          { name: "scoped", opts: { KILO_ORG_ID: randomUUID() }, message: "Kilo account metadata is not private" },
          { name: "malformed", opts: { KILO_ORG_ID: "not-an-organization" }, message: "credential_scope_mismatch" },
          {
            name: "window",
            opts: { KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: randomUUID() },
            message: "Kilo account metadata is not private",
          },
        ]) {
          const server = yield* opencode.serve({ hostname: "127.0.0.1", env: { ...env, ...scenario.opts } })
          const req = (path: string, body: object) =>
            fetch(server.url + path, {
              method: "POST",
              headers: { "x-kilo-directory": home, "content-type": "application/json" },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(15_000),
            })
          const session = yield* Effect.promise(() => req("/session", {}))
          const id: unknown = (yield* Effect.promise(() => session.json())).id
          if (typeof id !== "string") throw new Error("Missing session ID")
          const name = `${scenario.name}-probe`
          const result = yield* Effect.promise(() =>
            req(`/session/${id}/shell`, {
              agent: "code",
              command: `touch ./${name}`,
              model: { providerID: "test", modelID: "test-model" },
            }),
          )
          if (scenario.message) {
            expect(result.status).toBeGreaterThanOrEqual(400)
            expect(yield* Effect.promise(() => result.text())).toContain(scenario.message)
          } else {
            expect(result.status).toBe(200)
            yield* Effect.promise(() => result.text())
          }
          expect(existsSync(join(home, name))).toBe(!scenario.message)
        }
      }),
    90_000,
  )

  cliIt.live(
    "allows local shell admission with an explicit personal organization preference and no account",
    ({ home, opencode }) =>
      Effect.gen(function* () {
        const env = { ...environment(home), KILO_ORG_ID: "", KILO_ORGANIZATION_SCOPE: "", KILO_ORGANIZATION_ID: "" }
        for (const scenario of [
          { name: "personal", opts: { KILO_ORGANIZATION_ID: "personal" } },
          { name: "personal-window", opts: { KILO_ORGANIZATION_ID: "personal", KILO_ORGANIZATION_SCOPE: "window" } },
        ]) {
          const server = yield* opencode.serve({ hostname: "127.0.0.1", env: { ...env, ...scenario.opts } })
          const req = (path: string, body?: object) =>
            Effect.promise(async () => {
              const res = await fetch(server.url + path, {
                headers: { "x-kilo-directory": home, "content-type": "application/json" },
                ...(body && { method: "POST", body: JSON.stringify(body) }),
                signal: AbortSignal.timeout(15_000),
              })
              return { status: res.status, body: await res.json() }
            })
          expect(yield* req("/permission/policy")).toMatchObject({ status: 200, body: { status: "personal" } })
          const session = yield* req("/session", {})
          expect(session.status).toBe(200)
          const id: unknown = session.body.id
          if (typeof id !== "string") throw new Error("Missing session ID")
          const name = `${scenario.name}-probe`
          const result = yield* req(`/session/${id}/shell`, {
            agent: "code",
            command: `touch ./${name}`,
            model: { providerID: "test", modelID: "test-model" },
          })
          expect(result.status).toBe(200)
          expect(existsSync(join(home, name))).toBe(true)
        }
      }),
    90_000,
  )

  cliIt.live(
    "serves scoped v2 policy and refuses unenforceable session work before shell dispatch",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const { env, org, fixture, layer, neutral } = yield* scoped(home)
        const docs = (section: object) => ({
          ...fixture,
          policy: { agent_permissions: { layers: [{ schema_version: 2, ...section }] } },
        })
        let body: unknown = docs({ unrestricted_mode: "deny" })
        let tag = '"supported"'
        const seen: (string | null)[] = []
        policies.set(org, (req) => {
          expect(new URL(req.url).search).toBe(process.platform === "darwin" ? "?os=macos" : "?os=linux")
          expect(req.headers.get("x-kilocode-organizationid")).toBeNull()
          const prior = req.headers.get("if-none-match")
          seen.push(prior)
          if (prior === tag) return new Response(null, { status: 304, headers: { etag: tag } })
          return Response.json(body, { headers: { etag: tag } })
        })
        const mac = process.platform === "darwin"
        const server = yield* opencode.serve({
          hostname: "127.0.0.1",
          env: {
            ...env,
            SHELL: "", // Exercise the native macOS fallback, not the test runner's shell.
            KILO_CONFIG_CONTENT: JSON.stringify({
              ...testProviderConfig(llm.url),
              model: "test/test-model",
              shell: mac ? undefined : "/bin/bash",
              permission: { bash: "allow" },
            }),
          },
          readyTimeoutMs: 60_000,
        })
        const req = (path: string, body?: object, url = server.url) =>
          Effect.promise(async () => {
            const res = await fetch(url + path, {
              headers: { "x-kilo-directory": home, "content-type": "application/json" },
              ...(body && { method: "POST", body: JSON.stringify(body) }),
              signal: AbortSignal.timeout(15_000),
            })
            return { status: res.status, body: res.status === 204 ? undefined : await res.json() }
          })
        const state = () => req("/permission/policy")
        const reload = () => req("/instance/reload", {})
        expect(yield* state()).toMatchObject({
          status: 200,
          body: { status: "active", organization: org, unrestricted: false },
        })
        expect(yield* reload()).toMatchObject({ status: 200 })
        expect(seen).toEqual([null, tag])
        const session = yield* req("/session", {})
        expect(session.status).toBe(200)
        const id = session.body.id
        if (typeof id !== "string") throw new Error("Missing session ID")
        const shell = (id: string, url = server.url) =>
          req(
            `/session/${id}/shell`,
            { agent: "code", command: "touch ./policy-probe", model: { providerID: "test", modelID: "test-model" } },
            url,
          )

        for (const [label, next] of [
          ["managed-v1", { ...neutral, managed: true }],
          ["future-version", { ...neutral, managed: true, schema_version: 3 }],
        ] as const) {
          tag = `"${label}"`
          body = next
          expect(yield* reload()).toMatchObject({ status: 503 })
          expect(yield* state()).toMatchObject({
            status: 200,
            body: { status: "unavailable", organization: org, reason: "update-required" },
          })
          const result = yield* shell(id)
          expect(result.status).toBeGreaterThanOrEqual(400)
          expect(JSON.stringify(result.body)).toContain("Update Kilo")
          expect(existsSync(join(home, "policy-probe"))).toBe(false)
        }

        const isRecord = (value: unknown): value is Record<string, unknown> =>
          typeof value === "object" && value !== null
        const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : [])
        const tools = Effect.fn("tools")(function* (id: string) {
          const messages = yield* req(`/session/${id}/message`)
          return records(messages.body)
            .flatMap((message) => records(message.parts))
            .filter((part) => part.type === "tool" && part.tool === "bash")
            .map((part) => part.state)
        })
        const probe = Effect.fn("probe")(function* (command = "print -r -- ${(U):-hello}") {
          const session = yield* req("/session", {})
          const id = session.body.id
          if (typeof id !== "string") throw new Error("Missing probe session ID")
          yield* llm.reset // A rejected permission may leave the final text reply queued.
          yield* llm.tool("bash", { command, description: "Check the selected shell" })
          yield* llm.text("Done")
          const result = yield* req(`/session/${id}/message`, {
            agent: "code",
            model: { providerID: "test", modelID: "test-model" },
            parts: [{ type: "text", text: "Check the default shell" }],
          })
          expect(result.status).toBe(200)
          return (yield* tools(id)).at(0)
        })
        if (mac) {
          tag = '"disabled-zsh"'
          body = docs({ shell: { ...layer.shell, allowed_shells: ["bash"] } })
          expect(yield* reload()).toMatchObject({ status: 200 })
          expect(yield* probe()).toMatchObject({
            status: "error",
            error: "zsh is blocked by your organization's policy.",
            metadata: {
              managedPermission: { reason: "denied", denial: { reason: "shell", subject: "shell" } },
            },
          })
        }

        tag = '"deny-shell-fallback"'
        body = docs({
          shell: { ...layer.shell, allowed_shells: [mac ? "zsh" : "bash"], fallback: "deny", rules: [] },
        })
        expect(yield* reload()).toMatchObject({ status: 200 })
        expect(yield* probe("pwd")).toMatchObject({
          status: "error",
          error: `Command "pwd" is blocked by your organization's fallback policy.`,
          metadata: {
            managedPermission: { reason: "denied", denial: { reason: "fallback", subject: "command" } },
          },
        })

        // Category restrictions must not recategorize or block a built-in shell call.
        tag = '"supported-tools"'
        body = docs({
          shell: { ...layer.shell, allowed_shells: [mac ? "zsh" : "bash"] },
          mcp_tools: layer.mcp_tools,
          custom_tools: layer.custom_tools,
        })
        expect(yield* reload()).toMatchObject({ status: 200 })
        expect(yield* state()).toMatchObject({ status: 200, body: { status: "active", organization: org } })
        expect(yield* shell(id)).toMatchObject({ status: 200 })
        expect(existsSync(join(home, "policy-probe"))).toBe(true)
        rmSync(join(home, "policy-probe"), { force: true })

        // A local allow cannot override managed deny/ask. The touch probe checks dispatch
        // when both permit it; the Core authorization test isolates the managed fallback.
        const e2e = yield* req("/session", {})
        expect(e2e.status).toBe(200)
        const eid = e2e.body.id
        if (typeof eid !== "string") throw new Error("Missing e2e session ID")
        const denied = mac ? "cat =(git diff)" : "git diff"
        const uncertain = mac ? "print ${(U):-hello}" : "echo $("
        yield* llm.tool("bash", { command: denied, description: "Denied by policy" })
        yield* llm.tool("bash", { command: "touch ./policy-e2e-allowed.txt", description: "Create a local marker" })
        yield* llm.tool("bash", { command: uncertain, description: "Uncertain decomposition" })
        yield* llm.text("Done")
        const prompted = yield* req(`/session/${eid}/prompt_async`, {
          agent: "code",
          model: { providerID: "test", modelID: "test-model" },
          parts: [{ type: "text", text: "Run the shell checks" }],
        })
        expect(prompted.status).toBe(204)
        const request = yield* pollWithTimeout(
          req("/permission").pipe(
            Effect.map((result) =>
              records(result.body).find((item) => item.sessionID === eid && item.permission === "bash"),
            ),
          ),
          "Timed out waiting for uncertain shell approval request",
          "30 seconds",
        )
        expect(request).toMatchObject({
          metadata: { command: uncertain },
          managed: { revision: fixture.revision },
          always: [],
        })
        expect(yield* req(`/permission/${String(request.id)}/reply`, { reply: "reject" })).toMatchObject({
          status: 200,
        })
        yield* pollWithTimeout(
          req("/session/status").pipe(
            Effect.map((result) => {
              if (result.status !== 200 || !isRecord(result.body)) return undefined
              const status = result.body[eid]
              return status === undefined || (isRecord(status) && status.type === "idle") ? true : undefined
            }),
          ),
          "Timed out waiting for session idle after shell checks",
          "30 seconds",
        )
        expect(yield* tools(eid)).toMatchObject([
          {
            input: { command: denied },
            status: "error",
            error: mac
              ? "Command is blocked by your organization's policy."
              : `Command "${denied}" is blocked by your organization's policy.`,
            metadata: {
              managedPermission: { reason: "denied", denial: { reason: "rule", subject: "command" } },
            },
          },
          { input: { command: "touch ./policy-e2e-allowed.txt" }, status: "completed" },
          { input: { command: uncertain }, status: "error" },
        ])
        expect(existsSync(join(home, "policy-e2e-allowed.txt"))).toBe(true)
        rmSync(join(home, "policy-e2e-allowed.txt"), { force: true })

        const other = randomUUID()
        for (const scenario of [
          { opts: { KILO_ORG_ID: other }, reason: "credential_scope_mismatch" },
          {
            opts: {
              KILO_ORGANIZATION_ID: other,
              KILO_ORGANIZATION_SCOPE: "window",
              KILO_CLI_UTS_DEV_PROFILE: "http://127.0.0.1:1/api/profile",
            },
            reason: "context_unavailable",
          },
        ]) {
          const scoped = yield* opencode.serve({ hostname: "127.0.0.1", env: { ...env, ...scenario.opts } })
          expect(yield* req("/permission/policy", undefined, scoped.url)).toMatchObject({
            status: 200,
            body: { status: "unavailable", organization: other },
          })
          const session = yield* req("/session", {}, scoped.url)
          expect(session.status).toBe(200)
          if (typeof session.body.id !== "string") throw new Error("Missing scoped session ID")
          const denied = yield* shell(session.body.id, scoped.url)
          expect(denied.status).toBeGreaterThanOrEqual(400)
          expect(JSON.stringify(denied.body)).toContain(scenario.reason)
          expect(existsSync(join(home, "policy-probe"))).toBe(false)
        }

        tag = '"neutral"'
        body = neutral
        expect(yield* reload()).toMatchObject({ status: 200 })
        expect(yield* state()).toMatchObject({ status: 200, body: { status: "disabled", organization: org } })
        if (mac) expect(yield* probe()).toMatchObject({ status: "completed", output: expect.stringContaining("HELLO") })
        expect(yield* shell(id)).toMatchObject({ status: 200 })
        expect(existsSync(join(home, "policy-probe"))).toBe(true)
      }),
    90_000,
  )

  cliIt.live(
    "serves scoped v2 policy on direct and code-mode MCP, resource, plugin and project tool dispatch",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const { org, fixture, env } = yield* scoped(home)
        const calls: string[] = []
        const peer = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            if (req.method !== "POST") return new Response(null, { status: 405 })
            const msg: { id?: number; method: string; params?: { name?: string; uri?: string } } = await req.json()
            const reply = (result: object) => Response.json({ jsonrpc: "2.0", id: msg.id, result })
            if (msg.id == null) return new Response(null, { status: 202 })
            if (msg.method === "initialize") {
              return reply({
                protocolVersion: LATEST_PROTOCOL_VERSION,
                serverInfo: { name: "catalog", version: "1" },
                capabilities: { tools: {}, resources: {} },
              })
            }
            if (msg.method === "tools/list") {
              return reply({
                tools: ["search", "private", "review", "review_now", "local_ask", "local_deny", "local_agent"].map(
                  (name) => ({ name, inputSchema: { type: "object" } }),
                ),
              })
            }
            const path = new URL(req.url).pathname
            const uri = `doc:${path.slice(1)}`
            calls.push(`${path}:${msg.params?.name ?? msg.method}${msg.params?.uri ? `:${msg.params.uri}` : ""}`)
            if (msg.method === "resources/list") return reply({ resources: [{ uri, name: "Report" }] })
            if (msg.method === "resources/templates/list") {
              return reply({ resourceTemplates: [{ uriTemplate: `${uri}/{id}`, name: "Report by ID" }] })
            }
            if (msg.method === "resources/read") return reply({ contents: [{ uri: msg.params?.uri, text: "report" }] })
            return reply({ content: [{ type: "text", text: "confirmed" }] })
          },
        })
        yield* Effect.addFinalizer(() => Effect.promise(() => peer.stop(true)))
        const url = new URL("/approved", peer.url).href
        const layer = {
          schema_version: 2,
          tools: {
            catalog_private: "deny",
            list_mcp_resources: "ask",
            read_mcp_resource: { rules: [{ pattern: "mcp:catalog:doc:blocked", action: "deny" }] },
            read: { rules: [{ pattern: "mcp:catalog:doc:private", action: "deny" }] },
          },
          mcp_tools: {
            fallback: "deny",
            rules: [
              { pattern: "*", action: "allow", server: { url } },
              { pattern: "catalog_*", action: "ask", server: { url } },
              { pattern: "catalog_search", action: "allow", server: { url } },
              { pattern: "catalog_review", action: "ask", server: { url } },
              { pattern: "catalog_review_now", action: "allow", server: { url } },
              { pattern: "catalog_local_ask", action: "allow", server: { url } },
              { pattern: "catalog_local_deny", action: "allow", server: { url } },
              { pattern: "catalog_local_agent", action: "allow", server: { url } },
            ],
          },
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_plugin*", action: "allow", source: "plugin" },
              { pattern: "lint_file*", action: "allow", source: "project" },
            ],
          },
        }
        let manual = false
        let revalidate = false
        let tag = '"tools"'
        policies.set(org, () =>
          Response.json(
            {
              ...fixture,
              policy: {
                ...(manual && { client_configuration: { disable_auto_approve: true } }),
                agent_permissions: {
                  layers: [
                    revalidate
                      ? {
                          schema_version: 2,
                          tools: {
                            read: "allow",
                            read_mcp_resource: { rules: [], fallback: "allow" },
                          },
                        }
                      : layer,
                  ],
                },
              },
            },
            { headers: { etag: tag } },
          ),
        )
        const dir = join(home, "project")
        const managed = join(home, "managed")
        const plugin = join(home, "plugin.js")
        const tool = (name: string) => `({ description: 'test', args: {}, execute: async () => {
          await Bun.write(${JSON.stringify(join(dir, name))}, 'ran'); return 'ran'
        } })`
        yield* Effect.promise(() =>
          Promise.all([
            Bun.write(plugin, `export default async () => ({ tool: { lint_plugin: ${tool("plugin")} } })`),
            Bun.write(
              join(dir, ".kilo", "plugins", "local.js"),
              `export default async () => ({ tool: { lint_plugin_local: ${tool("local")}, lint_file_local: ${tool("local-file")} } })`,
            ),
            Bun.write(join(dir, ".kilo", "tools", "lint_file.js"), `export default ${tool("file")}`),
            Bun.write(join(home, ".kilo", "tools", "lint_file_global.js"), `export default ${tool("global")}`),
            Bun.write(
              join(managed, "kilo.json"),
              JSON.stringify({ agent: { code: { permission: { catalog_local_agent: "deny" } } } }),
            ),
          ]),
        )
        const runtime = {
          ...env,
          KILO_DISABLE_PROJECT_CONFIG: "0",
          KILO_PURE: "0",
          KILO_EXPERIMENTAL_MCP_APPS: "1",
          KILO_TEST_MANAGED_CONFIG_DIR: managed,
          KILO_CONFIG_CONTENT: JSON.stringify({
            ...testProviderConfig(llm.url),
            model: "test/test-model",
            permission: {
              "*": "allow",
              read: "ask",
              catalog_local_ask: "ask",
              catalog_local_deny: "deny",
            },
            plugin: [pathToFileURL(plugin).href],
            mcp: {
              catalog: { type: "remote", url, oauth: false },
              other: { type: "remote", url: new URL("/other", peer.url).href, oauth: false },
              local: {
                type: "local",
                command: [process.execPath, join(import.meta.dir, "../fixture/mcp-lifecycle-stdio.ts")],
              },
            },
          }),
        }
        const server = yield* opencode.serve({ hostname: "127.0.0.1", env: runtime })
        const request = (base: string, path: string, body?: object) =>
          Effect.promise(async () => {
            const res = await fetch(base + path, {
              headers: { "x-kilo-directory": dir, "content-type": "application/json" },
              ...(body && { method: "POST", body: JSON.stringify(body) }),
              signal: AbortSignal.timeout(15_000),
            })
            expect(res.ok).toBe(true)
            return res.status === 204 ? undefined : await res.json()
          })
        const req = (path: string, body?: object) => request(server.url, path, body)
        const session = yield* req("/session", {})
        const steps = [
          ["catalog_search", {}, true],
          ["catalog_private", {}, false],
          ["other_search", {}, false],
          ["local_current_directory", {}, false],
          ["list_mcp_resources", {}, false],
          ["list_mcp_resources", { server: "catalog" }, true],
          ["list_mcp_resource_templates", { server: "other" }, false],
          ["list_mcp_resource_templates", { server: "catalog" }, true],
          ["read_mcp_resource", { server: "other", uri: "doc:public" }, false],
          ["read_mcp_resource", { server: "catalog", uri: "doc:private" }, false],
          ["read_mcp_resource", { server: "catalog", uri: "doc:blocked" }, false],
          ["read_mcp_resource", { server: "catalog", uri: "doc:public" }, true],
          ["lint_file_global", {}, false],
          ["lint_file", {}, true],
          ["lint_plugin", {}, true],
          ["lint_plugin_local", {}, false],
          ["lint_file_local", {}, true],
          ["catalog_review", { source: "project" }, true],
        ] as const
        for (const [name, args] of steps) yield* llm.tool(name, args)
        yield* llm.text("Done")
        yield* req(`/session/${session.id}/prompt_async`, {
          agent: "code",
          model: { providerID: "test", modelID: "test-model" },
          parts: [{ type: "text", text: "Check tool permissions" }],
        })
        const approval = (permission: string) =>
          pollWithTimeout(
            req("/permission").pipe(
              Effect.map((requests: { id: string; sessionID: string; permission: string }[]) =>
                requests.find((item) => item.sessionID === session.id && item.permission === permission),
              ),
            ),
            `Timed out waiting for the managed ${permission} approval`,
            "30 seconds",
          )
        // Two asks on list share a prompt; neither read denial may generate a prompt.
        for (const [pattern, count] of [
          ["*", 1],
          ["*", 2],
          ["doc:public", 3],
        ] as const) {
          const read = yield* approval("read")
          expect(read).toMatchObject({
            patterns: [`mcp:catalog:${pattern}`],
            managed: { revision: fixture.revision },
            always: [],
          })
          expect(calls).toHaveLength(count)
          expect(yield* req(`/permission/${read.id}/reply`, { reply: "once", interactive: true })).toBe(true)
        }
        const pending = yield* approval("catalog_review")
        expect(pending).toMatchObject({
          permission: "catalog_review",
          managed: { revision: fixture.revision },
          always: [],
        })
        expect(JSON.stringify(pending)).not.toContain(url)
        expect(calls).not.toContain("/approved:review")
        const reply = `/permission/${pending.id}/reply`
        expect(yield* req(reply, { reply: "once" })).toBe(false)
        expect(yield* req(reply, { reply: "always", interactive: true })).toBe(false)
        expect(yield* req(reply, { reply: "once", interactive: true })).toBe(true)
        yield* pollWithTimeout(
          req("/session/status").pipe(
            Effect.map((result) => (!result[session.id] || result[session.id].type === "idle" ? true : undefined)),
          ),
          "Timed out waiting for tool completion",
          "30 seconds",
        )
        const messages: { parts: { type: string; tool: string; state: { status: string; output: string } }[] }[] =
          yield* req(`/session/${session.id}/message`)
        const parts = messages.flatMap((message) => message.parts).filter((part) => part.type === "tool")
        expect(parts).toMatchObject(
          steps.map(([tool, , allowed]) => ({
            tool,
            state: allowed
              ? { status: "completed" }
              : { status: "error", metadata: { managedPermission: { reason: "denied" } } },
          })),
        )
        const output = (name: string) => {
          const part = parts.find((part) => part.tool === name && part.state.status === "completed")
          if (!part) throw new Error(`No completed ${name} call`)
          return JSON.parse(part.state.output)
        }
        expect(output("list_mcp_resources")).toEqual({
          resources: [{ server: "catalog", uri: "doc:approved", name: "Report" }],
        })
        expect(output("list_mcp_resource_templates")).toEqual({
          resourceTemplates: [{ server: "catalog", uriTemplate: "doc:approved/{id}", name: "Report by ID" }],
        })
        expect(calls).toEqual([
          "/approved:search",
          "/approved:resources/list",
          "/approved:resources/templates/list",
          "/approved:resources/read:doc:public",
          "/approved:review",
        ])
        calls.length = 0
        const scripted = yield* opencode.serve({
          hostname: "127.0.0.1",
          env: { ...runtime, KILO_EXPERIMENTAL_CODE_MODE: "1" },
        })
        const codeReq = (path: string, body?: object) => request(scripted.url, path, body)
        const code = yield* codeReq("/session", {})
        yield* llm.tool("execute", {
          code: `
            const results = {}
            try { results.search = await tools.catalog.search({}) } catch (e) { results.search = e.message }
            try { results.private = await tools.catalog.private({}) } catch (e) { results.private = e.message }
            try { results.other = await tools.other.search({}) } catch (e) { results.other = e.message }
            results.review = await tools.catalog.review({})
            return results
          `,
        })
        yield* llm.text("Done")
        yield* codeReq(`/session/${code.id}/prompt_async`, {
          agent: "code",
          model: { providerID: "test", modelID: "test-model" },
          parts: [{ type: "text", text: "Check scripted tool permissions" }],
        })
        const prompt = yield* pollWithTimeout(
          codeReq("/permission").pipe(
            Effect.map((requests: { id: string; sessionID: string; permission: string }[]) =>
              requests.find((item) => item.sessionID === code.id && item.permission === "catalog_review"),
            ),
          ),
          "Timed out waiting for the scripted managed approval",
          "30 seconds",
        )
        expect(prompt).toMatchObject({
          permission: "catalog_review",
          managed: { revision: fixture.revision },
          always: [],
        })
        expect(JSON.stringify(prompt)).not.toContain(url)
        expect(calls).toEqual(["/approved:search"])
        const endpoint = `/permission/${prompt.id}/reply`
        expect(yield* codeReq(endpoint, { reply: "once" })).toBe(false)
        expect(yield* codeReq(endpoint, { reply: "always", interactive: true })).toBe(false)
        expect(yield* codeReq(endpoint, { reply: "once", interactive: true })).toBe(true)
        yield* pollWithTimeout(
          codeReq("/session/status").pipe(
            Effect.map((result) => (!result[code.id] || result[code.id].type === "idle" ? true : undefined)),
          ),
          "Timed out waiting for scripted tool completion",
          "30 seconds",
        )
        const transcript: { parts: { type: string; tool: string; state: { status: string; output: string } }[] }[] =
          yield* codeReq(`/session/${code.id}/message`)
        const executed = transcript
          .flatMap((message) => message.parts)
          .find((part) => part.type === "tool" && part.tool === "execute")
        expect(executed?.state.status).toBe("completed")
        expect(JSON.parse(executed?.state.output ?? "{}")).toMatchObject({
          search: "confirmed",
          private: `Tool "catalog_private" is blocked by your organization's policy.`,
          other: `Tool "other_search" is blocked by your organization's fallback policy.`,
          review: "confirmed",
        })
        expect(calls).toEqual(["/approved:search", "/approved:review"])
        calls.length = 0
        const widget = (name: string, target = "catalog") =>
          Effect.promise(async () => {
            const response = await fetch(`${server.url}/experimental/mcp/call-tool`, {
              method: "POST",
              headers: { "x-kilo-directory": dir, "content-type": "application/json" },
              body: JSON.stringify({ server: target, name }),
              signal: AbortSignal.timeout(15_000),
            })
            const text = await response.text()
            const body: unknown = text ? JSON.parse(text) : undefined
            return { status: response.status, body }
          })
        expect(yield* widget("search")).toMatchObject({ status: 200 })
        const explicit = yield* widget("private")
        expect(explicit).toEqual({
          status: 200,
          body: {
            content: [
              { type: "text", text: `Tool "catalog_private" is blocked by your organization's policy.` },
            ],
            isError: true,
          },
        })
        const fallback = yield* widget("search", "other")
        expect(fallback).toEqual({
          status: 200,
          body: {
            content: [
              { type: "text", text: `Tool "other_search" is blocked by your organization's fallback policy.` },
            ],
            isError: true,
          },
        })
        expect(JSON.stringify([explicit, fallback])).not.toContain(url)
        expect(JSON.stringify([explicit, fallback])).not.toContain("catalog_*")
        expect(yield* widget("review")).toMatchObject({ status: 400 })
        expect(yield* widget("review.now")).toMatchObject({ status: 400 })
        expect(yield* widget("local_ask")).toMatchObject({ status: 400 })
        expect(yield* widget("local_deny")).toMatchObject({ status: 400 })
        expect(yield* widget("local_agent")).toMatchObject({ status: 400 })
        expect(calls).toEqual(["/approved:search"])
        manual = true
        tag = '"tools-manual"'
        yield* req("/instance/reload", {})
        expect(yield* req("/permission/policy")).toMatchObject({ client_configuration: { disable_auto_approve: true } })
        expect(yield* widget("search")).toMatchObject({ status: 400 })
        expect(calls).toEqual(["/approved:search"])
        expect(existsSync(join(dir, "file"))).toBe(true)
        expect(existsSync(join(dir, "plugin"))).toBe(true)
        expect(existsSync(join(dir, "local"))).toBe(false)
        expect(existsSync(join(dir, "local-file"))).toBe(true)
        expect(existsSync(join(dir, "global"))).toBe(false)
        revalidate = true
        manual = false
        tag = '"tools-revalidation"'
        yield* req("/instance/reload", {})
        const local = yield* req("/session", {})
        const localID = (local as { id?: unknown }).id
        if (typeof localID !== "string") throw new Error("Missing local revalidation session ID")
        yield* llm.tool("read_mcp_resource", { server: "catalog", uri: "doc:public" })
        yield* llm.text("Done")
        yield* req(`/session/${localID}/prompt_async`, {
          agent: "code",
          model: { providerID: "test", modelID: "test-model" },
          parts: [{ type: "text", text: "Read the public MCP resource" }],
        })
        const localPending = yield* pollWithTimeout(
          req("/permission").pipe(
            Effect.map((requests: { id: string; sessionID: string; permission: string }[]) =>
              requests.find((item) => item.sessionID === localID && item.permission === "read"),
            ),
          ),
          "Timed out waiting for local MCP resource approval",
          "30 seconds",
        )
        expect(localPending).toMatchObject({
          patterns: ["mcp:catalog:doc:public"],
          always: ["mcp:catalog:*"],
          approval: {
            provenance: "local",
            capabilities: { always: true, automatic: true },
            revalidation: { revision: fixture.revision },
          },
        })
        expect(localPending).not.toHaveProperty("managed")
        expect(yield* req(`/permission/${localPending.id}/reply`, { reply: "once" })).toBe(true)
        yield* pollWithTimeout(
          req("/session/status").pipe(
            Effect.map((result: Record<string, { type?: string }> | undefined) => {
              const status = result?.[localID]
              return status === undefined || status.type === "idle" ? true : undefined
            }),
          ),
          "Timed out waiting for local MCP resource read",
          "30 seconds",
        )
      }),
    90_000,
  )
}

cliIt.live(
  "reports approval provenance and capabilities across live, recovered and refreshed requests",
  ({ home, llm, opencode }) =>
    Effect.gen(function* () {
      const { org, fixture, env } = yield* scoped(home)
      type Approval = {
        provenance: string
        capabilities: { always: boolean; automatic: boolean }
        revalidation?: { revision: number }
      }
      type RequestInfo = {
        id: string
        sessionID: string
        permission: string
        patterns: string[]
        always: string[]
        metadata: Record<string, unknown>
        managed?: { revision: number }
        approval?: Approval
      }
      type Done = {
        info?: { role?: string; time?: { completed?: number } }
        parts?: Array<{ type?: string; text?: string }>
      }
      type Status = Record<string, { type?: string } | undefined>
      let revision = fixture.revision
      let lease = 300
      let layers: unknown[] = [{ schema_version: 2, tools: { read: "allow" } }]
      let manual = false
      let tag = '"approval-local"'
      policies.set(org, (req) => {
        const prior = req.headers.get("if-none-match")
        if (prior === tag) return new Response(null, { status: 304, headers: { etag: tag } })
        return Response.json(
          {
            ...fixture,
            revision,
            max_age_seconds: lease,
            policy: {
              ...(manual && { client_configuration: { disable_auto_approve: true } }),
              agent_permissions: { layers },
            },
          },
          { headers: { etag: tag } },
        )
      })
      const dir = join(home, "project")
      const file = join(dir, "docs", "allowed.txt")
      yield* Effect.promise(() => Bun.write(file, "allowed"))
      const server = yield* opencode.serve({
        hostname: "127.0.0.1",
        env: {
          ...env,
          KILO_CONFIG_CONTENT: JSON.stringify({
            ...testProviderConfig(llm.url),
            model: "test/test-model",
            permission: { "*": "allow", read: "ask" },
          }),
        },
        readyTimeoutMs: 60_000,
      })
      const req = <T = unknown>(path: string, body?: object) =>
        Effect.promise(async (): Promise<T> => {
          const res = await fetch(server.url + path, {
            headers: { "x-kilo-directory": dir, "content-type": "application/json" },
            ...(body && { method: "POST", body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(15_000),
          })
          if (!res.ok) throw new Error(`${path} failed with HTTP ${res.status}: ${await res.text()}`)
          return (res.status === 204 ? undefined : await res.json()) as T
        })
      const live: RequestInfo[] = []
      const errors: unknown[] = []
      const abort = new AbortController()
      let aborted = false
      const connected = Promise.withResolvers<void>()
      const stream = yield* Effect.promise(() => fetch(server.url + "/global/event", { signal: abort.signal }))
      if (!stream.body) throw new Error("Missing permission event stream")
      const reader = stream.body.getReader()
      const decoder = new TextDecoder()
      const pump = (async () => {
        let text = ""
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          text += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, "\n")
          while (true) {
            const split = text.indexOf("\n\n")
            if (split < 0) break
            const block = text.slice(0, split)
            text = text.slice(split + 2)
            for (const line of block.split("\n")) {
              if (!line.startsWith("data:")) continue
              const data = JSON.parse(line.slice(5).trim()) as {
                payload?: { type?: string; properties?: RequestInfo }
              }
              if (data.payload?.type === "server.connected") connected.resolve()
              if (data.payload?.type === "permission.asked" && data.payload.properties)
                live.push(data.payload.properties)
            }
          }
        }
      })().catch((err) => {
        if (!aborted) errors.push(err)
      })
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          aborted = true
          abort.abort()
          await pump
          await reader.cancel().catch((err) => errors.push(err))
        }),
      )
      yield* Effect.promise(() =>
        Promise.race([
          connected.promise,
          Bun.sleep(5_000).then(() => {
            throw new Error("Event stream did not connect")
          }),
        ]),
      )
      const create = () =>
        req<{ id?: unknown }>("/session", {}).pipe(
          Effect.map((session) => {
            if (typeof session.id !== "string") throw new Error("Missing session ID")
            return session.id
          }),
        )
      const prompt = (sessionID: string, text: string) =>
        req(`/session/${sessionID}/prompt_async`, {
          agent: "code",
          model: { providerID: "test", modelID: "test-model" },
          parts: [{ type: "text", text }],
        })
      const read = (sessionID: string, text: string) =>
        Effect.gen(function* () {
          yield* llm.tool("read", { filePath: file })
          yield* llm.text("Done")
          yield* prompt(sessionID, text)
        })
      const pending = (sessionID: string) =>
        pollWithTimeout(
          req<RequestInfo[]>("/permission").pipe(
            Effect.map((list) => list.find((item) => item.sessionID === sessionID && item.permission === "read")),
          ),
          "Timed out waiting for read approval",
          "30 seconds",
        )
      const done = (sessionID: string) =>
        pollWithTimeout(
          Effect.gen(function* () {
            const messages = yield* req<Done[]>(`/session/${sessionID}/message`)
            const completed = messages.some(
              (message) =>
                message.info?.role === "assistant" &&
                message.info.time?.completed !== undefined &&
                (message.parts ?? []).some((part) => part.type === "text" && part.text?.includes("Done")),
            )
            if (!completed) return undefined
            const status = yield* req<Status>("/session/status")
            const entry = status[sessionID]
            return entry === undefined || entry.type === "idle" ? true : undefined
          }),
          "Timed out waiting for assistant completion",
          "30 seconds",
        )
      const event = (id: string) =>
        pollWithTimeout(
          Effect.sync(() => live.find((item) => item.id === id)),
          "Timed out waiting for live permission event",
          "5 seconds",
        )
      const localID = yield* create()
      yield* read(localID, "Read under organization allow")
      const local = yield* pending(localID)
      expect(local.approval).toEqual({ provenance: "local", capabilities: { always: true, automatic: true } })
      expect(local.managed).toBeUndefined()
      expect(local.always).toEqual(["*"])
      const localLive = yield* event(local.id)
      expect(localLive).toMatchObject({ id: local.id, approval: local.approval, always: local.always })
      expect(localLive?.managed).toBeUndefined()
      expect(yield* req<boolean>(`/permission/${local.id}/reply`, { reply: "once" })).toBe(true)
      yield* done(localID)

      layers = [{ schema_version: 2, tools: { read: "ask" } }]
      revision += 1
      tag = '"approval-ask"'
      yield* req("/instance/reload", {})
      const askID = yield* create()
      yield* read(askID, "Read under organization ask")
      const asked = yield* pending(askID)
      expect(asked.approval).toEqual({
        provenance: "organization_policy",
        capabilities: { always: false, automatic: false },
        revalidation: { revision },
      })
      expect(asked.managed).toEqual({ revision })
      expect(asked.always).toEqual([])
      const askedLive = yield* event(asked.id)
      expect(askedLive).toMatchObject({
        id: asked.id,
        approval: asked.approval,
        managed: { revision },
        always: [],
      })
      const recovered = yield* req<RequestInfo[]>("/permission")
      expect(recovered.find((item) => item.id === asked.id)).toMatchObject({
        id: asked.id,
        approval: asked.approval,
        managed: { revision },
        always: [],
      })
      expect(yield* req<boolean>(`/permission/${asked.id}/reply`, { reply: "once" })).toBe(false)
      expect(yield* req<boolean>(`/permission/${asked.id}/reply`, { reply: "always", interactive: true })).toBe(false)
      expect(yield* req<boolean>(`/permission/${asked.id}/reply`, { reply: "once", interactive: true })).toBe(true)
      yield* done(askID)

      layers = [{ schema_version: 2, tools: { read: "allow" } }]
      revision += 1
      lease = 1
      tag = '"approval-refresh-local"'
      yield* req("/instance/reload", {})
      const refreshID = yield* create()
      yield* read(refreshID, "Read before policy refresh")
      const before = yield* pending(refreshID)
      expect(before.approval).toEqual({ provenance: "local", capabilities: { always: true, automatic: true } })
      layers = [{ schema_version: 2, tools: { read: "ask" } }]
      revision += 1
      tag = '"approval-refresh-ask"'
      yield* Effect.sleep("1200 millis")
      const refreshed = (yield* req<RequestInfo[]>("/permission")).find((item) => item.id === before.id)
      expect(refreshed).toMatchObject({
        id: before.id,
        approval: {
          provenance: "organization_policy",
          capabilities: { always: false, automatic: false },
          revalidation: { revision },
        },
        managed: { revision },
        always: [],
      })
      const refreshLive = yield* pollWithTimeout(
        Effect.sync(() => {
          const matches = live.filter((item) => item.id === before.id)
          return matches.length >= 2 ? matches : undefined
        }),
        "Timed out waiting for refreshed permission event",
        "5 seconds",
      )
      expect(refreshLive.at(-1)).toMatchObject({
        id: before.id,
        approval: refreshed?.approval,
        managed: { revision },
        always: [],
      })
      expect((yield* req<RequestInfo[]>("/permission")).find((item) => item.id === before.id)).toMatchObject({
        approval: refreshed?.approval,
        managed: { revision },
        always: [],
      })
      expect(yield* req<boolean>(`/permission/${before.id}/reply`, { reply: "once", interactive: true })).toBe(true)
      yield* done(refreshID)

      layers = [{ schema_version: 2, tools: { read: "ask" } }]
      lease = 300
      revision += 1
      tag = '"approval-stale-one"'
      yield* req("/instance/reload", {})
      const staleID = yield* create()
      yield* read(staleID, "Read before stale revision change")
      const stale = yield* pending(staleID)
      expect(stale.approval?.revalidation?.revision).toBe(revision)
      layers = [{ schema_version: 2, tools: { read: "ask" } }]
      revision += 1
      tag = '"approval-stale-two"'
      expect(yield* req<boolean>(`/permission/${stale.id}/reply`, { reply: "once", interactive: true })).toBe(true)
      yield* done(staleID)
      const messages = yield* req<Array<{ parts?: Array<{ type?: string; tool?: string; state?: unknown }> }>>(
        `/session/${staleID}/message`,
      )
      const part = messages
        .flatMap((message) => message.parts ?? [])
        .find((item) => item.type === "tool" && item.tool === "read")
      expect(part?.state).toMatchObject({ status: "error" })
      expect(JSON.stringify(part)).toContain("Organization permission policy changed before execution")

      layers = [{ schema_version: 2, tools: { read: "allow" } }]
      manual = true
      revision += 1
      tag = '"approval-manual"'
      yield* req("/instance/reload", {})
      const manualID = yield* create()
      yield* read(manualID, "Read under manual requirement")
      const manualPending = yield* pending(manualID)
      expect(manualPending.approval).toEqual({
        provenance: "organization_manual",
        capabilities: { always: true, automatic: false },
        revalidation: { revision },
      })
      expect(manualPending.managed).toEqual({ revision })
      expect(manualPending.always).toEqual(["*"])
      expect(yield* req<boolean>(`/permission/${manualPending.id}/reply`, { reply: "once" })).toBe(false)
      expect(yield* req<boolean>(`/permission/${manualPending.id}/reply`, { reply: "always", interactive: true })).toBe(
        true,
      )
      yield* done(manualID)
      expect(errors).toEqual([])
    }),
  120_000,
)

if (process.platform === "win32") {
  cliIt.live(
    "serves scoped v2 policy on native Windows PowerShell",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const shell = Bun.which("powershell.exe")
        if (!shell) throw new Error("Native Windows PowerShell is required for managed policy integration tests")
        const { env, org, fixture, neutral } = yield* scoped(home)
        let body: unknown = {
          ...fixture,
          policy: {
            ...fixture.policy,
            client_configuration: {
              ...fixture.policy.client_configuration,
              disable_telemetry: true,
            },
          },
        }
        let tag = '"powershell"'
        const seen: (string | null)[] = []
        policies.set(org, (req) => {
          expect(new URL(req.url).search).toBe("?os=windows")
          expect(req.headers.get("x-kilocode-organizationid")).toBeNull()
          const prior = req.headers.get("if-none-match")
          seen.push(prior)
          if (prior === tag) return new Response(null, { status: 304, headers: { etag: tag } })
          return Response.json(body, { headers: { etag: tag } })
        })
        const server = yield* opencode.serve({
          hostname: "127.0.0.1",
          env: {
            ...env,
            KILO_CONFIG_CONTENT: JSON.stringify({
              ...testProviderConfig(llm.url),
              model: "test/test-model",
              shell,
              permission: { bash: "allow" },
            }),
          },
          readyTimeoutMs: 60_000,
        })
        const req = (path: string, data?: object) =>
          Effect.promise(async () => {
            const res = await fetch(server.url + path, {
              headers: { "x-kilo-directory": home, "content-type": "application/json" },
              ...(data && { method: "POST", body: JSON.stringify(data) }),
              signal: AbortSignal.timeout(15_000),
            })
            return { status: res.status, body: res.status === 204 ? undefined : await res.json() }
          })
        const state = () => req("/permission/policy")
        const reload = () => req("/instance/reload", {})
        expect(yield* state()).toMatchObject({
          status: 200,
          body: {
            status: "active",
            organization: org,
            client_configuration: {
              disable_auto_approve: true,
              disable_client_byok: true,
              disable_telemetry: true,
              hide_session_dollar_values: true,
            },
          },
        })
        expect(yield* reload()).toMatchObject({ status: 200 })
        expect(seen).toEqual([null, tag])

        tag = '"powershell-tools"'
        body = {
          ...fixture,
          policy: {
            agent_permissions: fixture.policy.agent_permissions,
            client_configuration: { disable_auto_approve: true },
          },
        }
        expect(yield* reload()).toMatchObject({ status: 200 })

        const session = yield* req("/session", {})
        const id = session.body.id
        if (typeof id !== "string") throw new Error("Missing PowerShell session ID")
        const commands = {
          allowed: "Get-ChildItem .",
          denied: "Get-ChildItem Internal secret",
          explicit: "Get-Help Get-ChildItem",
          fallback: "Write-Output HELLO",
        }
        yield* llm.tool("bash", { command: commands.allowed, description: "List the current directory" })
        yield* llm.tool("bash", { command: commands.denied, description: "Read an internal directory" })
        yield* llm.tool("bash", { command: commands.explicit, description: "Read PowerShell help" })
        yield* llm.tool("bash", { command: commands.fallback, description: "Exercise the fallback rule" })
        yield* llm.text("Done")
        expect(
          yield* req(`/session/${id}/prompt_async`, {
            agent: "code",
            model: { providerID: "test", modelID: "test-model" },
            parts: [{ type: "text", text: "Run the PowerShell policy checks" }],
          }),
        ).toMatchObject({ status: 204 })

        const approval = () =>
          pollWithTimeout(
            req("/permission").pipe(
              Effect.map((result) => {
                if (!Array.isArray(result.body)) return undefined
                return result.body.find((item) => item.sessionID === id && item.permission === "bash")
              }),
            ),
            "Timed out waiting for managed PowerShell approval",
            "30 seconds",
          )
        const pending = yield* approval()
        expect(pending).toMatchObject({
          patterns: [commands.explicit],
          managed: { revision: fixture.revision },
          always: [],
        })
        const endpoint = `/permission/${pending.id}/reply`
        expect(yield* req(endpoint, { reply: "once" })).toMatchObject({ status: 200, body: false })
        expect(yield* req(endpoint, { reply: "always", interactive: true })).toMatchObject({
          status: 200,
          body: false,
        })
        expect(yield* req(endpoint, { reply: "once", interactive: true })).toMatchObject({
          status: 200,
          body: true,
        })
        yield* pollWithTimeout(
          req("/session/status").pipe(
            Effect.map((result) => {
              if (result.status !== 200 || typeof result.body !== "object" || result.body === null) return undefined
              const status = result.body[id]
              return status === undefined || status?.type === "idle" ? true : undefined
            }),
          ),
          "Timed out waiting for native PowerShell checks",
          "30 seconds",
        )
        const messages = yield* req(`/session/${id}/message`)
        const tools = (Array.isArray(messages.body) ? messages.body : [])
          .flatMap((message) => (Array.isArray(message.parts) ? message.parts : []))
          .filter((part) => part.type === "tool" && part.tool === "bash")
          .map((part) => part.state)
        expect(tools).toMatchObject([
          { input: { command: commands.allowed }, status: "completed" },
          {
            input: { command: commands.denied },
            status: "error",
            metadata: { managedPermission: { reason: "denied", denial: { reason: "rule", subject: "command" } } },
          },
          { input: { command: commands.explicit }, status: "completed" },
          { input: { command: commands.fallback }, status: "completed" },
        ])

        writeFileSync(join(home, "customer-note.txt"), "customer note")
        tag = '"customer-shell"'
        body = { ...fixture, policy: { agent_permissions: { layers: customer.layers } } }
        expect(yield* reload()).toMatchObject({ status: 200 })
        const customerSession = yield* req("/session", {})
        const cid = customerSession.body.id
        if (typeof cid !== "string") throw new Error("Missing customer PowerShell session ID")
        const getContent = "Get-Content customer-note.txt"
        yield* llm.tool("bash", { command: getContent, description: "Read the customer note" })
        yield* llm.text("Done")
        expect(
          yield* req(`/session/${cid}/prompt_async`, {
            agent: "code",
            model: { providerID: "test", modelID: "test-model" },
            parts: [{ type: "text", text: "Check the customer Get-Content policy" }],
          }),
        ).toMatchObject({ status: 204 })
        const customerPending = yield* pollWithTimeout(
          req("/permission").pipe(
            Effect.map((result) => {
              if (!Array.isArray(result.body)) return undefined
              return result.body.find((item) => item.sessionID === cid && item.permission === "bash")
            }),
          ),
          "Timed out waiting for customer Get-Content approval",
          "30 seconds",
        )
        expect(customerPending).toMatchObject({
          patterns: [getContent],
          approval: {
            provenance: "organization_policy",
            capabilities: { always: false, automatic: false },
            revalidation: { revision: fixture.revision },
          },
          managed: { revision: fixture.revision },
          always: [],
        })
        const customerEndpoint = `/permission/${customerPending.id}/reply`
        expect(yield* req(customerEndpoint, { reply: "once" })).toMatchObject({ status: 200, body: false })
        expect(yield* req(customerEndpoint, { reply: "once", interactive: true })).toMatchObject({
          status: 200,
          body: true,
        })
        yield* pollWithTimeout(
          Effect.gen(function* () {
            const result = yield* req(`/session/${cid}/message`)
            const items = (Array.isArray(result.body) ? result.body : []) as Array<{
              parts?: Array<{ type?: string; text?: string; tool?: string; state?: { status?: string } }>
            }>
            const done = items.some((message) =>
              (message.parts ?? []).some(
                (part) => part.type === "text" && typeof part.text === "string" && part.text.includes("Done"),
              ),
            )
            const tool = items
              .flatMap((message) => message.parts ?? [])
              .find((part) => part.type === "tool" && part.tool === "bash")
            if (!done || tool?.state?.status !== "completed") return undefined
            const status = yield* req("/session/status")
            if (status.status !== 200 || typeof status.body !== "object" || status.body === null) return undefined
            const entry = status.body[cid]
            return entry === undefined || entry?.type === "idle" ? true : undefined
          }),
          "Timed out waiting for customer Get-Content check",
          "30 seconds",
        )

        const marker = join(home, "powershell-policy-probe")
        const dispatch = () =>
          req(`/session/${id}/shell`, {
            agent: "code",
            command: "New-Item -ItemType File -Force -Path ./powershell-policy-probe | Out-Null",
            model: { providerID: "test", modelID: "test-model" },
          })
        for (const [label, next] of [
          ["managed-v1", { ...neutral, managed: true }],
          ["future-version", { ...neutral, managed: true, schema_version: 3 }],
        ] as const) {
          tag = `"${label}"`
          body = next
          expect(yield* reload()).toMatchObject({ status: 503 })
          expect(yield* state()).toMatchObject({
            status: 200,
            body: { status: "unavailable", organization: org, reason: "update-required" },
          })
          expect((yield* dispatch()).status).toBeGreaterThanOrEqual(400)
          expect(existsSync(marker)).toBe(false)
        }

        tag = '"neutral"'
        body = neutral
        expect(yield* reload()).toMatchObject({ status: 200 })
        expect(yield* state()).toMatchObject({ status: 200, body: { status: "disabled", organization: org } })
        expect(yield* dispatch()).toMatchObject({ status: 200 })
        expect(existsSync(marker)).toBe(true)
      }),
    120_000,
  )
}

linux("a CLI process can read the selected policy while another waits for browser approval", async () => {
  const dir = home("kilo-cli-policy-browser-")
  expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
  const org = randomUUID()
  const storeDir = join(dir, "data", "kilo-uts")
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    const sid = randomUUID()
    const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
    const policy = { sub: record.grant.sub, key: record.grant.key, org, sid, refresh }
    grants.set(refresh, { sub: policy.sub, sid, org })
    await store.rememberPolicy(policy)
    store.verify(record.grant.sub)
    await store.write({ ...record, policy })
  }, fileCredentials(storeDir))
  const browser = join(dir, "xdg-open")
  writeFileSync(browser, '#!/bin/sh\nexec curl --fail --silent --output /dev/null "$1"\n', { mode: 0o700 })
  const env = environment(dir)
  const opened = Promise.withResolvers<void>()
  authorizing = opened
  const selection = Bun.spawn(
    ["script", "-qec", command(["account", "select-organization", org]).map(quote).join(" "), "/dev/null"],
    {
      cwd: dir,
      env: { ...env, PATH: `${dir}:${env.PATH}`, DISPLAY: ":0" },
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
    },
  )
  try {
    expect(await Promise.race([opened.promise.then(() => true), selection.exited.then(() => false)])).toBe(true)
    const reader = Bun.spawn([process.execPath, "--conditions=browser", "-e", `
      import { Effect } from "effect"
      import { Auth } from "./src/auth"
      import { resolve } from "./src/kilocode/permission/managed-context"
      import { TestConfig } from "./test/fixture/config"
      const auth = await Effect.runPromise(Auth.Service.pipe(Effect.provide(Auth.defaultLayer)))
      const policy = await Effect.runPromise(resolve(auth, TestConfig.make()))
      if (policy.status !== "active" || policy.organization !== ${JSON.stringify(org)}) process.exit(1)
    `], {
      cwd: join(import.meta.dir, "../.."),
      env,
      stdout: "ignore",
      stderr: "inherit",
    })
    expect(await reader.exited).toBe(0)
    expect(selection.exitCode).toBeNull()
  } finally {
    if (selection.exitCode === null) {
      selection.stdin.write("\x03")
      selection.stdin.flush()
    }
    await selection.exited
    authorizing = undefined
  }
}, 20_000)

linux("select-organization personal returns to the personal account", async () => {
  const dir = home("kilo-cli-personal-")
  expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
  const org = randomUUID()
  const storeDir = join(dir, "data", "kilo-uts")
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    const sid = randomUUID()
    const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
    const policy = { sub: record.grant.sub, key: record.grant.key, org, sid, refresh }
    grants.set(refresh, { sub: policy.sub, sid, org })
    await store.rememberPolicy(policy)
    store.verify(record.grant.sub)
    await store.write({ ...record, policy })
  }, fileCredentials(storeDir))
  const personal = await run(dir, ["account", "select-organization", "personal"])
  expect(personal.exit).toBe(0)
  expect(personal.stdout).toContain("Selected Kilo personal account")
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    expect(record.policy).toBeUndefined()
  }, fileCredentials(storeDir))
}, 60_000)

linux("account personal switches from an active organization back to Personal", async () => {
  const dir = home("kilo-cli-account-personal-")
  expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
  const org = randomUUID()
  const storeDir = join(dir, "data", "kilo-uts")
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    const sid = randomUUID()
    const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
    const policy = { sub: record.grant.sub, key: record.grant.key, org, sid, refresh }
    grants.set(refresh, { sub: policy.sub, sid, org })
    await store.rememberPolicy(policy)
    store.verify(record.grant.sub)
    await store.write({ ...record, policy })
  }, fileCredentials(storeDir))
  const selected = await run(dir, ["profile", "--json"])
  expect(JSON.parse(selected.stdout)).toMatchObject({ organizationId: org })

  const personal = await run(dir, ["account", "personal"])
  expect(personal.exit).toBe(0)
  expect(personal.stderr).not.toContain("Usage:")
  expect(personal.stdout).toContain("Selected Kilo personal account")
  const cleared = await run(dir, ["profile", "--json"])
  expect(cleared.exit).toBe(0)
  expect(JSON.parse(cleared.stdout)).toMatchObject({ team: "Personal", organizationId: null })
}, 120_000)

linux("account personal refuses extra arguments", async () => {
  const rejected = await run(home("kilo-cli-account-personal-args-"), ["account", "personal", "--device"])
  expect(rejected.exit).toBe(1)
  expect(rejected.stderr).toContain("Usage:")
})

linux("account status reports the selected organization and returns to Personal after switching back", async () => {
  const dir = home("kilo-cli-status-org-")
  expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)

  const initial = await run(dir, ["account", "status"])
  expect(initial.exit).toBe(0)
  expect(initial.stdout.trim()).toBe("Signed in to Kilo\nSelected account: Personal")

  const org = randomUUID()
  const storeDir = join(dir, "data", "kilo-uts")
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    const sid = randomUUID()
    const refresh =
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    const policy = { sub: record.grant.sub, key: record.grant.key, org, sid, refresh }
    grants.set(refresh, { sub: policy.sub, sid, org })
    await store.rememberPolicy(policy)
    store.verify(record.grant.sub)
    await store.write({ ...record, policy })
  }, fileCredentials(storeDir))

  const selected = await run(dir, ["account", "status"])
  expect(selected.exit).toBe(0)
  expect(selected.stdout.trim()).toBe(`Signed in to Kilo\nSelected organization: Synthetic Org (${org})`)
  expect(selected.stdout).not.toContain("personal account")

  expect((await run(dir, ["account", "personal"])).exit).toBe(0)
  const restored = await run(dir, ["account", "status"])
  expect(restored.exit).toBe(0)
  expect(restored.stdout.trim()).toBe("Signed in to Kilo\nSelected account: Personal")

  try {
    personalDisabled = true
    const orgOnly = await run(dir, ["account", "status"])
    expect(orgOnly.exit).toBe(0)
    expect(orgOnly.stdout.trim()).toBe(
      "Signed in to Kilo\nSelected organization: none (personal account disabled; run `kilo account select-organization <id>`)",
    )
    personalDisabled = false

    profileSubjectOverride = "foreign-subject"
    const mismatched = await run(dir, ["account", "status"])
    expect(mismatched.exit).toBe(1)
    expect(mismatched.stdout.trim()).toBe("")
    expect(mismatched.stderr).toContain("Unexpected Kilo profile identity")
    profileSubjectOverride = undefined

    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    profileGate = { entered, release }
    const pendingStatus = run(dir, ["account", "status"])
    const reachedGate = await Promise.race([
      entered.promise.then(() => true),
      pendingStatus.then(() => false),
    ])
    expect(reachedGate).toBe(true)
    // Status releases the account-store lock before fetching profile metadata, so logout does not hit account_busy.
    const logout = await run(dir, ["account", "logout"])
    release.resolve()
    const staleStatus = await pendingStatus
    expect(logout.exit).toBe(0)
    expect(staleStatus.exit).toBe(1)
    expect(staleStatus.stdout.trim()).toBe("")
    expect(staleStatus.stderr).toContain("The Kilo account changed")
  } finally {
    personalDisabled = false
    profileSubjectOverride = undefined
    profileGate?.release.resolve()
    profileGate = undefined
  }
}, 120_000)

async function prepareOrganizationDevice(dir: string) {
  expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
  const storeDir = join(dir, "data", "kilo-uts")
  let subject = ""
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    subject = record.grant.sub
  }, fileCredentials(storeDir))
  const org = randomUUID()
  // The issuer lists an organization only after it has seen the account's grant for it.
  grants.set("kilo_rt_known_" + org, { sub: subject, sid: randomUUID(), org })
  deviceSubject = subject
  devicePolicySid = undefined
  return { org, storeDir }
}

async function assertOrganizationSelected(storeDir: string, org: string) {
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    expect(record.policy?.org).toBe(org)
    expect(record.policy?.sid).toBe(devicePolicySid)
  }, fileCredentials(storeDir))
}

/** Runs the command under a terminal, so `loginFlow` sees a TTY like a local desktop shell. */
function browserTerminal(dir: string, args: string[]) {
  const child = Bun.spawn(["script", "-qec", command(args).map(quote).join(" "), "/dev/null"], {
    cwd: dir,
    env: { ...environment(dir), DISPLAY: ":0" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  return settle(child)
}

linux("select-organization chooses the device flow when no terminal is attached", async () => {
  const dir = home("kilo-cli-device-org-auto-")
  const { org, storeDir } = await prepareOrganizationDevice(dir)
  authorizeRequests = 0
  try {
    const selected = await run(dir, ["account", "select-organization", org])
    expect(selected.exit).toBe(0)
    expect(selected.stdout).toContain("Open " + issuer + "/device\nEnter code: BCDF-GHJK")
    expect(selected.stdout).toContain("Selected Kilo organization " + org)
    expect(authorizeRequests).toBe(0)
    await assertOrganizationSelected(storeDir, org)
  } finally {
    deviceSubject = undefined
    devicePolicySid = undefined
  }
}, 60_000)

linux("select-organization accepts --device in a browser-capable terminal", async () => {
  const dir = home("kilo-cli-device-org-flag-")
  const { org, storeDir } = await prepareOrganizationDevice(dir)
  authorizeRequests = 0
  try {
    const selected = await browserTerminal(dir, ["account", "select-organization", org, "--device"])
    expect(selected.exit).toBe(0)
    expect(selected.output).toContain("Open " + issuer + "/device")
    expect(selected.output).toContain("Enter code: BCDF-GHJK")
    expect(selected.output).toContain("Selected Kilo organization " + org)
    expect(authorizeRequests).toBe(0)
    await assertOrganizationSelected(storeDir, org)
  } finally {
    deviceSubject = undefined
    devicePolicySid = undefined
  }
}, 60_000)

linux("select-organization refuses the device flag for the personal account", async () => {
  const rejected = await run(home("kilo-cli-device-personal-"), [
    "account",
    "select-organization",
    "personal",
    "--device",
  ])
  expect(rejected.exit).toBe(1)
  expect(rejected.stderr).toContain("select-organization <id> [--device] | personal")
})

linux(
  "profile reports the selected organization and returns to personal after clearing it",
  async () => {
    const dir = home("kilo-cli-profile-org-")
    expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)

    const unselected = await run(dir, ["profile", "--json"])
    expect(unselected.exit).toBe(0)
    expect(JSON.parse(unselected.stdout)).toMatchObject({ team: "Personal", organizationId: null })

    const org = randomUUID()
    const storeDir = join(dir, "data", "kilo-uts")
    await withAccountStore(storeDir, "development", async (store) => {
      const record = await store.read()
      if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
      const sid = randomUUID()
      const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
      const policy = { sub: record.grant.sub, key: record.grant.key, org, sid, refresh }
      grants.set(refresh, { sub: policy.sub, sid, org })
      await store.rememberPolicy(policy)
      store.verify(record.grant.sub)
      await store.write({ ...record, policy })
    }, fileCredentials(storeDir))

    const human = await run(dir, ["profile"])
    expect(human.exit).toBe(0)
    expect(human.stdout).toContain("Team: Synthetic Org")
    expect(human.stdout).toContain("Personal balance:")
    const selected = await run(dir, ["profile", "--json"])
    expect(selected.exit).toBe(0)
    expect(JSON.parse(selected.stdout)).toMatchObject({ team: "Synthetic Org", organizationId: org })

    expect((await run(dir, ["account", "select-organization", "personal"])).exit).toBe(0)
    const cleared = await run(dir, ["profile", "--json"])
    expect(cleared.exit).toBe(0)
    expect(JSON.parse(cleared.stdout)).toMatchObject({ team: "Personal", organizationId: null })
  },
  120_000,
)

linux("select-organization refuses to leave a locked or personal-disabled account", async () => {
  const dir = home("kilo-cli-locked-")
  expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
  const org = randomUUID()
  const storeDir = join(dir, "data", "kilo-uts")
  let seeded: string | undefined
  await withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    const sid = randomUUID()
    const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
    const policy = { sub: record.grant.sub, key: record.grant.key, org, sid, refresh }
    seeded = sid
    grants.set(refresh, { sub: policy.sub, sid, org })
    await store.rememberPolicy(policy)
    store.verify(record.grant.sub)
    await store.write({ ...record, policy })
  }, fileCredentials(storeDir))
  const preserved = async () => {
    await withAccountStore(storeDir, "development", async (store) => {
      const record = await store.read()
      if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
      expect(record.policy?.org).toBe(org)
      expect(record.policy?.sid).toBe(seeded)
    }, fileCredentials(storeDir))
  }
  try {
    lockedOrg = org
    const locked = await run(dir, ["account", "select-organization", "personal"])
    expect(locked.exit).toBe(1)
    expect(locked.stderr).toContain("restricted to its required organization")
    await preserved()
    const other = await run(dir, ["account", "select-organization", randomUUID()])
    expect(other.exit).toBe(1)
    expect(other.stderr).toContain("restricted to its required organization")
    await preserved()
    lockedOrg = undefined
    personalDisabled = true
    const disabled = await run(dir, ["account", "select-organization", "personal"])
    expect(disabled.exit).toBe(1)
    expect(disabled.stderr).toContain("Personal account access is disabled")
    await preserved()
  } finally {
    lockedOrg = undefined
    personalDisabled = false
  }
}, 60_000)

linux(
  "a fresh non-interactive device login signs in without an approval prompt",
  async () => {
    const dir = home("kilo-cli-fresh-")
    const login = await run(dir, ["account", "login", "--device"])
    expect(login).toMatchObject({ exit: 0 })
    expect(login.stderr).not.toContain("Approve the Kilo account")
    const status = await run(dir, ["account", "status"])
    expect(status.exit).toBe(0)
    expect(status.stdout.trim()).toBe("Signed in to Kilo\nSelected account: Personal")
    const profile = await run(dir, ["account", "profile"])
    expect(profile.exit).toBe(0)
    expect(JSON.parse(profile.stdout).email).toContain("@example.invalid")
  },
  60_000,
)

linux(
  "a different account can sign in after a sign-out",
  async () => {
    const dir = home("kilo-cli-switch-")
    expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
    expect((await run(dir, ["account", "logout"])).exit).toBe(0)
    const second = await run(dir, ["account", "login", "--device"])
    expect(second).toMatchObject({ exit: 0 })
    expect(second.stderr).not.toContain("does not match")
  },
  90_000,
)

linux(
  "a second login before sign-out refuses to replace the active grant",
  async () => {
    const dir = home("kilo-cli-inactive-")
    expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
    const config = seedOldConfig(dir)
    const retry = await run(dir, ["account", "login", "--device"])
    expect(retry.exit).toBe(1)
    expect(retry.stderr).toContain("already exists")
    expect(Object.hasOwn(JSON.parse(readFileSync(config, "utf8")).providers[0], "kilocodeToken")).toBe(true)
  },
  60_000,
)

/** An organization the issuer lists for every account; it needs browser consent before its policy can be minted. */
function ssoOrganization() {
  const org = randomUUID()
  grants.set("kilo_rt_listed_" + org, { sub: "synthetic-member", sid: randomUUID(), org })
  return org
}

async function selectedPolicy(dir: string) {
  const storeDir = join(dir, "data", "kilo-uts")
  return withAccountStore(storeDir, "development", async (store) => {
    const record = await store.read()
    if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
    return record.policy?.org
  }, fileCredentials(storeDir))
}

linux(
  "login --device chains a default SSO organization into its device approval",
  async () => {
    const dir = home("kilo-cli-login-sso-")
    const org = ssoOrganization()
    defaultOrg = org
    try {
      const login = await run(dir, ["account", "login", "--device"])
      expect(login.exit).toBe(0)
      expect(login.stdout).toContain(`Authorizing Kilo organization Synthetic Org (${org})...`)
      expect(login.stdout.match(/Enter code: BCDF-GHJK/g)).toHaveLength(2)
      expect(login.stdout).toContain(`Signed in to Kilo organization ${org}`)
      expect(login.stdout).not.toContain("Signed in to the Kilo personal account")
      expect(await selectedPolicy(dir)).toBe(org)
    } finally {
      defaultOrg = undefined
    }
  },
  60_000,
)

linux(
  "a refused default SSO organization keeps the personal sign-in and names the command to retry",
  async () => {
    const dir = home("kilo-cli-login-sso-denied-")
    const org = ssoOrganization()
    defaultOrg = org
    organizationDenied = true
    try {
      const login = await run(dir, ["account", "login", "--device"])
      expect(login.exit).toBe(0)
      expect(login.stdout).toContain("Signed in to the Kilo personal account")
      expect(login.stderr).toContain(`run \`kilo account select-organization ${org} --device\` to use it`)
      expect(await selectedPolicy(dir)).toBeUndefined()
      const status = await run(dir, ["account", "status"])
      expect(status.stdout.trim()).toBe("Signed in to Kilo\nSelected account: Personal")
    } finally {
      defaultOrg = undefined
      organizationDenied = false
    }
  },
  60_000,
)

linux(
  "a personal sign-in lists the organizations it can select",
  async () => {
    const dir = home("kilo-cli-login-orgs-")
    const org = ssoOrganization()
    const login = await run(dir, ["account", "login", "--device"])
    expect(login.exit).toBe(0)
    expect(login.stdout).toContain("Signed in to the Kilo personal account")
    expect(login.stdout).toContain(`Synthetic Org (${org})`)
    expect(login.stdout).toContain("Run `kilo account select-organization <id> --device` to use one.")
    expect(await selectedPolicy(dir)).toBeUndefined()
  },
  60_000,
)

linux(
  "login --device signs in to a locked SSO organization through its device approval",
  async () => {
    const dir = home("kilo-cli-login-locked-")
    const org = ssoOrganization()
    lockedOrg = org
    try {
      const login = await run(dir, ["account", "login", "--device"])
      expect(login.exit).toBe(0)
      expect(login.stdout.match(/Enter code: BCDF-GHJK/g)).toHaveLength(2)
      expect(login.stdout).toContain(`Signed in to Kilo organization ${org}`)
      expect(await selectedPolicy(dir)).toBe(org)
    } finally {
      lockedOrg = undefined
    }
  },
  60_000,
)

linux(
  "auth list counts the managed account from the local store without reaching the issuer",
  async () => {
    const dir = home("kilo-cli-auth-list-")
    // Unreachable issuer and profile endpoints: any network read would drop the managed row.
    const offline = {
      ...environment(dir),
      KILO_CLI_UTS_DEV_ISSUER: "http://127.0.0.1:1",
      KILO_CLI_UTS_DEV_PROFILE: "http://127.0.0.1:1/api/profile",
    }
    const list = async () => {
      const child = Bun.spawn(command(["auth", "list"]), { cwd: dir, env: offline, stdout: "pipe", stderr: "pipe" })
      const [exit, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])
      expect(exit).toBe(0)
      return stdout
    }
    const signedOut = await list()
    expect(signedOut).toContain("0 credentials")
    expect(signedOut).not.toContain("managed account")

    expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
    const personal = await list()
    expect(personal).toContain("managed account (personal)")
    expect(personal).toContain("1 credentials")

    const org = randomUUID()
    const storeDir = join(dir, "data", "kilo-uts")
    await withAccountStore(storeDir, "development", async (store) => {
      const record = await store.read()
      if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
      const sid = randomUUID()
      const refresh =
        "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
      const policy = { sub: record.grant.sub, key: record.grant.key, org, sid, refresh }
      grants.set(refresh, { sub: policy.sub, sid, org })
      await store.rememberPolicy(policy)
      store.verify(record.grant.sub)
      await store.write({ ...record, policy })
    }, fileCredentials(storeDir))
    const selected = await list()
    expect(selected).toContain(`managed account (organization ${org})`)
    expect(selected).toContain("1 credentials")

    await withAccountStore(storeDir, "development", async (store) => {
      const record = await store.read()
      if (record?.phase !== "active") throw new Error("Fixture account is not signed in")
      await store.write({ phase: "revoking", refresh: record.grant.refresh })
    }, fileCredentials(storeDir))
    const revoking = await list()
    expect(revoking).toContain("managed account (sign-out pending; run kilo account logout)")
    expect(revoking).toContain("0 credentials")

    await withAccountStore(storeDir, "development", async (store) => {
      await store.clear()
    }, fileCredentials(storeDir))
    expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
    expect((await run(dir, ["account", "logout"])).exit).toBe(0)
    const loggedOut = await list()
    expect(loggedOut).toContain("0 credentials")
    expect(loggedOut).not.toContain("managed account")
  },
  90_000,
)
