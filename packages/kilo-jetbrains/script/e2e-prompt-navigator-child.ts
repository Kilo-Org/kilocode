#!/usr/bin/env bun

/**
 * In-container half of the prompt navigator popup UI E2E. Runs inside the
 * kilo-policy-lab Docker image, starts the loopback UTS/Cloud stand-in, seeds a
 * file-backed managed account and an imported session with many turns, launches headful
 * IntelliJ with the installed plugin and lab plugin, then drives the prompt navigator popup
 * via lab commands and captures full-display screenshots with scrot. No production endpoints or credentials.
 */

import { existsSync } from "node:fs"
import { chmod, cp, mkdir, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { propagateConsent } from "./managed-policy/docker/consent.ts"

const worktree = "/work"

const ORG_A = "11111111-1111-4111-8111-111111111111"
const ORG_B = "22222222-2222-4222-8222-222222222222"
const PROFILE_ID = "33333333-3333-4333-8333-333333333333"
const ENVIRONMENT_ID = "77777777-7777-4777-8777-777777777777"
const WORKSPACE_ID = "worktree_55555555-5555-4555-8555-555555555555"
const SESSION_ID = "ses_00000000000000000000000001"
const SUBJECT = "managed-prompt-navigator-e2e"
const SID = "66666666-6666-4666-8666-666666666666"
const EMAIL = "managed-e2e@example.invalid"
const PRIMARY = "Kilo-Org/kilocode"
const REMOTE = `https://github.com/${PRIMARY}.git`
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const READ_SCOPE = "cloud-agent-next:sessions.read"
const WRITE_SCOPE = "cloud-agent-next:sessions.write"
const GATEWAY_SCOPE = "kilo-gateway:inference"
const REPOSITORY_SCOPE = "kilo-api:cloud-agent.repositories.read"
const ORGANIZATION_SESSIONS_SCOPE = "kilo-api:cloud-agent.sessions.read"
const INTEGRATION_ID = "88888888-8888-4888-8888-888888888888"
const EXTRA_REPOSITORY_ID = 42

function refreshToken() {
  const id = Buffer.from(SID.replaceAll("-", ""), "hex")
  const secret = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1))
  return `kilo_rt_${id.toString("base64url")}${secret.toString("base64url")}`
}

const REFRESH = refreshToken()
const b64 = (value: string) => Buffer.from(value).toString("base64url")
const TERM_GRACE = 10_000

function children(pid: number): number[] {
  const result = Bun.spawnSync(["pgrep", "-P", String(pid)], { stdout: "pipe", stderr: "ignore" })
  if (result.exitCode !== 0) return []
  return new TextDecoder()
    .decode(result.stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0)
}

function processTree(pid: number): number[] {
  return [pid, ...children(pid).flatMap(processTree)]
}

function killTree(pid: number, signal: "SIGTERM" | "SIGKILL" = "SIGTERM") {
  const tree = processTree(pid)
  for (const target of [...tree].reverse()) {
    try {
      process.kill(target, signal)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
        console.warn(`[prompt-nav-child] could not signal ${target} with ${signal}: ${err}`)
      }
    }
  }
  return tree
}

const helpers: Array<{ name: string; proc: ReturnType<typeof Bun.spawn> }> = []

async function stop(proc: ReturnType<typeof Bun.spawn>, graceMs: number, name: string) {
  if (proc.exitCode != null) return
  killTree(proc.pid)
  const exited = await Promise.race([proc.exited.then(() => true), Bun.sleep(graceMs).then(() => false)])
  if (exited || proc.exitCode != null) return
  killTree(proc.pid, "SIGKILL")
  const killed = await Promise.race([proc.exited.then(() => true), Bun.sleep(2_000).then(() => false)])
  if (!killed && proc.exitCode == null) {
    console.warn(`[prompt-nav-child] ${name} (${proc.pid}) did not exit after SIGKILL`)
  }
}

function cmd(args: string[], cwd: string, env?: Record<string, string>) {
  const proc = Bun.spawnSync(args, { cwd, env, stdout: "pipe", stderr: "pipe" })
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  }
}

const outputDir = process.env.KILO_E2E_OUTPUT ?? "/output"
const runId = `jetbrains-prompt-nav-ui-${process.pid}-${Date.now()}`
const tmp = join(tmpdir(), runId)
const artifactsDir = join(outputDir, "artifacts")
const screenshotsDir = join(artifactsDir, "screenshots")
const home = join(tmp, "home")
const projectDir = join(tmp, "project")
const runDir = join(tmp, "run")
const ideDir = join(tmp, "ide")
const ideConfig = join(ideDir, "config")
const ideSystem = join(ideDir, "system")
const ideLogDir = join(ideDir, "log")
const ideProperties = join(ideDir, "idea.properties")
const ideVmOptions = join(ideDir, "idea.vmoptions")
const state = {
  data: join(tmp, "data"),
  config: join(tmp, "config"),
  state: join(tmp, "state"),
  cache: join(tmp, "cache"),
}
await Promise.all(
  [artifactsDir, screenshotsDir, home, projectDir, runDir, ideDir, ...Object.values(state)].map((dir) =>
    mkdir(dir, { recursive: true }),
  ),
)
await chmod(runDir, 0o700)

