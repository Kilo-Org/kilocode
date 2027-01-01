#!/usr/bin/env bun

/**
 * In-container half of the Agent Manager MCP UI E2E. Runs inside the
 * kilo-policy-lab Docker image, starts the loopback UTS/Cloud stand-in, seeds a
 * file-backed managed account, launches headful IntelliJ with the installed plugin
 * and lab plugin, enables the Agent Manager MCP setting through the Advanced
 * settings UI, calls the loopback MCP server, and captures full-display screenshots
 * with scrot. No production endpoints or credentials.
 */

import { existsSync } from "node:fs"
import { chmod, cp, mkdir, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { propagateConsent } from "./managed-policy/docker/consent.ts"

const root = resolve(import.meta.dir, "..")
const worktree = "/work"

const ORG_A = "11111111-1111-4111-8111-111111111111"
const ORG_B = "22222222-2222-4222-8222-222222222222"
const PROFILE_ID = "33333333-3333-4333-8333-333333333333"
const OPERATION = "44444444-4444-4444-8444-444444444444"
const ENVIRONMENT_ID = "77777777-7777-4777-8777-777777777777"
const PREVIEW_ENVIRONMENT_ID = "99999999-9999-4999-8999-999999999991"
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
const REPOSITORY_SCOPE = "kilo-api:cloud-agent.repositories.read"
const ORGANIZATION_SESSIONS_SCOPE = "kilo-api:cloud-agent.sessions.read"
const INTEGRATION_ID = "88888888-8888-4888-8888-888888888888"
const EXTRA_REPOSITORY_ID = 42
let originBaseCommit = ""
let releaseCommit = ""

function refreshToken() {
  const id = Buffer.from(SID.replaceAll("-", ""), "hex")
  const secret = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1))
  return `kilo_rt_${id.toString("base64url")}${secret.toString("base64url")}`
}

const REFRESH = refreshToken()
const b64 = (value: string) => Buffer.from(value).toString("base64url")
const TERM_GRACE = 10_000
const BUILD_TIMEOUT_MS =
  Number(process.env.KILO_E2E_BUILD_TIMEOUT_MS) > 0 ? Number(process.env.KILO_E2E_BUILD_TIMEOUT_MS) : 10 * 60_000
