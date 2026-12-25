#!/usr/bin/env bun

/**
 * Local hosted-environment dialog UI E2E through the headful Starter/Driver adapter.
 *
 * Starts a loopback UTS issuer/profile/policy stand-in and Cloud tRPC stand-in, seeds a
 * file-backed managed account under an isolated HOME/XDG state, then runs the real JetBrains
 * split-mode plugin + local repo CLI. The driver opens Agent Manager > Cloud Task, waits for the
 * retained Swing HostedWorkspaceDialog, selects the saved environment, captures a Starter
 * heartbeat screenshot of the dialog, clicks Create, and waits for the hosted workspace editor.
 * The script then asserts the Cloud stand-in received the exact environment-backed create request.
 *
 * No production endpoints or credentials are used.
 */

import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { generateKeyPairSync } from "node:crypto"
import { join, resolve } from "node:path"
import { driverEnv } from "../../kilo-e2e/src/env.ts"

const root = resolve(import.meta.dir, "..")
const worktree = resolve(root, "..", "..")

const ORG_A = "11111111-1111-4111-8111-111111111111"
const ORG_B = "22222222-2222-4222-8222-222222222222"
const PROFILE_ID = "33333333-3333-4333-8333-333333333333"
const OPERATION = "44444444-4444-4444-8444-444444444444"
const ENVIRONMENT_ID = "77777777-7777-4777-8777-777777777777"
const WORKSPACE_ID = "worktree_55555555-5555-4555-8555-555555555555"
const SESSION_ID = "ses_00000000000000000000000001"
const SUBJECT = "managed-hosted-environment-e2e"
const SID = "66666666-6666-4666-8666-666666666666"
const EMAIL = "managed-e2e@example.invalid"
const PRIMARY = "Kilo-Org/kilocode"
const REMOTE = `https://github.com/${PRIMARY}.git`
const API_KEY = "e2e-local-hosted-environment-ui-key"
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const READ_SCOPE = "cloud-agent-next:sessions.read"
const WRITE_SCOPE = "cloud-agent-next:sessions.write"
const GATEWAY_SCOPE = "kilo-gateway:inference"

function refreshToken() {
  const id = Buffer.from(SID.replaceAll("-", ""), "hex")
  const secret = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1))
  return `kilo_rt_${id.toString("base64url")}${secret.toString("base64url")}`
}

const REFRESH = refreshToken()
const b64 = (value: string) => Buffer.from(value).toString("base64url")
const TERM_GRACE = 10_000
const BUILD_TIMEOUT_MS = Number(process.env.KILO_E2E_BUILD_TIMEOUT_MS) > 0 ? Number(process.env.KILO_E2E_BUILD_TIMEOUT_MS) : 10 * 60_000
const UI_TIMEOUT_MS = Number(process.env.KILO_E2E_UI_TIMEOUT_MS) > 0 ? Number(process.env.KILO_E2E_UI_TIMEOUT_MS) : 20 * 60_000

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

