import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { seedManagedAccount } from "../fixture/uts-store"

const entry = join(import.meta.dir, "../../src/index.ts")
const compiled = process.env.KILO_MANAGED_ACCOUNT_TEST_BINARY
const baseline = process.env.KILO_MANAGED_ACCOUNT_TEST_BASE_BINARY
const persisted = { kilo: { type: "api", key: "test-persisted-canary" } }
const password = "test-host-basic"
const basic = (value: string) => `Basic ${Buffer.from(`kilo:${value}`).toString("base64")}`
const linux = test.skipIf(process.platform !== "linux")

async function listening(stdout: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let output = ""
  for await (const chunk of stdout) {
    output += decoder.decode(chunk, { stream: true })
    const url = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    if (url) return url
  }
  throw new Error("CLI exited before listening")
}

function cli(root: string, args: string[], env: Record<string, string>, binary = compiled) {
  const cmd = binary ? [binary, ...args] : [process.execPath, "--conditions=browser", entry, ...args]
  return Bun.spawn(cmd, {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_CACHE_HOME: join(root, "cache"),
      XDG_STATE_HOME: join(root, "state"),
      XDG_DATA_HOME: join(root, "data"),
      KILO_TEST_MANAGED_CONFIG_DIR: join(root, "managed"),
      KILO_API_URL: "http://127.0.0.1:1",
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_DISABLE_DEFAULT_PLUGINS: "true",
      KILO_DISABLE_MODELS_FETCH: "1",
      KILO_TELEMETRY_LEVEL: "off",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
}

function serve(root: string, env: Record<string, string>, binary?: string) {
  return cli(root, ["serve", "--hostname", "127.0.0.1", "--port", "0"], env, binary)
}

function request(base: string, root: string, path: string, method = "GET", payload?: object, auth?: string) {
  return fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-kilo-directory": root,
      ...(auth !== undefined && { authorization: auth }),
    },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(path === "/doc" ? 15_000 : 4_000),
  })
}

linux("managed serve refuses account routes without a configured password", passwordless, 20_000)

async function passwordless() {
  for (const [mode, configured] of [["uts"], ["uts", ""], []] as const) {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-passwordless-"))
    const child = serve(root, {
      ...(mode !== undefined && { KILO_CLI_TOKEN_ISSUER: mode, KILO_CLI_MANAGED_ACCOUNT_WIRE: "1" }),
      ...(configured !== undefined && { KILO_SERVER_PASSWORD: configured }),
    })
    try {
      const base = await listening(child.stdout)
      if (mode === undefined) {
        const status = await request(base, root, "/kilo/auth-status")
        expect(status.status).toBe(200)
        expect(await status.json()).toEqual({ authenticated: false })
        expect((await request(base, root, "/provider/kilo/oauth", "DELETE")).status).toBe(404)
        continue
      }
      const auth = configured === undefined ? undefined : basic("")
      for (const [path, method, payload] of [
        ["/kilo/auth-status", "GET"],
        ["/kilo/profile", "GET"],
        ["/provider/kilo/oauth/authorize", "POST", { method: 1 }],
        ["/provider/kilo/oauth/callback", "POST", { method: 0 }],
        ["/provider/kilo/oauth", "DELETE"],
        ["/auth/kilo", "DELETE"],
      ] as const) {
        const denied = await request(base, root, path, method, payload, auth)
        expect(denied.status, path).toBe(401)
        expect(denied.headers.get("www-authenticate"), path).toBe('Basic realm="Secure Area"')
        if (path === "/kilo/profile") expect(await denied.json(), path).toEqual({ _tag: "Unauthorized" })
        else expect(await denied.text(), path).toBe("")
      }
      expect((await request(base, root, "/config/overlay?scope=global")).status).toBe(200)
    } finally {
      child.kill()
      await child.exited
      await rm(root, { recursive: true, force: true })
    }
  }
}

linux(
  "serve activates managed account only for a matched host, with byte-identical legacy docs",
  hostCompatibility,
  60_000,
)

