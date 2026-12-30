// `kilo2 account status` with KILO_API_KEY and no saved login, run as the real CLI in an isolated home.
import { afterAll, expect, spyOn, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runAccountStatus } from "../src/account/status"
import { withAccountStore } from "../src/account/store"
import type { ClientContextResult, Grant } from "../src/account/uts"

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"
const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

async function status(env: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), "kilo2-status-key-"))
  homes.push(home)
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "account", "status"], {
    cwd: home,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      XDG_DATA_HOME: join(home, "data"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_CACHE_HOME: join(home, "cache"),
      XDG_STATE_HOME: join(home, "state"),
      KILO_ACCOUNT_BACKEND: "file",
      KILO_TELEMETRY_LEVEL: "off",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  // The account store lives under one of these; a key status must not create it.
  const stores = ["data/kilo2-uts", "Library/Application Support/kilo2-uts"].map((dir) => join(home, dir))
  return { exit, stdout: stdout.trim(), stderr: stderr.trim(), created: stores.some((dir) => existsSync(dir)) }
}

test("a personal access token without a saved login is the only line, masked", async () => {
  const result = await status({ KILO_API_KEY: PAT })
  expect(result).toEqual({
    exit: 0,
    stdout: "Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)",
    stderr: "",
    created: false,
  })
}, 60_000)

test("a key for another host is reported with that host", async () => {
  const result = await status({ KILO_API_KEY: "placeholder-123", KILO_AI_GATEWAY_URL: "https://proxy.example.com/v1" })
  expect(result.exit).toBe(0)
  expect(result.stdout).toBe("Using: KILO_API_KEY with a custom Kilo endpoint (proxy.example.com)")
  expect(result.stdout + result.stderr).not.toContain("placeholder-123")
}, 60_000)

for (const [kind, value, message] of [
  ["legacy", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl", "KILO_API_KEY holds a legacy Kilo API key"],
  ["invalid", "sk-not-a-kilo-key-1234", "KILO_API_KEY is not a Kilo personal access token"],
] as const)
  test(`a ${kind} key prints its refusal and exits 1 without touching the account store`, async () => {
    const result = await status({ KILO_API_KEY: value })
    expect(result.exit).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toStartWith(message)
    expect(result.created).toBe(false)
  }, 60_000)

test("without KILO_API_KEY status still reports no login", async () => {
  const result = await status({})
  expect(result.exit).toBe(1)
  expect(result.stderr).toContain("Not signed in")
}, 60_000)

// The saved-login half, cross-platform: a real file store, and the issuer answers supplied at its network edge.

async function withLogin(phase: "active" | "revoking") {
  const dir = join(mkdtempSync(join(tmpdir(), "kilo2-status-login-")), "kilo2-uts")
  homes.push(dir)
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
  const grant: Grant = { sub: "fixture-subject", sid, key: "fixture-device-key", refresh }
  await withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }), undefined, "file")
  if (phase === "revoking")
    await withAccountStore(dir, "development", (store) => store.write({ phase: "revoking", refresh }), undefined, "file")
  return dir
}

const context: ClientContextResult = {
  state: { status: "available", hasPersonalAccount: true, organizations: [], lockedOrganizationId: null },
  profile: { email: "you@example.invalid" },
  account: "fixture-subject",
  expiresAt: Date.now() + 60_000,
}

async function statusIn(dir: string) {
  const lines: string[] = []
  const out = spyOn(console, "log").mockImplementation((line: string) => lines.push(line))
  const err = spyOn(console, "error").mockImplementation((line: string) => lines.push(line))
  const saved = process.env.KILO_API_KEY
  process.env.KILO_API_KEY = PAT
  try {
    const exit = await runAccountStatus({
      dir,
      env: "development",
      oauth: { status: async () => true, clientContext: async () => context },
      binary: "kilo2",
      signal: AbortSignal.timeout(10_000),
    })
    return { exit, lines: lines.join("\n").split("\n") }
  } finally {
    out.mockRestore()
    err.mockRestore()
    if (saved === undefined) delete process.env.KILO_API_KEY
    else process.env.KILO_API_KEY = saved
  }
}

test("with a saved login, the key comes first and the login is marked not in use", async () => {
  expect(await statusIn(await withLogin("active"))).toEqual({
    exit: 0,
    lines: [
      "Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)",
      "Not in use: signed-in account you@example.invalid (KILO_API_KEY takes precedence)",
      "Signed in to Kilo",
      "Selected account: Personal",
    ],
  })
})

test("a saved login that is signing out is a note after the key, not a failure", async () => {
  expect(await statusIn(await withLogin("revoking"))).toEqual({
    exit: 0,
    lines: [
      "Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)",
      "Saved login: Kilo sign-out is pending; run kilo2 account logout again",
    ],
  })
})
