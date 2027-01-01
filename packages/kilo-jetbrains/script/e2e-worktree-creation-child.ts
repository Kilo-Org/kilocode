#!/usr/bin/env bun

/**
 * In-container half of the Agent Manager worktree creation UI E2E. Runs inside the
 * kilo-policy-lab Docker image, starts a loopback UTS/model stand-in, seeds a
 * file-backed account, launches headful IntelliJ with the installed plugin and lab
 * plugin, then drives the real New Worktree dialog and Agent Manager tree through lab
 * commands and captures full-display screenshots with scrot. No production endpoints
 * or credentials are used.
 */

import { existsSync } from "node:fs"
import { chmod, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { propagateConsent } from "./managed-policy/docker/consent.ts"

const root = resolve(import.meta.dir, "..")
const worktree = "/work"

const ORG_A = "11111111-1111-4111-8111-111111111111"
const ORG_B = "22222222-2222-4222-8222-222222222222"
const SUBJECT = "managed-worktree-e2e"
const SID = "66666666-6666-4666-8666-666666666666"
const EMAIL = "managed-e2e@example.invalid"
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const GATEWAY_SCOPE = "kilo-gateway:inference"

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
        console.warn(`[worktree-child] could not signal ${target} with ${signal}: ${err}`)
      }
    }
  }
  return tree
}

const helpers: Array<{ name: string; proc: ReturnType<typeof Bun.spawn> }> = []

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

async function waitTree(proc: ReturnType<typeof Bun.spawn>, pids: number[], timeoutMs: number) {
  const done = () => (proc.exitCode != null || proc.signalCode != null) && pids.every((pid) => !alive(pid))
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (done()) return true
    await Bun.sleep(50)
  }
  return done()
}

async function stop(proc: ReturnType<typeof Bun.spawn>, graceMs: number, name: string) {
  if (proc.exitCode != null || proc.signalCode != null) return
  const pids = killTree(proc.pid)
  if (await waitTree(proc, pids, graceMs)) return
  for (const pid of [...pids].reverse()) {
    try {
      process.kill(pid, "SIGKILL")
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
        console.warn(`[worktree-child] could not kill ${pid} for ${name} with SIGKILL: ${err}`)
      }
    }
  }
  if (!(await waitTree(proc, pids, 2_000))) {
    const remaining = pids.filter(alive)
    console.warn(`[worktree-child] ${name} tree did not exit after SIGKILL: ${remaining.join(",")}`)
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
const runId = `jetbrains-worktree-ui-${process.pid}-${Date.now()}`
const tmp = join(tmpdir(), runId)
const artifactsDir = join(outputDir, "artifacts")
const screenshotsDir = join(artifactsDir, "screenshots")
const home = join(tmp, "home")
const projectDir = join(tmp, "project")
const originDir = join(tmp, "origin.git")
const runDir = join(tmp, "run")
const ideDir = join(tmp, "ide")
const ideConfig = join(ideDir, "config")
const ideSystem = join(ideDir, "system")
const ideLogDir = join(ideDir, "log")
const ideProperties = join(ideDir, "idea.properties")
const ideVmOptions = join(ideDir, "idea.vmoptions")
const gatePath = join(tmp, "worktree-gate")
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
const userRequests: Array<{ method: string; path: string; status: number }> = []
const chatRequests: Array<{ messages: number; model: string }> = []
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
  userRequests.push({ method: req.method, path: new URL(req.url).pathname, status })
  return new Response(body, { status, headers: { "content-type": "application/json" } })
}

function sse(lines: unknown[]) {
  return lines.map((line) => `data: ${line === "[DONE]" ? line : JSON.stringify(line)}\n\n`).join("")
}