type Claims = {
  iss: string
  env: "development"
  sub: string
  sid: string
  client_id: "kilo-cli"
  aud: string
  scope: string
  exp: number
  org?: string
  serial: number
}

const tokens = new Map<string, Claims>()
const cloudCalls: Array<{
  method: string
  procedure: string
  org: string | null
  header: string | null
  scope: string
  input: any
  status?: number
  rows?: number
}> = []
let serial = 0
let origin = ""

function token(claim: Claims) {
  const access = `${b64(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64(JSON.stringify(claim))}.sig`
  tokens.set(access, claim)
  return access
}

function bearer(req: Request) {
  const value = req.headers.get("authorization")
  return value?.startsWith("Bearer ") ? value.slice(7) : undefined
}

function respond(req: Request, status: number, body: string) {
  return new Response(body, { status, headers: { "content-type": "application/json" } })
}

const ENVIRONMENT = {
  id: ENVIRONMENT_ID,
  name: "Build environment",
  description: null,
  configurationRevision: 4,
  repositories: [
    { platform: "github", repoFullName: PRIMARY },
    { platform: "github", repoFullName: "Kilo-Org/shared" },
  ],
}

function workspaceSummary(workspaceId: string = WORKSPACE_ID) {
  return {
    workspaceId,
    userId: SUBJECT,
    organizationId: ORG_A,
    name: "Hosted environment workspace",
    repositoryProvider: "github",
    gitUrl: REMOTE,
    gitBranch: "main",
    profileId: PROFILE_ID,
    deletionState: "active",
    created: 1,
    updated: 1,
    lastActivity: 1,
    sessions: [],
    nextSessionCursor: null,
  }
}