const UI_TIMEOUT_MS =
  Number(process.env.KILO_E2E_UI_TIMEOUT_MS) > 0 ? Number(process.env.KILO_E2E_UI_TIMEOUT_MS) : 20 * 60_000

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
        console.warn(`[agent-manager-mcp-child] could not signal ${target} with ${signal}: ${err}`)
      }
    }
  }
  return tree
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
const runId = `jetbrains-agent-manager-mcp-ui-${process.pid}-${Date.now()}`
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
const ghBin = join(tmp, "bin")
const state = {
  data: join(tmp, "data"),
  config: join(tmp, "config"),
  state: join(tmp, "state"),
  cache: join(tmp, "cache"),
}
await Promise.all(
  [artifactsDir, screenshotsDir, home, projectDir, runDir, ideDir, ghBin, ...Object.values(state)].map((dir) =>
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
const userRequests: Array<{ method: string; path: string; status: number }> = []
const chatRequests: Array<{ messages: number; model: string }> = []
let serial = 0
let origin = ""
let createFailure: string | null = null
let createdBranch: string | null = null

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
const PREVIEW_ENVIRONMENT = {
  id: PREVIEW_ENVIRONMENT_ID,
  name: "Preview environment",
  description: null,
  configurationRevision: 7,
  repositories: [{ platform: "github", repoFullName: PRIMARY }],
}

function workspaceSummary(workspaceId: string = WORKSPACE_ID) {
  return {
    workspaceId,
    userId: SUBJECT,
    organizationId: ORG_A,
    name: "Hosted environment workspace",
    repositoryProvider: "github",
    gitUrl: REMOTE,
    gitBranch: createdBranch ?? "main",
    profileId: PROFILE_ID,
    deletionState: "active",
    created: 1,
    updated: 1,
    lastActivity: 1,
    sessions: [],
    nextSessionCursor: null,
  }
}

function sse(lines: unknown[]) {
  return lines.map((line) => `data: ${line === "[DONE]" ? line : JSON.stringify(line)}\n\n`).join("")
}

function chunk(delta: object, finishReason?: string) {
  return {
    id: "chatcmpl-agent-manager-mcp-e2e",
    object: "chat.completion.chunk",
    choices: [{ delta, ...(finishReason ? { finish_reason: finishReason } : {}) }],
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
          chatRequests: chatRequests.length,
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
    if (method === "POST" && path === "/api/v1/chat/completions") {
      if (!claim || claim.scope !== GATEWAY_SCOPE) return respond(req, 401, JSON.stringify({ error: "unauthorized" }))
      const body = (await req.json().catch(() => undefined)) as { model?: string; messages?: unknown[] } | undefined
      chatRequests.push({
        messages: Array.isArray(body?.messages) ? body.messages.length : 0,
        model: body?.model ?? "",
      })
      const stream = sse([
        chunk({ role: "assistant" }),
        chunk({ content: "MCP prompt handled." }),
        chunk({}, "stop"),
        "[DONE]",
      ])
      userRequests.push({ method, path, status: 200 })
      return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } })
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
          scope: [
            PROFILE_SCOPE,
            READ_SCOPE,
            WRITE_SCOPE,
            GATEWAY_SCOPE,
            REPOSITORY_SCOPE,
            ORGANIZATION_SESSIONS_SCOPE,
          ].join(" "),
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
    console.log(`[agent-manager-mcp-child] cloud ${method} ${procedure} org=${claim.org ?? "personal"}`)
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
        return result({ hostedEnvironmentsVersion: 1, environments: [ENVIRONMENT, PREVIEW_ENVIRONMENT] })
      case "createHostedWorkspace": {
        createdBranch = input.repository?.branch ?? null
        if (createFailure) {
          call.status = 409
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
  await writeFile(join(projectDir, "README.md"), "# agent manager MCP e2e\n")
  await mkdir(join(projectDir, ".kilo", "command"), { recursive: true })
  await writeFile(
    join(projectDir, ".kilo", "command", "pr-address-reviews.md"),
    "---\ndescription: Address review comments\n---\n\nAddress review comments for $ARGUMENTS.\n",
  )
  git(["add", "README.md", ".kilo/command/pr-address-reviews.md"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture"])
  const main = git(["rev-parse", "HEAD"])
  git(["remote", "add", "origin", REMOTE])
  git(["checkout", "-q", "-b", "origin-prep"])
  await writeFile(join(projectDir, "origin-base.txt"), "origin base\n")
  git(["add", "origin-base.txt"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "origin base branch"])
  originBaseCommit = git(["rev-parse", "HEAD"])
  git(["checkout", "-q", "main"])
  git(["branch", "-D", "origin-prep"])
  git(["update-ref", "refs/remotes/origin/mcp-origin-base", originBaseCommit])
  git(["update-ref", "refs/remotes/origin/mcp-origin-existing", originBaseCommit])
  git(["checkout", "-q", "-b", "release/next", main])
  await writeFile(join(projectDir, "release.txt"), "release next\n")
  git(["add", "release.txt"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "release next branch"])
  releaseCommit = git(["rev-parse", "HEAD"])
  git(["checkout", "-q", "main"])
  await prepareGh()
  return main
}

async function prepareGh() {
  const script = `#!/bin/sh
if [ "$1" = "auth" ] || [ "$1" = "--version" ]; then
  echo "gh stub ok"
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  selector="$3"
  if [ "$selector" = "--json" ]; then
    selector="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  fi
  if [ "$selector" = "mcp-worktree" ]; then
    cat <<'JSON'
{"id":"PR_kwDOE2ETest","number":42,"state":"OPEN","isDraft":false,"url":"https://github.com/Kilo-Org/kilocode/pull/42","title":"MCP worktree PR","headRefOid":"HEAD","createdAt":null,"closedAt":null,"mergedAt":null,"reviewDecision":"CHANGES_REQUESTED","statusCheckRollup":[{"conclusion":"SUCCESS"},{"conclusion":"FAILURE"},{"status":"IN_PROGRESS"}],"mergeable":"CONFLICTING"}
JSON
    exit 0
  fi
  echo "no pull requests found for branch \"$selector\"" >&2
  exit 1
fi
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then
  echo "[]"
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then
  echo '{"data":{"node":{"reviewThreads":{"totalCount":4,"nodes":[{"isResolved":false},{"isResolved":false},{"isResolved":true},{"isResolved":true}]}}}}'
  exit 0
fi
echo "unsupported gh stub: $*" >&2
exit 1
`
  await writeFile(join(ghBin, "gh"), script)
  await chmod(join(ghBin, "gh"), 0o755)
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

function fixtureEnv(): Record<string, string> {
  return {
    PATH: `${ghBin}:${process.env.PATH ?? ""}`,
    HOME: home,
    USER: "ideuser",
    LOGNAME: "ideuser",
    XDG_DATA_HOME: state.data,
    XDG_CONFIG_HOME: state.config,
    XDG_CACHE_HOME: state.cache,
    XDG_STATE_HOME: state.state,
    USERPROFILE: home,
    KILO_ACCOUNT_BACKEND: "file",
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_ISSUER: origin,
    KILO_CLI_UTS_DEV_PROFILE: `${origin}/api/profile`,
    KILO_CLI_UTS_DEV_GATEWAY: `${origin}/api/v1`,
    KILO_API_URL: origin,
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
const displayEnv = () => ({ ...process.env, ...fixtureEnv(), DISPLAY: display })

async function startDesktop() {
  const bus = `unix:path=${join(runDir, "bus")}`
  const env = {
    ...process.env,
    ...fixtureEnv(),
    DISPLAY: display,
    XDG_RUNTIME_DIR: runDir,
    DBUS_SESSION_BUS_ADDRESS: bus,
  }
  Bun.spawn(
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
      "Kilo Hosted E2E",
    ],
    { env, stdout: "ignore", stderr: "ignore" },
  )
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (run(["xdpyinfo", "-display", display], { env, timeout: 5000 }).code === 0) break
    await Bun.sleep(100)
  }
  if (Date.now() >= deadline) throw new Error("Virtual display did not start")
  Bun.spawn(["dbus-daemon", "--session", "--nofork", "--nopidfile", `--address=${bus}`], {
    env,
    stdout: "ignore",
    stderr: "ignore",
  })
  Bun.spawn(["openbox", "--sm-disable"], { env, stdout: "ignore", stderr: "ignore" })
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

function waitCloud(predicate: () => boolean, timeoutMs: number, what: string) {
  return waitLab(async () => predicate(), timeoutMs, what)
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
  console.log(`[agent-manager-mcp-child] origin=${origin} project=${commit} output=${outputDir}`)

  const desktopEnv = await startDesktop()
  const evidence = JSON.parse(await Bun.file("/state/evidence.json").text())
  const platform = `linux-${process.arch === "arm64" ? "arm64" : "x64"}`
  const binary = join(ideSystem, "kilo/cli", evidence.cliVersion, platform, "bin/kilo")
  if (!existsSync(binary)) throw new Error(`Missing cached Core binary: ${binary}`)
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
  console.log(`[agent-manager-mcp-child] ready version=${ready.version} org=${ready.org}`)
  await fullscreen(projectDir)

  await lab("worktreeOpen")
  let status: Record<string, string> = {}
  await waitLab(
    async () => {
      status = await lab("worktreeStatus")
      return (
        (status.visible ?? "").includes(projectDir) ||
        (status.visible ?? "").split("\n").some((line) => line.includes("/project"))
      )
    },
    30_000,
    "main worktree row in the Agent Manager tree",
  )
  const section = await lab("worktreeSection", "MCP Section")
  const sectionKey = section.key ?? ""
  if (!sectionKey) throw new Error("Agent Manager section key is missing")
  await sleep(300)

  let mcp: Record<string, string> = {}
  await waitLab(
    async () => {
      mcp = await lab("mcpStatus")
      return (
        mcp.enabled === "true" &&
        mcp.running === "true" &&
        (mcp.url ?? "").startsWith("http://127.0.0.1:") &&
        (mcp.token ?? "").length > 0 &&
        (mcp.registered ?? "").split("\n").includes(projectDir)
      )
    },
    90_000,
    "Agent Manager MCP enabled, running, and registered with Kilo core by default",
  )
  const defaultMcp = { ...mcp }
  let coreMcp: Record<string, string> = {}
  await waitLab(
    async () => {
      coreMcp = await lab("coreMcpStatus", projectDir)
      return (coreMcp.servers ?? "").includes("kilo-jetbrains-agent-manager|connected")
    },
    30_000,
    "Kilo core runtime reports the Agent Manager MCP server by default",
  )
  console.log(
    `[agent-manager-mcp-child] default mcp=${JSON.stringify({ enabled: mcp.enabled, running: mcp.running, registered: mcp.registered })} core=${JSON.stringify(coreMcp)}`,
  )

  await lab("settings", "integrations")
  let integration: Record<string, string> = {}
  await waitLab(
    async () => {
      integration = await lab("mcpSettingStatus")
      return (
        integration.visible === "true" &&
        integration.hasSection === "true" &&
        integration.selected === "true" &&
        integration.copyEnabled === "true"
      )
    },
    30_000,
    "Integrations page shows Agent Manager MCP on by default",
  )
  const integrationDefault = { ...integration }
  await sleep(400)
  const integrationOnShot = join(screenshotsDir, "agent-manager-mcp-integrations-on.png")
  await capture(integrationOnShot)

  await lab("mcpCopy")
  const copied = (await lab("clipboard")).text ?? ""
  await lab("mcpToggle")
  let integrationOff: Record<string, string> = {}
  let offMcp: Record<string, string> = {}
  await waitLab(
    async () => {
      integrationOff = await lab("mcpSettingStatus")
      offMcp = await lab("mcpStatus")
      return (
        integrationOff.selected === "false" &&
        integrationOff.enabled === "true" &&
        integrationOff.copyEnabled === "false" &&
        offMcp.enabled === "false" &&
        offMcp.running === "false"
      )
    },
    30_000,
    "Agent Manager MCP toggled off from Integrations and server stopped",
  )
  let coreOff: Record<string, string> = {}
  await waitLab(
    async () => {
      coreOff = await lab("coreMcpStatus", projectDir)
      return !(coreOff.servers ?? "").includes("kilo-jetbrains-agent-manager|connected")
    },
    30_000,
    "Kilo core drops the Agent Manager MCP server after toggle off",
  )
  await sleep(400)
  const integrationOffShot = join(screenshotsDir, "agent-manager-mcp-integrations-off.png")
  await capture(integrationOffShot)

  await lab("mcpToggle")
  await waitLab(
    async () => {
      integration = await lab("mcpSettingStatus")
      mcp = await lab("mcpStatus")
      return (
        integration.selected === "true" &&
        integration.enabled === "true" &&
        integration.copyEnabled === "true" &&
        mcp.enabled === "true" &&
        mcp.running === "true" &&
        (mcp.registered ?? "").split("\n").includes(projectDir)
      )
    },
    90_000,
    "Agent Manager MCP re-enabled from Integrations and registered with core",
  )
  let coreOn: Record<string, string> = {}
  await waitLab(
    async () => {
      coreOn = await lab("coreMcpStatus", projectDir)
      return (coreOn.servers ?? "").includes("kilo-jetbrains-agent-manager|connected")
    },
    30_000,
    "Kilo core reconnects the Agent Manager MCP server after toggle on",
  )
  await lab("settingsOk")
  console.log(
    `[agent-manager-mcp-child] re-enabled mcp=${JSON.stringify({ enabled: mcp.enabled, running: mcp.running, registered: mcp.registered })}`,
  )

  let mcpId = 0
  async function mcpPost(payload: unknown) {
    const response = await fetch(mcp.url!, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mcp.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(180_000),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`MCP HTTP ${response.status}: ${text.slice(0, 500)}`)
    if (response.status === 202) return undefined
    return JSON.parse(text)
  }
  async function mcpRequest(method: string, params?: unknown) {
    const body = (await mcpPost({ jsonrpc: "2.0", id: ++mcpId, method, ...(params ? { params } : {}) })) as {
      result?: any
      error?: { code: number; message: string }
    }
    if (body?.error) throw new Error(`MCP ${method} error: ${JSON.stringify(body.error)}`)
    return body?.result
  }
  async function tool(name: string, args: Record<string, unknown>): Promise<any> {
    const result = await mcpRequest("tools/call", { name, arguments: args })
    const text = result?.content?.[0]?.text ?? ""
    if (result?.isError) throw new Error(`MCP tool ${name} failed: ${text}`)
    return JSON.parse(text)
  }

  const initialized = await mcpRequest("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "kilo-agent-manager-mcp-e2e", version: "1.0" },
  })
  await mcpPost({ jsonrpc: "2.0", method: "notifications/initialized" })
  const listed = await mcpRequest("tools/list")

  const cloudOpts = await tool("agent_manager_cloud_options", { directory: projectDir })
  const workflowList = await tool("agent_manager_workflow_list", { directory: projectDir })

  const worktreeResult = await tool("agent_manager_worktree_create", {
    directory: projectDir,
    mode: "new",
    branch: "mcp-worktree",
    baseBranch: "main",
    fetchBase: false,
    section: "MCP Section",
    prompt: "Handle the MCP worktree prompt",
    model: "kilo/kilo-auto/free",
  })
  const wtPath = String(worktreeResult.worktree?.path ?? "")
  const sessionId = String(worktreeResult.session?.id ?? "")
  if (!wtPath || !sessionId) throw new Error(`Unexpected worktree result: ${JSON.stringify(worktreeResult)}`)

  let worktreeMessages = ""
  await waitLab(
    async () => {
      const result = await lab("worktreeSessions", wtPath)
      worktreeMessages = result.messages ?? ""
      return (
        worktreeMessages.includes("user|Handle the MCP worktree prompt") &&
        worktreeMessages.includes("assistant|MCP prompt handled.")
      )
    },
    90_000,
    "MCP worktree starting prompt transcript",
  )

  let worktreeCoreMcp: Record<string, string> = {}
  await waitLab(
    async () => {
      worktreeCoreMcp = await lab("coreMcpStatus", wtPath)
      return (worktreeCoreMcp.servers ?? "").includes("kilo-jetbrains-agent-manager|connected")
    },
    30_000,
    "Kilo core runtime knows the Agent Manager MCP server in the new worktree",
  )

  const workflowRun = await tool("agent_manager_workflow_run", {
    directory: projectDir,
    session_id: sessionId,
    workflow: "pr-address-reviews",
    arguments: "42",
  })
  await waitLab(
    async () => {
      const result = await lab("worktreeSessions", wtPath)
      worktreeMessages = result.messages ?? ""
      return (
        worktreeMessages.includes("Address review comments for 42.") &&
        worktreeMessages.includes("assistant|MCP prompt handled.")
      )
    },
    90_000,
    "MCP workflow transcript in worktree session",
  )

  const prStatus = await tool("agent_manager_pr_status", {
    directory: projectDir,
    target: "mcp-worktree",
    refresh: true,
    includeCloud: false,
  })

  const originBaseResult = await tool("agent_manager_worktree_create", {
    directory: projectDir,
    mode: "new",
    branch: "mcp-from-origin",
    baseBranch: "mcp-origin-base",
    fetchBase: false,
  })
  const originBasePath = String(originBaseResult.worktree?.path ?? "")
  const originExistingResult = await tool("agent_manager_worktree_create", {
    directory: projectDir,
    mode: "branch",
    branch: "mcp-origin-existing",
  })
  const originExistingPath = String(originExistingResult.worktree?.path ?? "")
  const localBaseResult = await tool("agent_manager_worktree_create", {
    directory: projectDir,
    mode: "new",
    branch: "mcp-from-release",
    baseBranch: "release/next",
    fetchBase: false,
  })
  const localBasePath = String(localBaseResult.worktree?.path ?? "")
  if (!originBasePath || !originExistingPath || !localBasePath) {
    throw new Error(
      `Unexpected branch worktree results: ${JSON.stringify({ originBaseResult, originExistingResult, localBaseResult })}`,
    )
  }
  await waitLab(
    async () => {
      const rows = (await lab("worktreeStatus")).rows ?? ""
      return [originBasePath, originExistingPath, localBasePath].every((path) => rows.includes(path))
    },
    30_000,
    "MCP worktree rows created from origin-only and non-main branches",
  )

  const cloudResult = await tool("agent_manager_cloud_workspace_create", {
    directory: projectDir,
    branch: "mcp-cloud",
    environment: "Build environment",
    section: "MCP Section",
    prompt: "Start the MCP cloud task",
    model: "kilo/kilo-auto/free",
  })
  await waitLab(
    async () => {
      const hosted = await lab("hostedWorkspaces").catch(() => ({}))
      return (hosted.items ?? "").includes(WORKSPACE_ID)
    },
    60_000,
    "MCP cloud workspace in hosted state",
  )
  await waitCloud(
    () => cloudCalls.filter((call) => call.procedure === "createHostedWorkspace").length > 0,
    30_000,
    "Cloud createHostedWorkspace request",
  )

  let rowsAfter: Record<string, string> = {}
  await waitLab(
    async () => {
      rowsAfter = await lab("worktreeStatus")
      const visible = rowsAfter.visible ?? ""
      return (
        visible.includes(wtPath) && (visible.includes("Hosted environment workspace") || visible.includes(WORKSPACE_ID))
      )
    },
    60_000,
    "MCP-created worktree and cloud rows in Agent Manager",
  )
  await sleep(800)
  rowsAfter = await lab("worktreeStatus")
  const rowsShot = join(screenshotsDir, "agent-manager-mcp-rows.png")
  await capture(rowsShot)

  const wtId = String(worktreeResult.worktree?.id ?? wtPath)
  await lab("worktreeSelect", wtId).catch(() => {})
  await lab("worktreeOpenEditor", wtId).catch(() => {})
  await waitLab(
    async () => {
      const tree = await lab("worktreeStatus")
      return (tree.openFiles ?? "").includes(wtPath)
    },
    20_000,
    "MCP worktree editor opened from the Agent Manager row",
  ).catch(() => {})
  await lab("focusWorktree", wtPath).catch(() => {})
  await sleep(1500)
  const transcriptShot = join(screenshotsDir, "agent-manager-mcp-worktree-transcript.png")
  await capture(transcriptShot)

  const hostedState = await lab("hostedWorkspaces").catch(() => ({}))
  const creates = cloudCalls.filter((call) => call.procedure === "createHostedWorkspace")
  const create = creates.at(-1)
  const item = (prStatus.worktrees?.items ?? []).find((row: any) => String(row?.worktree?.path ?? "") === wtPath)
  const pr = item?.pr
  const toolNames: string[] = (listed?.tools ?? []).map((entry: any) => String(entry?.name ?? ""))
  const workflows: string[] = (workflowList?.workflows ?? []).map((entry: any) => String(entry?.name ?? ""))
  const summary = await fetch(`${origin}/__e2e/summary`).then((res) => res.json() as Promise<Record<string, unknown>>)
  const checks = {
    serverOnByDefaultAndRegistered:
      defaultMcp.enabled === "true" &&
      defaultMcp.running === "true" &&
      (defaultMcp.registered ?? "").split("\n").includes(projectDir),
    coreKnowsMcpByDefault: (coreMcp.servers ?? "").includes("kilo-jetbrains-agent-manager|connected"),
    coreKnowsWorktreeMcpByDefault: (worktreeCoreMcp.servers ?? "").includes("kilo-jetbrains-agent-manager|connected"),
    integrationShowsDefaultOn:
      integrationDefault.visible === "true" &&
      integrationDefault.hasSection === "true" &&
      integrationDefault.hasDescription === "true" &&
      integrationDefault.selected === "true" &&
      integrationDefault.copyEnabled === "true",
    toggleWorksInIntegrations:
      integrationOff.selected === "false" &&
      integrationOff.enabled === "true" &&
      integrationOff.copyEnabled === "false" &&
      offMcp.enabled === "false" &&
      offMcp.running === "false" &&
      integration.selected === "true" &&
      mcp.enabled === "true" &&
      mcp.running === "true",
    coreUnregistersOnOff: !(coreOff.servers ?? "").includes("kilo-jetbrains-agent-manager|connected"),
    coreReconnectsOnToggleOn: (coreOn.servers ?? "").includes("kilo-jetbrains-agent-manager|connected"),
    registeredWithCli: (mcp.registered ?? "").split("\n").includes(projectDir),
    mcpConfigSnippetAvailable: (defaultMcp.config ?? "").includes("Bearer "),
    mcpConfigCopied:
      copied.includes(defaultMcp.url ?? "") &&
      copied.includes("Authorization") &&
      copied.includes(defaultMcp.token ?? "") &&
      copied === defaultMcp.config,
    initializeProtocol: initialized?.protocolVersion === "2025-06-18",
    toolsListed: [
      "agent_manager_worktree_create",
      "agent_manager_cloud_workspace_create",
      "agent_manager_cloud_options",
      "agent_manager_pr_status",
      "agent_manager_workflow_list",
      "agent_manager_workflow_run",
    ].every((name) => toolNames.includes(name)),
    workflowListed: workflows.includes("pr-address-reviews"),
    cloudOptionsLoaded:
      (cloudOpts.profiles ?? []).some((entry: any) => entry?.name === "Org profile") &&
      (cloudOpts.environments ?? []).some((entry: any) => entry?.name === "Build environment") &&
      (cloudOpts.additionalRepositories ?? []).some((entry: any) => entry?.fullName === "Kilo-Org/extra"),
    worktreeCreated:
      worktreeResult.worktree?.branch === "mcp-worktree" &&
      worktreeResult.section === sectionKey &&
      worktreeResult.starting?.kind === "prompt",
    worktreePromptStarted:
      worktreeMessages.includes("user|Handle the MCP worktree prompt") &&
      worktreeMessages.includes("assistant|MCP prompt handled."),
    worktreeFromOriginBase:
      originBaseResult.worktree?.branch === "mcp-from-origin" &&
      originBaseResult.worktree?.parentBranch === "mcp-origin-base" &&
      originBaseResult.worktree?.remote === "origin" &&
      existsSync(join(originBasePath, "origin-base.txt")) &&
      cmd(["git", "-C", originBasePath, "rev-parse", "HEAD"], projectDir).out.trim() === originBaseCommit,
    worktreeFromOriginExistingBranch:
      originExistingResult.worktree?.branch === "mcp-origin-existing" &&
      existsSync(join(originExistingPath, "origin-base.txt")) &&
      cmd(["git", "-C", originExistingPath, "config", "--get", "branch.mcp-origin-existing.remote"], projectDir).out.trim() ===
        "origin" &&
      cmd(["git", "-C", originExistingPath, "config", "--get", "branch.mcp-origin-existing.merge"], projectDir).out.trim() ===
        "refs/heads/mcp-origin-existing",
    worktreeFromNonMainLocalBase:
      localBaseResult.worktree?.branch === "mcp-from-release" &&
      localBaseResult.worktree?.parentBranch === "release/next" &&
      existsSync(join(localBasePath, "release.txt")) &&
      cmd(["git", "-C", localBasePath, "rev-parse", "HEAD"], projectDir).out.trim() === releaseCommit,
    workflowRunStarted:
      workflowRun.workflow === "pr-address-reviews" &&
      workflowRun.session?.id === sessionId &&
      worktreeMessages.includes("Address review comments for 42.") &&
      worktreeMessages.includes("assistant|MCP prompt handled."),
    prStatusMatchesUi:
      prStatus.worktrees?.availability === "OK" &&
      pr?.number === 42 &&
      pr?.state === "OPEN" &&
      pr?.review === "CHANGES_REQUESTED" &&
      pr?.checks?.state === "FAILED" &&
      pr?.checks?.passed === 1 &&
      pr?.checks?.failed === 1 &&
      pr?.checks?.pending === 1 &&
      pr?.comments?.unresolved === 2 &&
      pr?.comments?.total === 4 &&
      pr?.merge === "CONFLICTING" &&
      prStatus.target?.branchStatus?.branch === "mcp-worktree" &&
      typeof item?.stats?.additions === "number" &&
      typeof item?.dirty?.files === "number",
    cloudCreated:
      cloudResult.workspace?.workspaceID === WORKSPACE_ID &&
      cloudResult.section === sectionKey &&
      cloudResult.workspace?.branch === "mcp-cloud" &&
      typeof cloudResult.session?.id === "string",
    cloudRequestExact:
      create?.input?.message?.prompt === "Start the MCP cloud task" &&
      typeof create?.input?.message?.id === "string" &&
      String(create?.input?.message?.id ?? "").startsWith("msg_") &&
      create?.input?.agent?.model === "kilo/kilo-auto/free" &&
      create?.input?.repository?.branch === "mcp-cloud" &&
      create?.input?.profile?.id === PROFILE_ID &&
      creates?.every(
        (entry) =>
          entry?.input?.environment?.id === ENVIRONMENT_ID && entry?.input?.environment?.configurationRevision === 4,
      ) &&
      create?.input?.options?.kilocodeOrganizationId === ORG_A,
    cloudRowVisible: (hostedState.items ?? "").includes(WORKSPACE_ID),
    agentManagerRowsShown:
      (rowsAfter.visible ?? "").includes(wtPath) && (rowsAfter.visible ?? "").includes("Hosted environment workspace"),
    modelGatewayUsed: Number(summary.chatRequests ?? 0) >= 2,
    integrationOnScreenshot: existsSync(integrationOnShot),
    integrationOffScreenshot: existsSync(integrationOffShot),
    rowsScreenshot: existsSync(rowsShot),
    transcriptScreenshot: existsSync(transcriptShot),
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
    mcp: {
      enabled: mcp.enabled,
      running: mcp.running,
      url: mcp.url,
      registered: mcp.registered,
      tokenPresent: (mcp.token ?? "").length > 0,
    },
    section: sectionKey,
    copiedConfig: copied,
    worktree: worktreeResult,
    originBaseResult,
    originExistingResult,
    localBaseResult,
    workflowRun,
    prStatus,
    cloudResult,
    cloudOptions: cloudOpts,
    hostedState,
    rowsAfter,
    worktreeMessages,
    toolNames,
    workflows,
    cloudCreates: creates.map((entry) => entry.input),
    summary,
    defaultMcp,
    coreMcp,
    worktreeCoreMcp,
    integrationDefault,
    integrationOff,
    offMcp,
    coreOff,
    coreOn,
    integrationsAfter: integration,
    screenshots: {
      integrationOn: integrationOnShot,
      integrationOff: integrationOffShot,
      rows: rowsShot,
      transcript: transcriptShot,
    },
  }
  await writeFile(join(outputDir, "child-result.json"), JSON.stringify(result, null, 2))
  console.log(`[agent-manager-mcp-child] checks=${JSON.stringify(checks)}`)
  console.log(`[agent-manager-mcp-child] result=${join(outputDir, "child-result.json")}`)
  childExit = failed.length === 0 ? 0 : 1
} catch (err) {
  console.error(`[agent-manager-mcp-child] ERROR: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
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
    if (ide?.pid) killTree(ide.pid)
  } catch (err) {
    console.warn(`[agent-manager-mcp-child] IDE kill failed: ${err}`)
  }
  server.stop(true)
  process.exit(childExit)
}
