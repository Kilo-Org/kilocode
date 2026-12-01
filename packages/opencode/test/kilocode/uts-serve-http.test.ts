import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const entry = join(import.meta.dir, "../../src/index.ts")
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

function serve(root: string, env: Record<string, string>) {
  const cmd = [process.execPath, "--conditions=browser", entry, "serve", "--hostname", "127.0.0.1", "--port", "0"]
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

function request(base: string, root: string, path: string, method = "GET", payload?: object, auth?: string) {
  return fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-kilo-directory": root,
      ...(auth !== undefined && { authorization: auth }),
    },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(4_000),
  })
}

linux("managed serve refuses account routes without a configured password", passwordless, 20_000)

async function passwordless() {
  for (const [mode, configured] of [["uts"], ["uts", ""], []] as const) {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-passwordless-"))
    const child = serve(root, {
      ...(mode !== undefined && { KILO_CLI_TOKEN_ISSUER: mode }),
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

linux("managed serve fences stored, configured and env Kilo credentials", fenced, 15_000)

async function fenced() {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-wire-"))
  const data = join(root, "data")
  const auth = join(data, "kilo", "auth.json")
  let legacyRequests = 0
  using legacy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      legacyRequests++
      return new Response(null, { status: 418 })
    },
  })
  let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
  try {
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
    child = serve(root, {
      KILO_API_URL: legacy.url.toString(),
      KILO_API_KEY: "test-env-canary",
      KILO_ORG_ID: "test-org-canary",
      KILO_CLI_TOKEN_ISSUER: "uts",
      KILO_SERVER_PASSWORD: password,
    })
    const base = await listening(child.stdout)
    expect((await request(base, root, "/kilo/auth-status")).status).toBe(401)
    expect((await request(base, root, "/kilo/auth-status", "GET", undefined, basic("wrong"))).status).toBe(401)
    const authenticated = (path: string, method = "GET", payload?: object) =>
      request(base, root, path, method, payload, basic(password))
    const status = await authenticated("/kilo/auth-status")
    expect(await status.json()).toEqual({ authenticated: false, uts: { state: "signed_out" } })
    expect((await authenticated("/kilo/profile")).status).toBe(401)
    const invalid = await authenticated("/provider/kilo/oauth/authorize", "POST", { method: 1 })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
    const callback = await authenticated("/provider/kilo/oauth/callback", "POST", {
      method: 0,
      code: "must-stay-private",
    })
    expect(callback.status).toBe(400)
    expect(await callback.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
    for (const [path, method, payload] of [
      ["/auth/kilo", "PUT", { type: "api", key: "no-write" }],
      ["/kilo/organization", "POST", { organizationId: "test-org" }],
      ["/kilocode/provider-usage", "GET"],
      ["/kilo/modes", "GET"],
      ["/kilo/models/images", "GET"],
      ["/indexing/models", "GET"],
      ["/kilo/cloud-sessions", "GET"],
      ["/kilo/notifications", "GET"],
    ] as const) {
      const response = await authenticated(path, method, payload)
      expect(response.status, path).toBe(403)
      expect(await response.json()).toEqual({ error: "not_available_in_this_mode" })
    }
    const cancel = await authenticated("/provider/kilo/oauth", "DELETE")
    expect(cancel.status).toBe(409)
    expect(await cancel.json()).toEqual({ error: "invalid_request" })
    expect(await (await authenticated("/auth/kilo", "DELETE")).json()).toBe(true)
    expect(await (await authenticated("/config")).text()).not.toMatch(/test-(config|indexing)-canary/)
    const overlay = await authenticated("/config/overlay?scope=global")
    expect(overlay.status).toBe(200)
    expect(await overlay.text()).not.toMatch(/test-(config|indexing)-canary/)
    expect(JSON.parse(await readFile(auth, "utf8"))).toEqual(persisted)
    expect(legacyRequests).toBe(0)
  } finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}