function chunk(delta: object, finishReason?: string) {
  return {
    id: "chatcmpl-worktree-e2e",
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
          chatRequests: chatRequests.length,
          modelRequests: userRequests.filter((entry) => entry.path === "/api/v1/models").length,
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
        chunk({ content: "Worktree prompt handled." }),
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
      const user = { id: SUBJECT, email: EMAIL, name: "Worktree E2E" }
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
          scope: [PROFILE_SCOPE, POLICY_SCOPE, GATEWAY_SCOPE].join(" "),
          exp: Math.floor(Date.now() / 1000) + 600,
        }),
      )
    }
    if (method === "POST" && path === "/revoke") return respond(req, 200, "{}")
    if (method === "POST" && path === "/token") {
      const form = await req.formData()
      const scope = String(form.get("scope") ?? "")
      const org = typeof form.get("org") === "string" && form.get("org") ? String(form.get("org")) : undefined
      const audience = scope.startsWith("kilo-gateway:") ? "kilo-gateway" : "kilo-api"
      const valid =
        form.get("refresh_token") === REFRESH &&
        form.get("resource") === `urn:kilo:service:${audience}` &&
        [PROFILE_SCOPE, POLICY_SCOPE, GATEWAY_SCOPE].includes(scope)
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
    return respond(req, 404, JSON.stringify({ error: "not_found" }))
  },
})
origin = `http://127.0.0.1:${server.port}`

function git(args: string[]) {
  const result = cmd(["git", ...args], projectDir)
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.err || result.out}`)
  return result.out.trim()
}

async function prepareProject() {
  must(["git", "init", "-q", "--bare", "-b", "main", originDir], { cwd: tmp })
  git(["init", "-q", "-b", "main"])
  git(["config", "user.email", "e2e@example.invalid"])
  git(["config", "user.name", "Kilo E2E"])
  await mkdir(join(projectDir, "src"), { recursive: true })
  await writeFile(join(projectDir, "README.md"), "# worktree creation e2e\n")
  await writeFile(join(projectDir, "src", "Other.kt"), "fun other() = Unit\n")
  git(["add", "README.md", "src/Other.kt"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture"])
  const head = git(["rev-parse", "HEAD"])
  git(["checkout", "-q", "-b", "v2"])
  await writeFile(join(projectDir, "v2.txt"), "origin-only v2\n")
  git(["add", "v2.txt"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "v2 branch"])
  git(["checkout", "-q", "-b", "base-only", "main"])
  await writeFile(join(projectDir, "base-only.txt"), "origin-only base\n")
  git(["add", "base-only.txt"])
  git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "base-only branch"])
  git(["checkout", "-q", "main"])
  git(["remote", "add", "origin", originDir])
  git(["push", "-q", "-u", "origin", "main"])
  git(["push", "-q", "origin", "v2", "base-only"])
  git(["fetch", "-q", "origin"])
  git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"])
  git(["branch", "-D", "v2", "base-only"])
  const hook = join(projectDir, ".git", "hooks", "post-checkout")
  await writeFile(hook, `#!/bin/sh\nwhile [ ! -f "${gatePath}" ]; do sleep 0.05; done\n`)
  await chmod(hook, 0o755)
  return head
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
    KILO_WEB_APP_URL: origin,
    KILO_MODELS_URL: origin,
    KILO_AI_GATEWAY_URL: origin,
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
      "Kilo Worktree E2E",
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

const sleep = (ms: number) => Bun.sleep(ms)

type Status = Record<string, string>

function visible(status: Status) {
  return (status.visible ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [depth = "", expanded = "", key = "", title = ""] = line.split("|")
      return { depth: Number(depth), expanded: expanded === "true", key, title }
    })
}

function hidden(status: Status) {
  return (status.hidden ?? "").split("\n").filter(Boolean)
}

function keys(status: Status) {
  return [...visible(status).map((row) => row.key), ...hidden(status)]
}

function selectedFiles(status: Status) {
  return (status.selectedFiles ?? "").split("\n").filter(Boolean)
}

function openFiles(status: Status) {
  return (status.openFiles ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [path = "", state = ""] = line.split("|")
      return { path, state }
    })
}

type WorktreeRow = { path: string; id: string; branch: string; main: boolean }

function worktreeRows(status: Status): WorktreeRow[] {
  return (status.rows ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [path = "", id = "", branch = "", main = ""] = line.split("|")
      return { path, id, branch, main: main === "true" }
    })
}

