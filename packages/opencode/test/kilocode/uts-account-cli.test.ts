import { afterAll, beforeAll, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const linux = test.skipIf(process.platform !== "linux")
const entry = join(import.meta.dir, "../../src/index.ts")
const issuer = "http://localhost:8800"
const profile = "http://localhost:3000/api/profile"
const PROFILE_SCOPE = "kilo-api:profile.read"

const grants = new Map<string, { sub: string; sid: string }>()
const subjects = new Map<string, string>()
const emails = new Map<string, string>()
let revokes = 0

function token(sub: string, sid: string) {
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
        scope: PROFILE_SCOPE,
        exp: Math.floor(Date.now() / 1000) + 600,
      }),
    ).toString("base64url") +
    ".c2ln"
  subjects.set(jwt, sub)
  return jwt
}

function access(sub: string, sid: string) {
  const jwt = token(sub, sid)
  const data = { access_token: jwt, expires_in: 600, token_type: "Bearer", scope: PROFILE_SCOPE }
  return { ...data, issued_tokens: [{ ...data, audience: "kilo-api" }] }
}

const origin = { hostname: "127.0.0.1" } as const
let servers: Array<{ stop(closeActiveConnections?: boolean): void }> = []

beforeAll(() => {
  servers = [
    Bun.serve({
      ...origin,
      port: 8800,
      async fetch(req) {
        const path = new URL(req.url).pathname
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
          if (!grant) return Response.json({ active: false })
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
        expect(form.get("scope")).toBe(PROFILE_SCOPE)
        if (form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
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
        return Response.json(access(grant!.sub, grant!.sid))
      },
    }),
    Bun.serve({
      ...origin,
      port: 3000,
      async fetch(req) {
        expect(new URL(req.url).pathname).toBe("/api/profile")
        const sub = subjects.get((req.headers.get("Authorization") ?? "").replace(/^Bearer /, ""))
        expect(sub).toBeDefined()
        return Response.json({ user: { id: sub, email: emails.get(sub!), name: "Synthetic" } })
      },
    }),
  ]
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
      // Wait for the prompt or for the process to end, so a missing prompt fails on its own evidence.
      const first = await Promise.race([prompt.promise.then(() => "prompt" as const), child.exited.then(() => "exit" as const)])
      expect(first).toBe("prompt")
      child.stdin.write("\u0003")
      child.stdin.flush()
      // A real subprocess deadline is required here: the regression this covers is an indefinite hang, so an
      // unbounded wait would leak the child instead of failing the test.
      const timedOut = Promise.withResolvers<"timeout">()
      const timer = setTimeout(() => timedOut.resolve("timeout"), 30_000)
      const exit = await Promise.race([child.exited, timedOut.promise])
      clearTimeout(timer)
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