async function hostCompatibility() {
  const modes: { label: string; issuer?: string; capability?: string; managed?: true; binary?: string }[] = [
    ...(baseline ? [{ label: "pre-PR default", binary: baseline }] : []),
    { label: "default" },
    { label: "explicit legacy", issuer: "legacy", capability: "1" },
    { label: "old host", issuer: "uts" },
    { label: "non-matching capability", issuer: "uts", capability: "true" },
    { label: "matched host", issuer: "uts", capability: "1", managed: true },
  ]
  let defaultDoc: string | undefined
  for (const mode of modes) {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-host-"))
    const oldAuth = join(root, ".kilocode", "cli")
    const auth = join(root, "data", "kilo", "auth.json")
    const utsStore = join(root, "data", "kilo-uts", "development.keyring.sqlite")
    let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
    try {
      await mkdir(oldAuth, { recursive: true })
      await writeFile(
        join(oldAuth, "config.json"),
        JSON.stringify({ providers: [{ id: "synthetic", provider: "kilocode", kilocodeToken: persisted.kilo.key }] }),
        { mode: 0o600 },
      )
      child = serve(
        root,
        {
          ...(mode.issuer !== undefined && { KILO_CLI_TOKEN_ISSUER: mode.issuer }),
          ...(mode.capability !== undefined && { KILO_CLI_MANAGED_ACCOUNT_WIRE: mode.capability }),
          ...(mode.managed && { KILO_SERVER_PASSWORD: password }),
        },
        mode.binary,
      )
      const base = await listening(child.stdout)
      const authorization = mode.managed ? basic(password) : undefined
      const status = await request(base, root, "/kilo/auth-status", "GET", undefined, authorization)
      expect(status.status, mode.label).toBe(200)
      const statusBody: unknown = await status.json()
      const callback = await request(base, root, "/provider/kilo/oauth/callback", "POST", { method: 0 }, authorization)
      expect(callback.status, mode.label).toBe(400)
      const callbackBody: unknown = await callback.json()
      const doc =
        mode.capability === "true"
          ? undefined
          : await request(base, root, "/doc", "GET", undefined, authorization).catch((cause) => {
              throw new Error(`${mode.label}: could not read /doc`, { cause })
            })
      if (doc) expect(doc.status, mode.label).toBe(200)
      if (mode.managed) {
        expect(statusBody).toEqual({ authenticated: false, uts: { state: "signed_out", version: null }, legacyAccount: false })
        expect(callbackBody).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
        // No managed grant yet, so the legacy CLI config is still imported into the legacy auth entry.
        expect(await Bun.file(auth).exists()).toBe(true)
        expect(await Bun.file(utsStore).exists()).toBe(true)
        expect((await doc?.json())?.paths).toHaveProperty(["/provider/kilo/oauth", "delete"])
      } else {
        expect(statusBody, mode.label).toEqual({ authenticated: true, type: "api" })
        expect(callbackBody, mode.label).toEqual({
          name: "ProviderAuthOauthMissing",
          data: { providerID: "kilo" },
        })
        expect(JSON.parse(await readFile(auth, "utf8")), mode.label).toEqual(persisted)
        expect(await Bun.file(utsStore).exists(), mode.label).toBe(false)
        if (doc) {
          const body = await doc.text()
          defaultDoc ??= body
          expect(body === defaultDoc, mode.label).toBe(true)
        }
      }
    } finally {
      child?.kill()
      await child?.exited
      await rm(root, { recursive: true, force: true })
    }
  }
}