async function waitWorktreeRow(
  before: Set<string>,
  pick: (row: WorktreeRow) => boolean,
  what: string,
): Promise<WorktreeRow> {
  let created: WorktreeRow | undefined
  await waitLab(
    async () => {
      const rows = worktreeRows(await lab("worktreeStatus")).filter(
        (row) => !row.main && !before.has(row.id) && row.path.includes("/.kilo/worktrees/") && pick(row),
      )
      created = rows.at(-1)
      return created != null
    },
    90_000,
    what,
  )
  return created!
}

async function submitDialogAndWaitPending(): Promise<Set<string>> {
  const before = new Set(keys(await lab("worktreeStatus")))
  await lab("worktreeDialogSubmit")
  await waitLab(
    async () => keys(await lab("worktreeStatus")).some((key) => key.startsWith("pending:") && !before.has(key)),
    20_000,
    "pending worktree row",
  )
  return before
}

async function waitCreatedEditor(before: Set<string>, state: "background" | "selected") {
  let created: { path: string } | undefined
  await waitLab(
    async () => {
      const current = await lab("worktreeStatus")
      const file = openFiles(current).find(
        (entry) => !before.has(entry.path) && entry.state === state && entry.path.includes("/.kilo/worktrees/"),
      )
      if (file) created = { path: file.path }
      return file != null
    },
    90_000,
    `${state} worktree editor`,
  )
  return created!
}