let server: ReturnType<typeof Bun.serve>
server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    const path = url.pathname
    const method = req.method
    const access = bearer(req)
    const claim = access ? tokens.get(access) : undefined

    if (method === "GET" && path === "/__e2e/summary") {
      return respond(
        req,
        200,
        JSON.stringify({
          account: EMAIL,
          organization: ORG_A,
          createCalls: cloudCalls.filter((call) => call.procedure === "createHostedWorkspace").length,
          environmentCalls: cloudCalls.filter((call) => call.procedure === "listHostedWorkspaceEnvironments").length,
          repositoryCalls: cloudCalls.filter((call) => call.procedure === "listHostedWorkspaceRepositories").length,
          workspaceCalls: cloudCalls.filter((call) => call.procedure === "listHostedWorkspaces").length,
        }),
      )
    }
    if (method === "GET" && path === "/api.json") return respond(req, 200, "{}")
    if (method === "GET" && path === "/api/v1/models") {
      if (!claim || claim.scope !== GATEWAY_SCOPE) return respond(req, 401, JSON.stringify({ error: "unauthorized" }))
      return respond(
        req,
        200,
        JSON.stringify({
          data: [
            {
              id: "kilo-auto/free",
              name: "Managed E2E Model",
              context_length: 100000,
              max_completion_tokens: 10000,
              supported_parameters: ["tools"],
              pricing: { prompt: "0", completion: "0" },
              isFree: true,
            },
          ],
        }),
      )
    }
    if (method === "GET" && path === "/api/users/notifications")
      return respond(req, 200, JSON.stringify({ notifications: [] }))
    if (method === "GET" && path === "/api/profile/balance")
      return respond(req, 200, JSON.stringify({ balance: 100, isDepleted: false }))
    if (method === "GET" && path === "/api/profile") {
      if (!claim || claim.scope !== PROFILE_SCOPE || claim.org !== undefined)
        return respond(req, 401, JSON.stringify({ error: "unauthorized" }))
      const organizations = [
        { id: ORG_A, name: "Org A", role: "member", managed: true },
        { id: ORG_B, name: "Org B", role: "member", managed: true },
      ]
      const user = { id: SUBJECT, email: EMAIL, name: "Managed E2E" }
      if (url.searchParams.get("client_context") === "v1") {
        return respond(
          req,
          200,
          JSON.stringify({
            user,
            organizations,
            hasPersonalAccount: true,
            clientContext: {
              status: "available",
              lockedOrganizationId: null,
              organizations: [ORG_A, ORG_B].map((id) => ({ id, managed: true })),
            },
          }),
        )
      }
      return respond(req, 200, JSON.stringify({ user, organizations, hasPersonalAccount: true }))
    }
    const policy = /^\/api\/organizations\/([^/]+)\/policy\/permission$/.exec(path)?.[1]
    if (method === "GET" && policy) {
      if (claim?.scope !== POLICY_SCOPE || claim.org !== policy)
        return respond(req, 403, JSON.stringify({ error: "forbidden" }))
      return new Response(
        JSON.stringify({
          schema_version: 2,
          organization_id: policy,
          revision: 1,
          max_age_seconds: 60,
          managed: true,
          policy: {},
        }),
        { status: 200, headers: { "content-type": "application/json", etag: '"managed-e2e"' } },
      )
    }
    if (method === "POST" && path === "/introspect") {
      const form = await req.formData()
      if (form.get("token") !== REFRESH) return respond(req, 200, JSON.stringify({ active: false }))
      return respond(
        req,
        200,
        JSON.stringify({
          active: true,
          iss: origin,
          sub: SUBJECT,
          sid: SID,
          client_id: "kilo-cli",
          token_type: "refresh_token",
          scope: [PROFILE_SCOPE, READ_SCOPE, WRITE_SCOPE, GATEWAY_SCOPE, REPOSITORY_SCOPE, ORGANIZATION_SESSIONS_SCOPE].join(" "),
          exp: Math.floor(Date.now() / 1000) + 600,
        }),
      )
    }
    if (method === "POST" && path === "/revoke") return respond(req, 200, "{}")
    if (method === "POST" && path === "/token") {
      const form = await req.formData()
      const scope = String(form.get("scope") ?? "")
      const org = typeof form.get("org") === "string" && form.get("org") ? String(form.get("org")) : undefined
      const audience = scope.startsWith("cloud-agent-next:")
        ? "cloud-agent-next"
        : scope.startsWith("kilo-gateway:")
          ? "kilo-gateway"
          : "kilo-api"
      const valid =
        form.get("refresh_token") === REFRESH &&
        form.get("resource") === `urn:kilo:service:${audience}` &&
        [
          PROFILE_SCOPE,
          POLICY_SCOPE,
          READ_SCOPE,
          WRITE_SCOPE,
          GATEWAY_SCOPE,
          REPOSITORY_SCOPE,
          ORGANIZATION_SESSIONS_SCOPE,
        ].includes(scope)
      if (!valid) return respond(req, 400, JSON.stringify({ error: "invalid_target" }))
      const access = token({
        iss: origin,
        env: "development",
        sub: SUBJECT,
        sid: SID,
        client_id: "kilo-cli",
        aud: audience,
        scope,
        exp: Math.floor(Date.now() / 1000) + 600,
        ...(org ? { org } : {}),
        serial: ++serial,
      })
      const issued = { access_token: access, expires_in: 600, token_type: "Bearer", scope }
      return respond(req, 200, JSON.stringify({ ...issued, issued_tokens: [{ ...issued, audience }] }))
    }

    if (
      method === "GET" &&
      (path === "/api/trpc/organizations.cloudAgentNext.listGitHubRepositories" ||
        path === "/api/trpc/cloudAgentNext.listGitHubRepositories")
    ) {
      const organizationPath = path.includes("/organizations.")
      if (!claim) return respond(req, 401, JSON.stringify({ error: "unauthorized" }))
      const expectedScope = organizationPath ? ORGANIZATION_SESSIONS_SCOPE : REPOSITORY_SCOPE
      if (claim.scope !== expectedScope) return respond(req, 403, JSON.stringify({ error: "forbidden" }))
      if (organizationPath && claim.org !== ORG_A)
        return respond(req, 403, JSON.stringify({ error: "organization_mismatch" }))
      const header = req.headers.get("x-kilocode-organizationid")
      if ((claim.org ?? null) !== header) return respond(req, 403, JSON.stringify({ error: "organization_mismatch" }))
      cloudCalls.push({
        method,
        procedure: "listGitHubRepositories",
        org: claim.org ?? null,
        header,
        scope: claim.scope,
        input: { path },
      })
      return respond(
        req,
        200,
        JSON.stringify({
          result: {
            data: {
              integrationInstalled: true,
              repositories: [
                { id: 1, fullName: PRIMARY, private: false, platformIntegrationId: INTEGRATION_ID },
                {
                  id: EXTRA_REPOSITORY_ID,
                  fullName: "Kilo-Org/extra",
                  private: false,
                  platformIntegrationId: INTEGRATION_ID,
                },
              ],
            },
          },
        }),
      )
    }

    if (!path.startsWith("/trpc/")) return respond(req, 404, JSON.stringify({ error: "not_found" }))
    if (!claim) return respond(req, 401, JSON.stringify({ error: "unauthorized" }))
    const header = req.headers.get("x-kilocode-organizationid")
    if ((claim.org ?? null) !== header) {
      return respond(
        req,
        403,
        JSON.stringify({ error: { message: "organization_mismatch", data: { code: "organization_mismatch" } } }),
      )
    }
    if (method === "GET" && claim.scope !== READ_SCOPE) return respond(req, 403, JSON.stringify({ error: "forbidden" }))
    if (method === "POST" && claim.scope !== WRITE_SCOPE)
      return respond(req, 403, JSON.stringify({ error: "forbidden" }))

    const procedure = path.replace(/^\/trpc\//, "")
    const text = method === "GET" ? (url.searchParams.get("input") ?? "{}") : await req.text()
    const input = text.trim() ? JSON.parse(text) : {}
    const call = { method, procedure, org: claim.org ?? null, header, scope: claim.scope, input, status: 0 }
    cloudCalls.push(call)
    console.log(`[prompt-nav-child] cloud ${method} ${procedure} org=${claim.org ?? "personal"}`)
    const result = (data: unknown, status = 200) => {
      call.status = status
      return respond(req, status, JSON.stringify({ result: { data } }))
    }

    switch (procedure) {
      case "listHostedWorkspaceProfiles":
        return result({
          personalProfiles: [
            {
              id: PROFILE_ID,
              name: "Org profile",
              description: null,
              ownerType: "user",
              isPersonalDefault: true,
              isOrganizationDefault: false,
            },
          ],
          organizationProfiles: [
            {
              id: PROFILE_ID,
              name: "Org profile",
              description: null,
              ownerType: "organization",
              isPersonalDefault: false,
              isOrganizationDefault: true,
            },
          ],
          personalDefaultProfileId: PROFILE_ID,
          organizationDefaultProfileId: PROFILE_ID,
          effectiveDefaultProfileId: PROFILE_ID,
        })
      case "listHostedWorkspaceRepositories":
        call.rows = 1
        return result({
          hostedAdditionalRepositoriesVersion: 1,
          integrationID: INTEGRATION_ID,
          repositories: [{ id: EXTRA_REPOSITORY_ID, fullName: "Kilo-Org/extra", private: false }],
        })
      case "listHostedWorkspaceEnvironments":
        return result({ hostedEnvironmentsVersion: 1, environments: [ENVIRONMENT] })
      case "createHostedWorkspace":
        return result({
          workspaceId: WORKSPACE_ID,
          cloudAgentSessionId: "cloud-e2e",
          kiloSessionId: SESSION_ID,
          messageId: input.message?.id,
          replayed: false,
        })
      case "listHostedWorkspaces":
        return result({
          items: cloudCalls.some((call) => call.procedure === "createHostedWorkspace") ? [workspaceSummary()] : [],
          nextCursor: null,
        })
      case "setHostedWorkspacePersonalDefaultProfile":
      case "clearHostedWorkspacePersonalDefaultProfile":
        return result({ success: true })
      case "getHostedWorkspace":
        return result(workspaceSummary(input.workspaceId ?? WORKSPACE_ID))
      default:
        call.status = 404
        return respond(req, 404, JSON.stringify({ error: "not_found" }))
    }
  },
})
origin = `http://127.0.0.1:${server.port}`