linux(
  "standalone account status still honors uts without the host capability",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-standalone-"))
    try {
      const child = cli(root, ["account", "status"], { KILO_CLI_TOKEN_ISSUER: "uts" })
      const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
      expect(exit).toBe(1)
      expect(stderr.trim()).toBe("Not signed in to the Kilo personal account")
      expect(await Bun.file(join(root, "data", "kilo-uts", "development.keyring.sqlite")).exists()).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  10_000,
)

linux(
  "global options before serve start managed serve under uts",
  async () => {
    const env = {
      KILO_CLI_TOKEN_ISSUER: "uts",
      KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
      KILO_SERVER_PASSWORD: password,
    }
    for (const prefix of [
      ["--print-logs"],
      ["--log-level", "INFO"],
      ["--log-level=INFO", "--pure"],
      ["--print-logs=false", "--no-pure"],
      ["--help=false", "--version=false", "--print-logs"],
    ]) {
      const root = await mkdtemp(join(tmpdir(), "kilo-uts-prefix-"))
      let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
      try {
        child = cli(root, [...prefix, "serve", "--hostname", "127.0.0.1", "--port", "0"], env)
        const base = await listening(child.stdout)
        const status = await request(base, root, "/kilo/auth-status", "GET", undefined, basic(password))
        expect(status.status, prefix.join(" ")).toBe(200)
        expect(await status.json(), prefix.join(" ")).toEqual({
          authenticated: false,
          uts: { state: "signed_out", version: null },
          legacyAccount: false,
        })
      } finally {
        child?.kill()
        await child?.exited
        await rm(root, { recursive: true, force: true })
      }
    }
    if (baseline) {
      const root = await mkdtemp(join(tmpdir(), "kilo-uts-prefix-baseline-"))
      try {
        const child = cli(root, ["--print-logs", "serve", "--hostname", "127.0.0.1", "--port", "0"], env, baseline)
        const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
        expect(exit).toBe(1)
        expect(stderr).toContain("UTS is available for the personal account commands and serve")
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  },
  60_000,
)

linux(
  "only the account verb resolves before yargs under uts",
  async () => {
    for (const args of [
      ["account", "status", "serve"],
      ["--print-logs", "account", "status"],
      ["--pure", "account", "status"],
    ]) {
      const root = await mkdtemp(join(tmpdir(), "kilo-uts-account-verb-"))
      try {
        const child = cli(root, args, { KILO_CLI_TOKEN_ISSUER: "uts" })
        const [exit, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        expect(exit, args.join(" ")).toBe(1)
        expect(stdout, args.join(" ")).not.toContain("listening on")
        expect(stderr, args.join(" ")).toContain("UTS is available for the personal account commands")
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
    // Everything else starts the ordinary CLI, so the account banner never appears.
    for (const args of [
      ["--log-level", "serve"],
      ["--log-level=serve"],
      ["--print-logs", "foo", "serve"],
    ]) {
      const root = await mkdtemp(join(tmpdir(), "kilo-uts-start-"))
      try {
        const child = cli(root, args, { KILO_CLI_TOKEN_ISSUER: "uts" })
        const [exit, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        expect(exit, args.join(" ")).toBe(1)
        expect(stdout, args.join(" ")).not.toContain("listening on")
        expect(stderr, args.join(" ")).not.toContain("UTS is available for the personal account commands")
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  },
  60_000,
)

const fencedRequests = [
  ["/auth/kilo", "PUT", { type: "api", key: "no-write" }],
  ["/kilo/organization", "POST", { organizationId: "test-org" }],
  ["/kilocode/provider-usage", "GET"],
  ["/kilo/modes", "GET"],
  ["/kilo/models/images", "GET"],
  ["/indexing/models", "GET"],
  ["/kilo/cloud-sessions", "GET"],
  ["/kilo/notifications", "GET"],
] as const

async function legacyFixture(root: string) {
  const data = join(root, "data")
  const auth = join(data, "kilo", "auth.json")
  const requests = { count: 0 }
  const legacy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests.count++
      return new Response(null, { status: 418 })
    },
  })
  await mkdir(join(data, "kilo"), { recursive: true })
  await writeFile(auth, JSON.stringify(persisted), { mode: 0o600 })
  const config = JSON.stringify({
    provider: { kilo: { options: { apiKey: "test-config-canary", baseURL: legacy.url.toString() } } },
    indexing: { provider: "kilo", kilo: { apiKey: "test-indexing-canary", baseUrl: legacy.url.toString() } },
    formatter: false,
    lsp: false,
  })
  await mkdir(join(root, "config", "kilo"), { recursive: true })
  await writeFile(join(root, "config", "kilo", "kilo.json"), config, { mode: 0o600 })
  return { auth, legacy, requests }
}

linux(
  "an unmoved session keeps its legacy Kilo credentials and the managed sign-in surface",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-unmoved-"))
    const { auth, legacy } = await legacyFixture(root)
    let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
    try {
      child = serve(root, {
        KILO_API_URL: legacy.url.toString(),
        KILO_API_KEY: "test-env-canary",
        KILO_ORG_ID: "test-org-canary",
        KILO_CLI_TOKEN_ISSUER: "uts",
        KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
        KILO_SERVER_PASSWORD: password,
      })
      const base = await listening(child.stdout)
      const authenticated = (path: string, method = "GET", payload?: object) =>
        request(base, root, path, method, payload, basic(password))
      // The host still sees the managed status shape and its legacy account, so it can offer the reconnect.
      const status = await authenticated("/kilo/auth-status")
      expect(await status.json()).toEqual({
        authenticated: false,
        uts: { state: "signed_out", version: null },
        legacyAccount: true,
      })
      const invalid = await authenticated("/provider/kilo/oauth/authorize", "POST", { method: 1 })
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
      const callback = await authenticated("/provider/kilo/oauth/callback", "POST", {
        method: 0,
        code: "must-stay-private",
      })
      expect(callback.status).toBe(400)
      expect(await callback.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
      // Without a managed grant the legacy credential stays readable and writable, and its config is served.
      expect(await (await authenticated("/auth/kilo", "PUT", { type: "api", key: "no-write" })).json()).toBe(true)
      expect(JSON.parse(await readFile(auth, "utf8"))).toEqual({ kilo: { type: "api", key: "no-write" } })
      expect(await (await authenticated("/auth/kilo", "DELETE")).json()).toBe(true)
      expect(await (await authenticated("/config")).text()).toMatch(/test-(config|indexing)-canary/)
    } finally {
      child?.kill()
      await child?.exited
      legacy.stop(true)
      await rm(root, { recursive: true, force: true })
    }
  },
  20_000,
)

linux(
  "a moved session fences stored, configured and env Kilo credentials",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-wire-"))
    const { auth, legacy, requests } = await legacyFixture(root)
    await seedManagedAccount(root, "development")
    let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
    try {
      child = serve(root, {
        KILO_API_URL: legacy.url.toString(),
        KILO_API_KEY: "test-env-canary",
        KILO_ORG_ID: "test-org-canary",
        KILO_CLI_TOKEN_ISSUER: "uts",
        KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
        KILO_SERVER_PASSWORD: password,
      })
      const base = await listening(child.stdout)
      const authenticated = (path: string, method = "GET", payload?: object) =>
        request(base, root, path, method, payload, basic(password))
      expect((await authenticated("/kilo/auth-status")).status).toBe(200)
      const invalid = await authenticated("/provider/kilo/oauth/authorize", "POST", { method: 1 })
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
      const callback = await authenticated("/provider/kilo/oauth/callback", "POST", {
        method: 0,
        code: "must-stay-private",
      })
      expect(callback.status).toBe(400)
      expect(await callback.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
      for (const [path, method, payload] of fencedRequests) {
        const response = await authenticated(path, method, payload)
        expect(response.status, path).toBe(403)
        expect(await response.json()).toEqual({ error: "not_available_in_this_mode" })
      }
      const cancel = await authenticated("/provider/kilo/oauth", "DELETE")
      expect(cancel.status).toBe(409)
      expect(await cancel.json()).toEqual({ error: "invalid_request" })
      expect(await (await authenticated("/config")).text()).not.toMatch(/test-(config|indexing)-canary/)
      const overlay = await authenticated("/config/overlay?scope=global")
      expect(overlay.status).toBe(200)
      expect(await overlay.text()).not.toMatch(/test-(config|indexing)-canary/)
      expect(JSON.parse(await readFile(auth, "utf8"))).toEqual(persisted)
      expect(requests.count).toBe(0)
    } finally {
      child?.kill()
      await child?.exited
      legacy.stop(true)
      await rm(root, { recursive: true, force: true })
    }
  },
  20_000,
)