async function waitPrompt(directory: string, prompt: string) {
  let messages = ""
  await waitLab(
    async () => {
      const result = await lab("worktreeSessions", directory)
      messages = result.messages ?? ""
      return messages.includes(`user|${prompt}`) && messages.includes("assistant|Worktree prompt handled.")
    },
    60_000,
    `prompt transcript in ${directory}`,
  )
  return messages
}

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
  console.log(`[worktree-child] origin=${origin} project=${commit} output=${outputDir}`)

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
  console.log(`[worktree-child] ready version=${ready.version} org=${ready.org}`)
  await fullscreen(projectDir)

  await lab("worktreeOpen")
  let status: Status = {}
  await waitLab(
    async () => {
      status = await lab("worktreeStatus")
      return (
        visible(status).some((row) => row.key === projectDir) ||
        visible(status).some((row) => row.key.endsWith("/project"))
      )
    },
    30_000,
    "main worktree row in the Agent Manager tree",
  )
  await lab("openFile", "README.md")
  await sleep(300)

  const section = await lab("worktreeSection", "E2E Section")
  const sectionKey = section.key ?? ""
  if (!sectionKey) throw new Error("Agent Manager section key is missing")
  await lab("worktreeCollapse", sectionKey)
  await lab("worktreeSelect", sectionKey)
  await sleep(300)
  status = await lab("worktreeStatus")
  const collapsedSection = visible(status).find((row) => row.key === sectionKey)
  if (!collapsedSection || collapsedSection.expanded)
    throw new Error(`Section was not collapsed: ${JSON.stringify(status)}`)
  const collapsedShot = join(screenshotsDir, "worktree-section-collapsed.png")
  await capture(collapsedShot)

  await lab("worktreeNewDialog")
  let dialog: Status = {}
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.dialog === "true" && (dialog.sections ?? "").includes("E2E Section")
    },
    30_000,
    "New Worktree dialog with the E2E section",
  )
  const defaultSection = dialog.section ?? ""
  await lab("worktreeDialogSection", "E2E Section")
  await lab("worktreeDialogPrompt", "Build the background worktree task")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.enabled === "true" && (dialog.prompt ?? "").includes("Build the background worktree task")
    },
    15_000,
    "New Worktree dialog validation",
  )
  const beforeBackground = await submitDialogAndWaitPending()
  await lab("openFile", "src/Other.kt")
  await sleep(150)
  const afterSubmit = await lab("worktreeStatus")
  const switchedDuringCreate = selectedFiles(afterSubmit).some((file) => file.endsWith("/src/Other.kt"))
  await writeFile(gatePath, "go")

  const created = await waitCreatedEditor(beforeBackground, "background")
  const messages = await waitPrompt(created.path, "Build the background worktree task")
  await sleep(700)
  status = await lab("worktreeStatus")
  const expandedSection = visible(status).find((row) => row.key === sectionKey)
  const backgroundVisible =
    visible(status).some((row) => row.key === created.path) && !hidden(status).includes(created.path)
  const backgroundUnfocused =
    !selectedFiles(status).some((file) => file.includes(created.path)) &&
    openFiles(status).some((file) => file.path === created.path && file.state === "background")
  const backgroundShot = join(screenshotsDir, "worktree-background-started.png")
  await capture(backgroundShot)

  await lab("focusWorktree", created.path)
  await waitLab(
    async () =>
      openFiles(await lab("worktreeStatus")).some((file) => file.path === created.path && file.state === "selected"),
    20_000,
    "focused background worktree editor",
  )
  await sleep(1000)
  const focusedShot = join(screenshotsDir, "worktree-session-focused.png")
  await capture(focusedShot)

  await lab("worktreeCollapse", sectionKey)
  await lab("worktreeSelect", sectionKey)
  await sleep(200)
  await lab("worktreeNewDialog")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.dialog === "true" && (dialog.sections ?? "").includes("E2E Section")
    },
    30_000,
    "second New Worktree dialog",
  )
  await lab("worktreeDialogSection", "E2E Section")
  await lab("worktreeDialogPrompt", "Build the foreground worktree task")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.enabled === "true" && (dialog.prompt ?? "").includes("Build the foreground worktree task")
    },
    15_000,
    "second New Worktree dialog validation",
  )
  await rm(gatePath, { force: true })
  const beforeForeground = await submitDialogAndWaitPending()
  await writeFile(gatePath, "go")
  const foreground = await waitCreatedEditor(beforeForeground, "selected")
  if (foreground.path === created.path) throw new Error("Foreground creation reused the background worktree path")
  const foregroundMessages = await waitPrompt(foreground.path, "Build the foreground worktree task")
  await sleep(700)
  status = await lab("worktreeStatus")
  const foregroundSection = visible(status).find((row) => row.key === sectionKey)
  const foregroundVisible =
    visible(status).some((row) => row.key === foreground.path) && !hidden(status).includes(foreground.path)
  const foregroundShot = join(screenshotsDir, "worktree-foreground-focused.png")
  await capture(foregroundShot)
  const foregroundSelected = openFiles(status).some(
    (file) => file.path === foreground.path && file.state === "selected",
  )

  const localBefore = git(["for-each-ref", "--format=%(refname:short)", "refs/heads"]).split("\n")
  const originOnlyBefore = !localBefore.includes("v2") && !localBefore.includes("base-only")

  await lab("worktreeNewDialog")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.dialog === "true" && (dialog.sections ?? "").includes("E2E Section")
    },
    30_000,
    "origin branch import dialog",
  )
  await lab("worktreeDialogTab", "From Branch")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.tab === "From Branch" && (dialog.pickerOptions ?? "").split("|").includes("v2")
    },
    15_000,
    "origin-only branch v2 in the From Branch picker",
  )
  const branchDialogOptions = (dialog.pickerOptions ?? "").split("|")
  await lab("worktreeDialogPick", "v2")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return (
        dialog.tab === "From Branch" &&
        dialog.pickerValue === "v2" &&
        dialog.enabled === "true" &&
        dialog.submit === "Import Worktree"
      )
    },
    15_000,
    "From Branch dialog with v2 selected",
  )
  const originBranchShot = join(screenshotsDir, "worktree-origin-branch-dialog.png")
  await capture(originBranchShot)
  const beforeBranch = new Set(worktreeRows(await lab("worktreeStatus")).map((row) => row.id))
  await lab("worktreeDialogSubmit")
  const imported = await waitWorktreeRow(beforeBranch, (row) => row.branch === "v2", "imported origin branch worktree")
  await waitLab(
    async () => {
      status = await lab("worktreeStatus")
      return visible(status).some((row) => row.key === imported.path)
    },
    20_000,
    "imported origin branch row in the Agent Manager tree",
  )
  const importedVisible = visible(status).some((row) => row.key === imported.path)
  const v2Remote = git(["rev-parse", "origin/v2"])
  const importedHead = run(["git", "rev-parse", "HEAD"], { cwd: imported.path }).out
  const importedBranch = run(["git", "branch", "--show-current"], { cwd: imported.path }).out
  const importedRemote = run(["git", "config", "--get", "branch.v2.remote"], { cwd: projectDir }).out
  const importedMerge = run(["git", "config", "--get", "branch.v2.merge"], { cwd: projectDir }).out

  await lab("worktreeNewDialog")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.dialog === "true" && (dialog.sections ?? "").includes("E2E Section")
    },
    30_000,
    "origin base New Worktree dialog",
  )
  await lab("worktreeDialogTab", "New")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return dialog.tab === "New" && (dialog.pickerOptions ?? "").split("|").includes("base-only")
    },
    15_000,
    "origin-only base branch base-only in the New picker",
  )
  const baseDialogOptions = (dialog.pickerOptions ?? "").split("|")
  const beforeBase = new Set(worktreeRows(await lab("worktreeStatus")).map((row) => row.id))
  await lab("worktreeDialogPick", "base-only")
  await lab("worktreeDialogPrompt", "Branch from the origin-only base")
  await waitLab(
    async () => {
      dialog = await lab("worktreeDialogStatus")
      return (
        dialog.tab === "New" &&
        dialog.pickerValue === "base-only" &&
        (dialog.prompt ?? "").includes("Branch from the origin-only base") &&
        dialog.enabled === "true"
      )
    },
    15_000,
    "New Worktree dialog with origin-only base",
  )
  const originBaseShot = join(screenshotsDir, "worktree-origin-base-dialog.png")
  await capture(originBaseShot)
  await lab("worktreeDialogSubmit")
  const fromBase = await waitWorktreeRow(
    beforeBase,
    (row) => row.branch !== "" && row.branch !== "v2",
    "worktree created from origin base",
  )
  const baseMessages = await waitPrompt(fromBase.path, "Branch from the origin-only base")
  await sleep(700)
  status = await lab("worktreeStatus")
  const fromBaseVisible = visible(status).some((row) => row.key === fromBase.path)
  const baseRemote = git(["rev-parse", "origin/base-only"])
  const fromBaseHead = run(["git", "rev-parse", "HEAD"], { cwd: fromBase.path }).out
  const fromBaseBranch = run(["git", "branch", "--show-current"], { cwd: fromBase.path }).out
  const baseHijack = run(["git", "for-each-ref", "--format=%(refname:short)", "refs/heads/base-only"], {
    cwd: projectDir,
  }).out
  const originBranchesShot = join(screenshotsDir, "worktree-origin-branches-created.png")
  await capture(originBranchesShot)

  const summary = await fetch(`${origin}/__e2e/summary`).then((res) => res.json() as Promise<Record<string, unknown>>)
  const checks = {
    collapsedBeforeCreate: collapsedSection != null && !collapsedSection.expanded,
    dialogDefaultSection: defaultSection === "E2E Section",
    switchedEditorDuringCreate: switchedDuringCreate,
    backgroundEditorStayedUnfocused: backgroundUnfocused,
    backgroundPromptStarted:
      messages.includes("user|Build the background worktree task") &&
      messages.includes("assistant|Worktree prompt handled."),
    backgroundSectionExpanded: expandedSection?.expanded === true,
    backgroundWorktreeVisible: backgroundVisible,
    foregroundEditorSelected: foregroundSelected,
    foregroundPromptStarted:
      foregroundMessages.includes("user|Build the foreground worktree task") &&
      foregroundMessages.includes("assistant|Worktree prompt handled."),
    foregroundSectionExpanded: foregroundSection?.expanded === true,
    foregroundWorktreeVisible: foregroundVisible,
    modelGatewayUsed: Number(summary.chatRequests ?? 0) >= 2,
    originOnlyBranchesBeforeImport: originOnlyBefore,
    originBranchListedInDialog: branchDialogOptions.includes("v2"),
    originBranchImportTracking:
      imported.branch === "v2" &&
      importedBranch === "v2" &&
      importedHead === v2Remote &&
      importedRemote === "origin" &&
      importedMerge === "refs/heads/v2",
    importedOriginBranchVisible: importedVisible,
    originBaseListedInDialog: baseDialogOptions.includes("base-only"),
    originBaseBranchCreated:
      fromBaseHead === baseRemote &&
      fromBaseBranch === fromBase.branch &&
      fromBaseBranch !== "base-only" &&
      fromBaseBranch !== "v2" &&
      fromBaseVisible,
    originBaseBranchNotHijacked: baseHijack === "",
    originBasePromptStarted:
      baseMessages.includes("user|Branch from the origin-only base") &&
      baseMessages.includes("assistant|Worktree prompt handled."),
    collapsedScreenshot: existsSync(collapsedShot),
    backgroundScreenshot: existsSync(backgroundShot),
    focusedScreenshot: existsSync(focusedShot),
    foregroundScreenshot: existsSync(foregroundShot),
    originBranchScreenshot: existsSync(originBranchShot),
    originBaseScreenshot: existsSync(originBaseShot),
    originBranchesCreatedScreenshot: existsSync(originBranchesShot),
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
    section: sectionKey,
    created,
    foreground,
    defaultSection,
    status,
    messages,
    foregroundMessages,
    baseMessages,
    summary,
    originBranches: {
      localBefore,
      branchDialogOptions,
      baseDialogOptions,
      imported,
      importedHead,
      importedBranch,
      importedRemote,
      importedMerge,
      v2Remote,
      fromBase,
      fromBaseHead,
      fromBaseBranch,
      baseRemote,
      baseHijack,
    },
    screenshots: {
      collapsed: collapsedShot,
      background: backgroundShot,
      focused: focusedShot,
      foreground: foregroundShot,
      originBranch: originBranchShot,
      originBase: originBaseShot,
      originBranchesCreated: originBranchesShot,
    },
  }
  await writeFile(join(outputDir, "child-result.json"), JSON.stringify(result, null, 2))
  console.log(`[worktree-child] checks=${JSON.stringify(checks)}`)
  console.log(`[worktree-child] result=${join(outputDir, "child-result.json")}`)
  childExit = failed.length === 0 ? 0 : 1
} catch (err) {
  console.error(`[worktree-child] ERROR: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
  await capture(join(outputDir, "failure.png")).catch(() => {})
  const debug = await Promise.all([
    lab("worktreeStatus").catch((error) => ({ error: error instanceof Error ? error.message : String(error) })),
    lab("worktreeDialogStatus").catch((error) => ({ error: error instanceof Error ? error.message : String(error) })),
  ])
  const result = {
    passed: false,
    error: err instanceof Error ? err.message : String(err),
    chatRequests: chatRequests.length,
    status: debug[0],
    dialog: debug[1],
    userRequests: userRequests.slice(-20),
  }
  await writeFile(join(outputDir, "child-result.json"), JSON.stringify(result, null, 2)).catch(() => {})
  childExit = 1
} finally {
  try {
    if (ide) await stop(ide, TERM_GRACE, "IDE")
  } catch (err) {
    console.warn(`[worktree-child] IDE stop failed: ${err instanceof Error ? err.message : String(err)}`)
  }
  for (const helper of helpers.reverse()) {
    try {
      await stop(helper.proc, 3_000, helper.name)
    } catch (err) {
      console.warn(`[worktree-child] ${helper.name} stop failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  await server.stop(true).catch((err) => {
    console.warn(`[worktree-child] fixture server stop failed: ${err instanceof Error ? err.message : String(err)}`)
  })
  process.exit(childExit)
}