function git(args: string[]) {
  const result = cmd(["git", ...args], projectDir)
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.err || result.out}`)
  return result.out.trim()
}

async function prepareProject() {
  git(["init", "-q", "-b", "main"])
  git(["config", "user.email", "e2e@example.invalid"])
  git(["config", "user.name", "Kilo E2E"])
  await writeFile(join(projectDir, "README.md"), "# prompt navigator e2e\n")
  git(["add", "README.md"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture"])
  git(["remote", "add", "origin", REMOTE])
  return git(["rev-parse", "HEAD"])
}

function setLine(text: string, key: string, value: string) {
  const prefix = `${key}=`
  const line = `${prefix}${value}`
  const lines = text.split(/\r?\n/)
  let found = false
  const next = lines.map((entry) => {
    if (!entry.startsWith(prefix)) return entry
    found = true
    return line
  })
  if (!found) next.push(line)
  return `${next.join("\n").trimEnd()}\n`
}

async function prepareIdeState() {
  const options = join(ideConfig, "options")
  await mkdir(options, { recursive: true })
  await mkdir(ideSystem, { recursive: true })
  await mkdir(ideLogDir, { recursive: true })
  const cliRoot = "/state/system/kilo/cli"
  if (!existsSync(cliRoot)) throw new Error(`Missing shared cached Core CLI: ${cliRoot}`)
  await mkdir(join(ideSystem, "kilo"), { recursive: true })
  await cp(cliRoot, join(ideSystem, "kilo/cli"), { recursive: true })
  const seeded = existsSync("/state/config/options")
    ? await readdir("/state/config/options", { withFileTypes: true })
    : []
  for (const entry of seeded) {
    if (!entry.isFile()) continue
    if (entry.name === "recentProjects.xml" || entry.name === "kiloHostedProfileSelection.xml") continue
    await cp(join("/state/config/options", entry.name), join(options, entry.name))
  }
  for (const name of ["bundled_plugins.txt", "disabled_plugins.txt", "early-access-registry.txt"]) {
    const source = join("/state/config", name)
    if (existsSync(source)) await cp(source, join(ideConfig, name))
  }
  const properties = await Bun.file("/state/idea.properties").text()
  const entries = [
    ["idea.config.path", ideConfig],
    ["idea.plugins.path", "/state/config/plugins"],
    ["idea.system.path", ideSystem],
    ["idea.log.path", ideLogDir],
  ] as const
  let rendered = properties
  for (const [key, value] of entries) rendered = setLine(rendered, key, value)
  await writeFile(ideProperties, rendered)
  await writeFile(ideVmOptions, setLine(await Bun.file("/state/idea.vmoptions").text(), "-Duser.home", home))
}

async function seedAccount(env: Record<string, string>) {
  const script = join(tmp, "seed-account.ts")
  const repo = worktree.replaceAll("\\", "/")
  await writeFile(
    script,
    `import { generateKeyPairSync } from "node:crypto"