function killTree(pid: number, signal: "SIGTERM" | "SIGKILL" = "SIGTERM") {
  if (process.platform === "win32") {
    Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" })
    return
  }
  for (const child of children(pid)) killTree(child, signal)
  try {
    process.kill(pid, signal)
  } catch {
    // The process may already be gone; killing the rest of the tree is still useful.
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

const runId = `jetbrains-hosted-env-ui-${Date.now()}`
const base = join(root, "build", "e2e", "hosted-environment-ui", runId)
const runDir = base
const artifactsDir = join(base, "artifacts")
const tmp = join(base, "tmp")
const home = join(tmp, "home")
const projectDir = join(tmp, "project")
const state = {
  data: join(tmp, "data"),
  config: join(tmp, "config"),
  state: join(tmp, "state"),
  cache: join(tmp, "cache"),
}
await Promise.all([artifactsDir, home, projectDir, ...Object.values(state)].map((dir) => mkdir(dir, { recursive: true })))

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
const cloudCalls: Array<{ method: string; procedure: string; org: string | null; header: string | null; scope: string; input: any }> = []
const userRequests: Array<{ method: string; path: string; status: number }> = []
let serial = 0
let origin = ""
let createFailure: string | null = null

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
  userRequests.push({ method: req.method, path: new URL(req.url).pathname, status })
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
    organizationId: null,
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

const server = Bun.serve({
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
          createCalls: cloudCalls.filter((call) => call.procedure === "createHostedWorkspace").length,
          environmentCalls: cloudCalls.filter((call) => call.procedure === "listHostedWorkspaceEnvironments").length,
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
    if (method === "GET" && path === "/api/users/notifications") return respond(req, 200, JSON.stringify({ notifications: [] }))
    if (method === "GET" && path === "/api/profile/balance") return respond(req, 200, JSON.stringify({ balance: 100, isDepleted: false }))
    if (method === "GET" && path === "/api/profile") {
      if (!claim || claim.scope !== PROFILE_SCOPE || claim.org !== undefined) return respond(req, 401, JSON.stringify({ error: "unauthorized" }))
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
      if (claim?.scope !== POLICY_SCOPE || claim.org !== policy) return respond(req, 403, JSON.stringify({ error: "forbidden" }))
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
          scope: PROFILE_SCOPE,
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
        [PROFILE_SCOPE, POLICY_SCOPE, READ_SCOPE, WRITE_SCOPE, GATEWAY_SCOPE].includes(scope)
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

    if (!path.startsWith("/trpc/")) return respond(req, 404, JSON.stringify({ error: "not_found" }))
    if (!claim) return respond(req, 401, JSON.stringify({ error: "unauthorized" }))
    const header = req.headers.get("x-kilocode-organizationid")
    if ((claim.org ?? null) !== header) {
      return respond(req, 403, JSON.stringify({ error: { message: "organization_mismatch", data: { code: "organization_mismatch" } } }))
    }
    if (method === "GET" && claim.scope !== READ_SCOPE) return respond(req, 403, JSON.stringify({ error: "forbidden" }))
    if (method === "POST" && claim.scope !== WRITE_SCOPE) return respond(req, 403, JSON.stringify({ error: "forbidden" }))

    const procedure = path.replace(/^\/trpc\//, "")
    const text = method === "GET" ? (url.searchParams.get("input") ?? "{}") : await req.text()
    const input = text.trim() ? JSON.parse(text) : {}
    cloudCalls.push({ method, procedure, org: claim.org ?? null, header, scope: claim.scope, input })
    console.log(`[hosted-env-ui] cloud ${method} ${procedure} org=${claim.org ?? "personal"}`)
    const result = (data: unknown, status = 200) => respond(req, status, JSON.stringify({ result: { data } }))

    switch (procedure) {
      case "listHostedWorkspaceProfiles":
        return result({
          personalProfiles: [
            { id: PROFILE_ID, name: "Personal profile", description: null, ownerType: "user", isPersonalDefault: true, isOrganizationDefault: false },
          ],
          organizationProfiles: [
            { id: PROFILE_ID, name: "Org profile", description: null, ownerType: "organization", isPersonalDefault: false, isOrganizationDefault: true },
          ],
          personalDefaultProfileId: PROFILE_ID,
          organizationDefaultProfileId: PROFILE_ID,
          effectiveDefaultProfileId: PROFILE_ID,
        })
      case "listHostedWorkspaceEnvironments":
        return result({ hostedEnvironmentsVersion: 1, environments: [ENVIRONMENT] })
      case "createHostedWorkspace": {
        if (createFailure) {
          return respond(req, 409, JSON.stringify({ error: { message: createFailure, data: { code: createFailure } } }))
        }
        return result({
          workspaceId: WORKSPACE_ID,
          cloudAgentSessionId: "cloud-e2e",
          kiloSessionId: SESSION_ID,
          messageId: input.message?.id,
          replayed: false,
        })
      }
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
  await writeFile(join(projectDir, "README.md"), "# hosted environment dialog e2e\n")
  git(["add", "README.md"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture"])
  git(["remote", "add", "origin", REMOTE])
  return git(["rev-parse", "HEAD"])
}

async function localIde() {
  if (process.platform !== "darwin") return undefined
  if (process.env.KILO_E2E_LOCAL_IDE_APP) return process.env.KILO_E2E_LOCAL_IDE_APP
  const source = join(root, ".intellijPlatform", "ides", "IU-2026.1")
  if (!existsSync(join(source, "Info.plist")) || !existsSync(join(source, "MacOS"))) return undefined
  const app = join(root, "build", "e2e", "local-ide", "Kilo IDEA.app")
  const contents = join(app, "Contents")
  if (!existsSync(join(contents, "Info.plist"))) {
    await mkdir(contents, { recursive: true })
    const copy = cmd(["cp", "-cR", `${source}/.`, `${contents}/`], worktree)
    if (copy.code !== 0) {
      const fallback = cmd(["cp", "-R", `${source}/.`, `${contents}/`], worktree)
      if (fallback.code !== 0) throw new Error(`could not clone local IDE: ${fallback.err || fallback.out}`)
    }
    if (!existsSync(join(contents, "Info.plist"))) throw new Error(`local IDE bundle is missing Contents/Info.plist: ${contents}`)
  }
  return app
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
  const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  if (code !== 0) throw new Error(`account seed failed (${code}): ${err || out}`)
}

function buildEnv(extra: Record<string, string>) {
  const descriptor = {
    origins: { web: origin, cloudAgent: origin, sessionIngest: origin, events: origin, gateway: origin },
    credentials: { apiKey: API_KEY, orgId: undefined },
    state,
    runId,
  } as any
  return driverEnv(descriptor, {
    HOME: home,
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_ISSUER: origin,
    KILO_CLI_UTS_DEV_PROFILE: `${origin}/api/profile`,
    KILO_CLI_UTS_DEV_GATEWAY: `${origin}/api/v1`,
    KILO_MODELS_URL: origin,
    KILO_ACCOUNT_BACKEND: "file",
    KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace",
    KILO_DISABLE_DEFAULT_PLUGINS: "true",
    KILO_TELEMETRY_LEVEL: "off",
    ...extra,
  })
}

async function runGradle(label: string, args: string[], env: Record<string, string>, timeoutMs: number) {
  console.log(`[hosted-env-ui] ${label}: ./gradlew ${args.join(" ")}`)
  const child = Bun.spawn(["./gradlew", ...args], { cwd: root, env, stdout: "inherit", stderr: "inherit" })
  let finished = false
  let timedOut = false
  let force: ReturnType<typeof setTimeout> | undefined
  const timer = setTimeout(() => {
    if (finished) return
    timedOut = true
    console.error(`[hosted-env-ui] ${label} exceeded ${timeoutMs}ms; terminating Gradle/IDE process tree`)
    killTree(child.pid)
    force = setTimeout(() => killTree(child.pid, "SIGKILL"), TERM_GRACE)
  }, timeoutMs)
  const onSignal = (signal: "SIGINT" | "SIGTERM") => {
    killTree(child.pid, signal === "SIGINT" ? "SIGKILL" : "SIGTERM")
    process.exit(1)
  }
  process.on("SIGINT", onSignal)
  process.on("SIGTERM", onSignal)
  try {
    const code = await child.exited
    finished = true
    if (timedOut) return 124
    return code
  } finally {
    clearTimeout(timer)
    if (force) clearTimeout(force)
    process.off("SIGINT", onSignal)
    process.off("SIGTERM", onSignal)
  }
}

let exitCode = 1
try {
  const commit = await prepareProject()
  await seedAccount(buildEnv({}))

  const pluginBuild = await runGradle(
    "build plugin",
    ["buildPlugin", "-Pkilo.cli.pinned=false", "--console=plain"],
    { ...process.env } as Record<string, string>,
    BUILD_TIMEOUT_MS,
  )
  if (pluginBuild !== 0) throw new Error(`buildPlugin failed with exit ${pluginBuild}`)
  const localApp = await localIde()
  console.log(`[hosted-env-ui] run=${runId} origin=${origin} project=${commit} localIde=${localApp ?? "download"}`)

  const descriptor = {
    schemaVersion: 1,
    runId,
    lane: "local",
    fakeLlmScope: "",
    origins: { web: origin, cloudAgent: origin, sessionIngest: origin, events: origin, gateway: origin },
    credentials: { apiKey: API_KEY, orgId: null },
    project: { fixture: "local-hosted-environment", gitUrl: REMOTE, branch: "main", model: "kilo/kilo-auto/free", seed: "kilo-e2e" },
    resources: {},
    cleanup: { token: "cleanup-token", ids: [] },
    state,
  }
  const descriptorPath = join(runDir, "descriptor.json")
  const requestPath = join(runDir, "request.json")
  const resultPath = join(runDir, "result.json")
  await writeFile(descriptorPath, JSON.stringify(descriptor, null, 2))
  const expected = [
    "hosted.dialog.open",
    "hosted.dialog.visible",
    "hosted.environment.loaded",
    "hosted.environment.selected",
    "hosted.screenshot.hosted-environment-dialog",
    "hosted.dialog.submitted",
    "hosted.create.request",
    "hosted.create.completed",
  ]
  const request = {
    schemaVersion: 1,
    runId,
    runDir,
    descriptorPath,
    artifactsDir,
    scenario: {
      schemaVersion: 1,
      id: "hosted.environment",
      lane: "local",
      prompt: { directive: "open", token: "hosted-environment-ui" },
      expected: { ui: expected, model: [], terminalTranscriptToken: "" },
      requires: [],
      timeoutMs: 20 * 60_000,
    },
    project: { path: projectDir, branch: "main", commit },
  }
  await writeFile(requestPath, JSON.stringify(request, null, 2))

  const extra: Record<string, string> = {
    ...(localApp ? { KILO_E2E_LOCAL_IDE_APP: localApp } : {}),
  }
  const env = buildEnv(extra)
  const code = await runGradle(
    "hosted environment dialog UI",
    [
      "uiTest",
      "--no-daemon",
      "--no-configuration-cache",
      "-Pkilo.e2e=true",
      "-Pkilo.cli.pinned=false",
      `-Pkilo.e2e.request=${requestPath}`,
      `-Pkilo.e2e.result=${resultPath}`,
      "--console=plain",
    ],
    env,
    UI_TIMEOUT_MS,
  )

  const result = existsSync(resultPath) ? JSON.parse(await Bun.file(resultPath).text()) : null
  const createCalls = cloudCalls.filter((call) => call.procedure === "createHostedWorkspace")
  const environmentCalls = cloudCalls.filter((call) => call.procedure === "listHostedWorkspaceEnvironments")
  const profileCalls = cloudCalls.filter((call) => call.procedure === "listHostedWorkspaceProfiles")
  const create = createCalls.at(-1)
  const screenshot = join(artifactsDir, "screenshots", "hosted-environment-dialog.png")

  const checks = {
    gradleExitZero: code === 0,
    resultPassed: result?.outcome === "passed",
    dashboardAssertions: expected.every((name) => result?.assertions?.some((item: any) => item.name === name && item.status === "passed")) ?? false,
    profileCatalogLoaded: profileCalls.length > 0,
    environmentCatalogLoaded: environmentCalls.some((call) => call.input?.repository?.repo === PRIMARY),
    environmentCreateExact:
      create?.input?.environment?.id === ENVIRONMENT_ID &&
      create?.input?.environment?.configurationRevision === 4 &&
      create?.input?.repository?.repo === PRIMARY &&
      create?.input?.profile?.id === PROFILE_ID &&
      !("additionalRepositoryIds" in (create?.input ?? {})),
    editorOpened: result?.lastState?.["hosted.create.editorVisible"] === "true",
    noScopeLeak: cloudCalls.every((call) => call.org === null),
    screenshotCaptured: existsSync(screenshot),
  }
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name)
  const report = {
    schemaVersion: 1,
    runId,
    scenario: "hosted.environment",
    platform: `${process.platform}-${process.arch}`,
    revision: cmd(["git", "rev-parse", "HEAD"], worktree).out.trim(),
    origin,
    gradleExitCode: code,
    resultOutcome: result?.outcome ?? null,
    ide: result?.ide ?? null,
    provenance: result?.provenance ?? null,
    assertions: result?.assertions ?? [],
    artifacts: result?.artifacts ?? null,
    cloudCalls: cloudCalls.map((call) => ({ method: call.method, procedure: call.procedure, org: call.org, scope: call.scope })),
    checks,
    passed: failed.length === 0,
    failed,
  }
  await writeFile(join(runDir, "e2e-report.json"), JSON.stringify(report, null, 2))
  console.log(`[hosted-env-ui] checks ${JSON.stringify(checks)}`)
  console.log(`[hosted-env-ui] report=${join(runDir, "e2e-report.json")}`)
  if (existsSync(screenshot)) console.log(`[hosted-env-ui] screenshot=${screenshot}`)
  if (!report.passed) {
    console.error(`[hosted-env-ui] failed checks: ${failed.join(", ")}`)
    if (result) console.error(`[hosted-env-ui] assertions: ${JSON.stringify(result.assertions?.filter((a: any) => a.status !== "passed"))}`)
    exitCode = 1
  } else exitCode = 0
} catch (error) {
  console.error(`[hosted-env-ui] ERROR: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  server.stop(true)
}
process.exit(exitCode)
