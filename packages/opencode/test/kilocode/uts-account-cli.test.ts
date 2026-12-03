import { afterAll, beforeAll, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileCredentials } from "../../src/kilocode/account/file"
import { withAccountStore } from "../../src/kilocode/account/store"

const linux = test.skipIf(process.platform !== "linux")
const entry = join(import.meta.dir, "../../src/index.ts")
let issuer = ""
let profile = ""
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const policyTokens = new Map<string, string>()
let authorizing: PromiseWithResolvers<void> | undefined

const grants = new Map<string, { sub: string; sid: string; org?: string }>()
const subjects = new Map<string, string>()
const emails = new Map<string, string>()
let revokes = 0
let inactive = false

function token(sub: string, sid: string, org?: string) {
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
        scope: org ? POLICY_SCOPE : PROFILE_SCOPE,
        ...(org && { org }),
        exp: Math.floor(Date.now() / 1000) + 600,
      }),
    ).toString("base64url") +
    ".c2ln"
  subjects.set(jwt, sub)
  if (org) policyTokens.set(jwt, org)
  return jwt
}

function access(sub: string, sid: string, org?: string) {
  const jwt = token(sub, sid, org)
  const data = { access_token: jwt, expires_in: 600, token_type: "Bearer", scope: org ? POLICY_SCOPE : PROFILE_SCOPE }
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
      if (path === "/authorize" && authorizing) {
        authorizing.resolve()
        return new Response("Awaiting organization approval")
      }
      const form = new URLSearchParams(await req.text())
      if (path === "/device_authorization")
        return Response.json({
          device_code: "code_" + randomUUID(),
          user_code: "BCDF-GHJK",
          verification_uri: issuer + "/device",
          interval: 1,
          expires_in: 60,
        })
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
        expect(form.get("scope")).toBe(PROFILE_SCOPE)
        const sid = randomUUID()
        const sub = "synthetic-" + randomUUID()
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
      const path = new URL(req.url).pathname
      const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "")
      const org = policyTokens.get(bearer)
      if (org && path === `/api/organizations/${org}/policy/permission`) {
        return Response.json(
          { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
          { headers: { etag: '"policy"' } },
        )
      }
      expect(path).toBe("/api/profile")
      const sub = subjects.get(bearer)
      expect(sub).toBeDefined()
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
  const selection = Bun.spawn(command(["account", "select-organization", randomUUID()]), {
    cwd: dir,
    env: { ...env, PATH: `${dir}:${env.PATH}` },
    stdout: "ignore",
    stderr: "ignore",
  })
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
    selection.kill("SIGTERM")
    await selection.exited
    authorizing = undefined
  }
}, 20_000)

linux(
  "a fresh non-interactive device login signs in without an approval prompt",
  async () => {
    const dir = home("kilo-cli-fresh-")
    const login = await run(dir, ["account", "login", "--device"])
    expect(login).toMatchObject({ exit: 0 })
    expect(login.stderr).not.toContain("Approve the Kilo account")
    const status = await run(dir, ["account", "status"])
    expect(status.exit).toBe(0)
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
  "an old-config-only reconnect retires the old CLI config token",
  async () => {
    const dir = home("kilo-cli-old-config-")
    const config = seedOldConfig(dir)
    const result = await settle(terminalInput(dir, ["account", "login", "--device"], "y\n"))
    expect(result.exit).toBe(0)
    expect(result.output).toContain("Reconnect as")
    expect(Object.hasOwn(JSON.parse(readFileSync(config, "utf8")).providers[0], "kilocodeToken")).toBe(false)
    expect(existsSync(join(dir, "data", "kilo", "auth.json"))).toBe(false)
  },
  60_000,
)

linux(
  "an unwritable legacy auth file does not turn a committed sign-in into a failure",
  async () => {
    if (process.getuid?.() === 0) return
    const dir = home("kilo-cli-readonly-")
    seedAuth(dir, { kilo: { type: "api", key: "synthetic-old-token" } }, 0o400)
    const config = seedOldConfig(dir)
    const result = await settle(terminalInput(dir, ["account", "login", "--device"], "y\n"))
    expect(result.exit).toBe(0)
    expect(result.output).toContain("could not be removed")
    // The two sources are independent: the failed auth write must not keep the old config token alive.
    expect(Object.hasOwn(JSON.parse(readFileSync(config, "utf8")).providers[0], "kilocodeToken")).toBe(false)
    const status = await run(dir, ["account", "status"])
    expect(status.exit).toBe(0)
  },
  60_000,
)

function deadline(ms: number) {
  const { promise, resolve } = Promise.withResolvers<"timeout">()
  const timer = setTimeout(() => resolve("timeout"), ms)
  return { promise, clear: () => clearTimeout(timer) }
}

linux(
  "an inactive managed grant never retires the legacy credential",
  async () => {
    const dir = home("kilo-cli-inactive-")
    expect((await run(dir, ["account", "login", "--device"])).exit).toBe(0)
    const config = seedOldConfig(dir)
    inactive = true
    try {
      const retry = await run(dir, ["account", "login", "--device"])
      expect(retry.exit).toBe(1)
      expect(retry.stderr).toContain("inactive")
      expect(Object.hasOwn(JSON.parse(readFileSync(config, "utf8")).providers[0], "kilocodeToken")).toBe(true)
    } finally {
      inactive = false
    }
  },
  60_000,
)

linux(
  "interrupting the approval prompt revokes the held grant and releases the account lock",
  async () => {
    const dir = home("kilo-cli-abort-")
    seedAuth(dir, { kilo: { type: "api", key: "synthetic-old-token" } })
    const before = revokes
    const child = runTerminal(dir, ["account", "login", "--device"])
    const decoder = new TextDecoder()
    let seen = ""
    const prompt = Promise.withResolvers<void>()
    const reader = (async () => {
      for await (const chunk of child.stdout) {
        seen += decoder.decode(chunk, { stream: true })
        if (seen.includes("Reconnect as")) prompt.resolve()
      }
      return seen + decoder.decode()
    })()
    try {
      // Wait for the prompt, the process ending, or a bound: a missing prompt must not hang the test.
      const beforePrompt = deadline(45_000)
      const first = await Promise.race([
        prompt.promise.then(() => "prompt" as const),
        child.exited.then(() => "exit" as const),
        beforePrompt.promise,
      ])
      beforePrompt.clear()
      if (first !== "prompt") {
        // A real subprocess deadline is required here: the regression this covers is an indefinite hang.
        child.kill()
        await child.exited.catch(() => undefined)
        await reader.catch(() => undefined)
        throw new Error("the approval prompt never appeared (" + first + ")")
      }
      child.stdin.write("\u0003")
      child.stdin.flush()
      const beforeExit = deadline(30_000)
      const exit = await Promise.race([child.exited, beforeExit.promise])
      beforeExit.clear()
      if (exit === "timeout") {
        // Kill and reap before touching the streams, whose read only finishes after the process ends.
        child.kill()
        await child.exited.catch(() => undefined)
      }
      const output = await reader
      expect(output).toContain("cancelled")
      expect(exit).toBe(1)
      expect(revokes).toBe(before + 1)
      const status = await run(dir, ["account", "status"])
      expect(status.exit).toBe(1)
      expect(status.stderr).toContain("Not signed in")
    } finally {
      if (child.exitCode === null) child.kill()
      await child.exited.catch(() => undefined)
      await reader.catch(() => undefined)
    }
  },
  90_000,
)