import { accountLocation } from ${JSON.stringify(join(repo, "packages/opencode/src/kilocode/account/local.ts"))}
import { fileCredentials } from ${JSON.stringify(join(repo, "packages/opencode/src/kilocode/account/file.ts"))}
import { withAccountStore } from ${JSON.stringify(join(repo, "packages/opencode/src/kilocode/account/store.ts"))}
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey
  .export({ type: "pkcs8", format: "der" }).toString("base64url")
const location = accountLocation()
const factory = fileCredentials(location.dir)
await withAccountStore(location.dir, location.env, async (store) => {
  store.verify(${JSON.stringify(SUBJECT)})
  await store.write({
    phase: "active",
    grant: { sub: ${JSON.stringify(SUBJECT)}, sid: ${JSON.stringify(SID)}, key, refresh: ${JSON.stringify(REFRESH)} },
  })
}, undefined, async () => ({ name: "file", factory }))
`,
  )
  const proc = Bun.spawn([process.execPath, script], { cwd: worktree, env, stdout: "pipe", stderr: "pipe" })
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (code !== 0) throw new Error(`account seed failed (${code}): ${err || out}`)
}

const PROMPT_COUNT = 45
const FIXTURE_ID = "ses_00000000000000000000000002"

function fixture(version: string) {
  const base = Date.now() - PROMPT_COUNT * 120_000
  const messages: Array<{ info: Record<string, unknown>; parts: Array<Record<string, unknown>> }> = []
  for (let i = 0; i < PROMPT_COUNT; i++) {
    const at = base + i * 120_000
    const userId = `msg_pn_${String(i * 2 + 1).padStart(4, "0")}`
    const answerId = `msg_pn_${String(i * 2 + 2).padStart(4, "0")}`
    messages.push({
      info: {
        id: userId,
        sessionID: FIXTURE_ID,
        role: "user",
        time: { created: at },
        agent: "build",
        model: { providerID: "kilo", modelID: "kilo-auto/free" },
      },
      parts: [
        {
          id: `prt_pn_u_${String(i).padStart(4, "0")}`,
          sessionID: FIXTURE_ID,
          messageID: userId,
          type: "text",
          text: `E2E prompt ${i + 1} for the prompt navigator popup`,
        },
      ],
    })
    messages.push({
      info: {
        id: answerId,
        sessionID: FIXTURE_ID,
        role: "assistant",
        time: { created: at + 1, completed: at + 2 },
        parentID: userId,
        modelID: "kilo-auto/free",
        providerID: "kilo",
        mode: "build",
        agent: "build",
        path: { cwd: projectDir, root: projectDir },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      },
      parts: [
        {
          id: `prt_pn_a_${String(i).padStart(4, "0")}`,
          sessionID: FIXTURE_ID,
          messageID: answerId,
          type: "text",
          text: `E2E answer ${i + 1} for the prompt navigator popup`,
        },
      ],
    })
  }
  return {
    info: {
      id: FIXTURE_ID,
      slug: "prompt-navigator-e2e",
      title: "Prompt navigator E2E",
      version,
      time: { created: base, updated: base + PROMPT_COUNT * 120_000 },
      agent: "build",
      model: { id: "kilo-auto/free", providerID: "kilo" },
    },
    messages,
  }
}

async function importSession(binary: string, version: string) {
  const file = join(tmp, "session.json")
  await writeFile(file, JSON.stringify(fixture(version), null, 2))
  const result = run([binary, "import", file], {
    cwd: projectDir,
    env: { ...process.env, ...fixtureEnv() },
    timeout: 120_000,
  })
  console.log(`[prompt-nav-child] import exit=${result.code} out=${result.out} err=${result.err}`)
  if (result.code !== 0) throw new Error(`kilo import failed (${result.code}): ${result.err || result.out}`)
}

function fixtureEnv(): Record<string, string> {
  return {
    HOME: home,
    USER: "ideuser",
    LOGNAME: "ideuser",
    XDG_DATA_HOME: state.data,
    XDG_CONFIG_HOME: state.config,
    XDG_CACHE_HOME: state.cache,
    XDG_STATE_HOME: state.state,
    KILO_TEST_HOME: home,
    KILO_ACCOUNT_BACKEND: "file",
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_ISSUER: origin,
    KILO_CLI_UTS_DEV_PROFILE: `${origin}/api/profile`,
    KILO_CLI_UTS_DEV_GATEWAY: `${origin}/api/v1`,
    KILO_API_URL: origin,
    KILO_SESSION_INGEST_URL: origin,
    CLOUD_AGENT_NEXT_BASE_URL: origin,
    KILO_WEB_APP_URL: origin,
    KILO_MODELS_URL: origin,
    KILO_AI_GATEWAY_URL: origin,
    KILO_ORGANIZATION_ID: ORG_A,
    KILO_DISABLE_AUTOUPDATE: "1",
    KILO_DISABLE_DEFAULT_PLUGINS: "true",
    KILO_DISABLE_CLAUDE_CODE: "1",
    KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace",
    KILO_TELEMETRY_LEVEL: "off",
    KILO_REMOTE: "1",
  }
}

function run(args: string[], opts: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const proc = Bun.spawnSync(args, {
    cwd: opts.cwd ?? worktree,
    env: opts.env ?? (process.env as Record<string, string>),
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeout ?? 60_000,
  })
  return { code: proc.exitCode, out: proc.stdout.toString().trim(), err: proc.stderr.toString().trim() }
}

function must(args: string[], opts: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const result = run(args, opts)
  if (result.code !== 0) throw new Error(`${args.join(" ")} failed (${result.code}): ${result.err || result.out}`)
  return result.out
}

const display = ":99"

async function startDesktop() {
  const bus = `unix:path=${join(runDir, "bus")}`
  const env = {
    ...process.env,
    ...fixtureEnv(),
    DISPLAY: display,
    XDG_RUNTIME_DIR: runDir,
    DBUS_SESSION_BUS_ADDRESS: bus,
  }
  const vnc = Bun.spawn(
    [
      "Xtigervnc",
      display,
      "-geometry",
      "1440x900",
      "-depth",
      "24",
      "-localhost",
      "yes",
      "-rfbport",
      "5999",
      "-SecurityTypes",
      "None",
      "-nolisten",
      "tcp",
      "-AlwaysShared",
      "-desktop",
      "Kilo Prompt Navigator E2E",
    ],
    { env, stdout: "ignore", stderr: "ignore" },
  )
  helpers.push({ name: "Xtigervnc", proc: vnc })
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (run(["xdpyinfo", "-display", display], { env, timeout: 5000 }).code === 0) break
    await Bun.sleep(100)
  }
  if (Date.now() >= deadline) throw new Error("Virtual display did not start")
  const busProc = Bun.spawn(["dbus-daemon", "--session", "--nofork", "--nopidfile", `--address=${bus}`], {
    env,
    stdout: "ignore",
    stderr: "ignore",
  })
  helpers.push({ name: "dbus-daemon", proc: busProc })
  const wm = Bun.spawn(["openbox", "--sm-disable"], { env, stdout: "ignore", stderr: "ignore" })
  helpers.push({ name: "openbox", proc: wm })
  await Bun.sleep(300)
  return env
}

async function waitLab(fn: () => Promise<boolean>, timeoutMs: number, what: string) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await Bun.sleep(500)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

async function lab(action: string, value = ""): Promise<Record<string, string>> {
  const response = await fetch("http://127.0.0.1:6335/cmd", {
    method: "POST",
    body: `${action}\t${value}`,
    signal: AbortSignal.timeout(action === "ready" ? 120_000 : 60_000),
  })
  const text = await response.text()
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith("KILO_LAB:"))
  if (!line) throw new Error(`Unexpected IDE channel response for ${action}: ${text.slice(0, 200)}`)
  const data: Record<string, string> = {}
  for (const pair of line.slice("KILO_LAB:".length).trim().split(/\s+/).filter(Boolean)) {
    const index = pair.indexOf("=")
    if (index > 0) data[pair.slice(0, index)] = Buffer.from(pair.slice(index + 1), "base64").toString("utf8")
  }
  if (data.error) throw new Error(`IDE ${action}: ${data.error}`)
  return data
}

async function fullscreen(project: string) {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    const listed = run(["wmctrl", "-lx"], { env: { ...process.env, DISPLAY: display }, timeout: 5000 })
    if (listed.code === 0) {
      const rows = listed.out.split("\n").filter(Boolean)
      const hit =
        rows.find((line) => /idea/i.test(line) && !/Settings|Agreement|Data Sharing/i.test(line)) ??
        rows.find((line) => line.includes(join(project).split("/").at(-1)!))
      if (hit) {
        const id = hit.split(/\s+/)[0]!
        if (
          run(["wmctrl", "-i", "-r", id, "-b", "add,fullscreen"], { env: { ...process.env, DISPLAY: display } })
            .code === 0
        ) {
          await Bun.sleep(600)
          return true
        }
      }
    }
    await Bun.sleep(250)
  }
  return false
}

async function capture(path: string) {
  must(["scrot", "-o", path], { env: { ...process.env, DISPLAY: display }, timeout: 10_000 })
}

async function waitRail(predicate: (info: Record<string, string>) => boolean, what: string) {
  let info: Record<string, string> = {}
  let hits = 0
  await waitLab(
    async () => {
      info = await lab("rail").catch(() => ({}))
      hits = predicate(info) ? hits + 1 : 0
      return hits >= 2
    },
    30_000,
    what,
  )
  return info
}

const sleep = (ms: number) => Bun.sleep(ms)

let ide: ReturnType<typeof Bun.spawn> | undefined
let childExit = 1
try {
  const commit = await prepareProject()
  await mkdir(join(state.config, "kilo"), { recursive: true })
  await writeFile(
    join(state.config, "kilo", "kilo.jsonc"),
    JSON.stringify({ model: "kilo/kilo-auto/free", small_model: "kilo/kilo-auto/free", formatter: false }),
  )
  await seedAccount({ ...process.env, ...fixtureEnv() } as Record<string, string>)
  propagateConsent("/state/home", { home, data: state.data })
  await prepareIdeState()
  const evidence = JSON.parse(await Bun.file("/state/evidence.json").text())
  const platform = `linux-${process.arch === "arm64" ? "arm64" : "x64"}`
  const binary = join(ideSystem, "kilo/cli", evidence.cliVersion, platform, "bin/kilo")
  if (!existsSync(binary)) throw new Error(`Missing cached Core binary: ${binary}`)
  await importSession(binary, evidence.cliVersion)
  console.log(`[prompt-nav-child] origin=${origin} project=${commit} output=${outputDir}`)

  const desktopEnv = await startDesktop()
  const ideLog = join(outputDir, "ide.log")
  ide = Bun.spawn(["bash", "-c", 'exec /opt/idea/bin/idea "$1" >> "$2" 2>&1', "bash", projectDir, ideLog], {
    cwd: projectDir,
    env: {
      ...desktopEnv,
      IDEA_PROPERTIES: ideProperties,
      IDEA_VM_OPTIONS: ideVmOptions,
      KILO_LAB_PORT: "6335",
      KILO_LAB_BINARY: binary,
      KILO_LAB_STATE: "/state",
      KILO_LAB_ARTIFACTS: outputDir,
    },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  })

  let ready: Record<string, string> | undefined
  let lastError = ""
  const readyDeadline = Date.now() + 180_000
  while (Date.now() < readyDeadline) {
    if (ide.exitCode != null)
      throw new Error(
        `IDE exited early (${ide.exitCode}): ${await Bun.file(ideLog)
          .text()
          .catch(() => "")}`,
      )
    try {
      ready = await lab("ready")
      break
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      await sleep(1000)
    }
  }
  if (!ready) {
    await capture(join(outputDir, "startup-timeout.png")).catch(() => {})
    const tail = await Bun.file(ideLog)
      .text()
      .catch(() => "")
    throw new Error(`IDE lab did not become ready: ${lastError}; log=${tail.slice(-2000)}`)
  }
  if (ready.version !== evidence.cliVersion)
    throw new Error(`Unexpected Core version ${ready.version} (expected ${evidence.cliVersion})`)
  if (ready.org !== ORG_A) throw new Error(`Unexpected active organization ${ready.org} (expected ${ORG_A})`)
  console.log(`[prompt-nav-child] ready version=${ready.version} org=${ready.org}`)
  await fullscreen(projectDir)

  await lab("sessionOpen", FIXTURE_ID)
  let idle: Record<string, string> = {}
  await waitLab(
    async () => {
      idle = await lab("rail").catch(() => ({}))
      return Number(idle.items ?? 0) >= PROMPT_COUNT && idle.railShowing === "true"
    },
    60_000,
    "prompt rail with imported turns",
  )
  const before = await lab("rail")
  const initialShot = join(screenshotsDir, "prompt-rail.png")
  await capture(initialShot)
  console.log(`[prompt-nav-child] before=${JSON.stringify(before)}`)

  const lastIndex = PROMPT_COUNT - 1
  await lab("railHover", "last")
  const hoverLast = await waitRail(
    (info) =>
      info.popup === "true" &&
      info.selected === String(lastIndex) &&
      info.selectedFullyVisible === "true" &&
      info.lastFullyVisible === "true" &&
      Number(info.viewPositionY ?? 0) > 0,
    "latest prompt revealed in the navigator popup",
  )
  console.log(`[prompt-nav-child] hoverLast=${JSON.stringify(hoverLast)}`)
  const lastShot = join(screenshotsDir, "prompt-navigator-last.png")
  await capture(lastShot)

  await lab("railHover", "0")
  const hoverFirst = await waitRail(
    (info) => info.popup === "true" && info.selected === "0" && info.selectedFullyVisible === "true",
    "first prompt revealed in the navigator popup",
  )
  console.log(`[prompt-nav-child] hoverFirst=${JSON.stringify(hoverFirst)}`)
  const firstShot = join(screenshotsDir, "prompt-navigator-first.png")
  await capture(firstShot)

  await lab("railLatest")
  const latest = await waitRail(
    (info) =>
      info.popup === "true" &&
      info.selected === String(lastIndex) &&
      info.selectedFullyVisible === "true" &&
      info.lastFullyVisible === "true" &&
      Number(info.viewPositionY ?? 0) > 0,
    "Latest button reveal in the navigator popup",
  )
  console.log(`[prompt-nav-child] latest=${JSON.stringify(latest)}`)
  const latestShot = join(screenshotsDir, "prompt-navigator-latest.png")
  await capture(latestShot)

  const checks = {
    railVisible: before.railShowing === "true" && Number(before.items ?? 0) >= PROMPT_COUNT,
    popupOpenedOnLast: hoverLast.popup === "true",
    lastSelected: hoverLast.selected === String(PROMPT_COUNT - 1),
    lastRowRevealed: hoverLast.selectedFullyVisible === "true" && hoverLast.lastFullyVisible === "true",
    listScrolled: Number(hoverLast.viewPositionY ?? 0) > 0,
    popupOpenedOnFirst: hoverFirst.popup === "true" && hoverFirst.selected === "0",
    firstRowRevealed: hoverFirst.selectedFullyVisible === "true",
    latestButtonSelectsLast: latest.popup === "true" && latest.selected === String(PROMPT_COUNT - 1),
    latestButtonRevealsLast: latest.lastFullyVisible === "true" && Number(latest.viewPositionY ?? 0) > 0,
    railScreenshot: existsSync(initialShot),
    lastScreenshot: existsSync(lastShot),
    firstScreenshot: existsSync(firstShot),
    latestScreenshot: existsSync(latestShot),
  }
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name)
  const result = {
    passed: failed.length === 0,
    failed,
    checks,
    revision: run(["git", "rev-parse", "HEAD"], { cwd: worktree }).out,
    cliVersion: evidence.cliVersion,
    ideaLog: ideLog,
    before,
    hoverLast,
    hoverFirst,
    latest,
    screenshots: { rail: initialShot, last: lastShot, first: firstShot, latest: latestShot },
  }
  await writeFile(join(outputDir, "child-result.json"), JSON.stringify(result, null, 2))
  console.log(`[prompt-nav-child] checks=${JSON.stringify(checks)}`)
  console.log(`[prompt-nav-child] result=${join(outputDir, "child-result.json")}`)
  childExit = failed.length === 0 ? 0 : 1
} catch (err) {
  console.error(`[prompt-nav-child] ERROR: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
  await capture(join(outputDir, "failure.png")).catch(() => {})
  const result = {
    passed: false,
    error: err instanceof Error ? err.message : String(err),
    cloudCalls: cloudCalls.map((call) => ({ method: call.method, procedure: call.procedure, org: call.org })),
  }
  await writeFile(join(outputDir, "child-result.json"), JSON.stringify(result, null, 2)).catch(() => {})
  childExit = 1
} finally {
  try {
    if (ide) await stop(ide, TERM_GRACE, "IDE")
  } catch (err) {
    console.warn(`[prompt-nav-child] IDE stop failed: ${err instanceof Error ? err.message : String(err)}`)
  }
  for (const helper of helpers.reverse()) {
    try {
      await stop(helper.proc, 3_000, helper.name)
    } catch (err) {
      console.warn(`[prompt-nav-child] ${helper.name} stop failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  await server.stop(true).catch((err) => {
    console.warn(`[prompt-nav-child] fixture server stop failed: ${err instanceof Error ? err.message : String(err)}`)
  })
  process.exit(childExit)
}
