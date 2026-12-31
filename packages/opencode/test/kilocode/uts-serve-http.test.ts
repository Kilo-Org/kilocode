import { expect, test } from "bun:test"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { fileCredentials } from "../../src/kilocode/account/file"
import { withAccountStore } from "../../src/kilocode/account/store"

import { secretServiceTools } from "../fixture/uts-process"
const entry = join(import.meta.dir, "../../src/index.ts")
const compiled = process.env.KILO_MANAGED_ACCOUNT_TEST_BINARY
const persisted = { kilo: { type: "api", key: "test-persisted-canary" } }
const password = "test-host-basic"
const basic = (value: string) => `Basic ${Buffer.from(`kilo:${value}`).toString("base64")}`
const linux = test.skipIf(process.platform !== "linux")
const organization = "/kilo/organization?scope=policy"

async function listening(stdout: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let output = ""
  for await (const chunk of stdout) {
    output += decoder.decode(chunk, { stream: true })
    const port = output.match(/listening on http:\/\/(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)/)?.[1]
    if (port) return `http://127.0.0.1:${port}`
  }
  throw new Error("CLI exited before listening")
}

function cli(root: string, args: string[], env: Record<string, string>, binary = compiled) {
  const cmd = binary ? [binary, ...args] : [process.execPath, "--conditions=browser", entry, ...args]
  const tools =
    env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1" && env.DBUS_SESSION_BUS_ADDRESS === undefined
      ? secretServiceTools()
      : undefined
  const child = Bun.spawn(cmd, {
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
      ...tools?.env,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  if (tools) void child.exited.then(tools.dispose)
  return child
}

function serve(root: string, env: Record<string, string>, binary?: string) {
  return cli(root, ["serve", "--hostname", "127.0.0.1", "--port", "0"], env, binary)
}

function request(
  base: string,
  root: string,
  path: string,
  method = "GET",
  payload?: object,
  auth?: string,
  headers?: Record<string, string>,
) {
  return fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-kilo-directory": root,
      ...(auth !== undefined && { authorization: auth }),
      ...headers,
    },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(path === "/doc" ? 15_000 : 4_000),
  })
}

linux(
  "serves managed status with only trusted Secret Service helpers and a minimal probe environment",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-host-default-"))
    const workspace = join(root, "workspace")
    const trust = join(root, "trust")
    const relativeProbeRan = join(root, "relative-ran")
    const trustedProbe = join(root, "trusted-ran")
    await mkdir(workspace)
    await mkdir(trust)
    for (const tool of ["gdbus", "secret-tool"]) {
      await writeFile(join(workspace, tool), `#!/bin/sh\nprintf unexpected > '${relativeProbeRan}'\n`, { mode: 0o700 })
    }
    await writeFile(join(trust, "secret-tool"), "#!/bin/sh\nexit 1\n", { mode: 0o700 })
    try {
      for (const available of [true, false]) {
        await writeFile(
          join(trust, "gdbus"),
          [
            "#!/bin/sh",
            `printf '%s:%s:%s' "$PWD" "\${KILO_BROWSER_BROKER_TOKEN-unset}" "$*" > '${trustedProbe}'`,
            available ? `printf "(objectpath '/org/freedesktop/secrets/collection/login',)\\n"` : "exit 1",
            "",
          ].join("\n"),
          { mode: 0o700 },
        )
        const child = serve(workspace, {
          PATH: `.:${workspace}:${trust}:/usr/bin:/bin`,
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic",
          // Contradictory inherited selectors must not choose a protocol; the managed store is already chosen.
          KILO_CLI_TOKEN_ISSUER: "legacy",
          KILO_CLI_MANAGED_ACCOUNT_WIRE: "0",
          KILO_BROWSER_BROKER_TOKEN: "synthetic-marker",
          KILO_SERVER_PASSWORD: password,
        })
        try {
          const base = await listening(child.stdout)
          const reply = await request(base, workspace, "/kilo/auth-status", "GET", undefined, basic(password))
          expect(reply.status).toBe(200)
          // Both a usable Secret Service and its absence take the managed store; absence uses the file backend.
          expect(await reply.json()).toMatchObject({
            authenticated: false,
            uts: { state: "signed_out" },
          })
          expect(await Bun.file(relativeProbeRan).exists()).toBe(false)
          expect(await readFile(trustedProbe, "utf8")).toMatch(/^\/:unset:.*Secret.Service.ReadAlias default$/)
          expect(await Bun.file(join(workspace, "data", "kilo-uts", "development.keyring.sqlite")).exists()).toBe(true)
        } finally {
          child.kill()
          await child.exited
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  20_000,
)

linux("managed serve refuses account routes without a configured password", passwordless, 20_000)

async function passwordless() {
  for (const configured of [undefined, ""] as const) {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-passwordless-"))
    const child = serve(root, {
      KILO_CLI_TOKEN_ISSUER: "legacy",
      ...(configured !== undefined && { KILO_SERVER_PASSWORD: configured }),
    })
    try {
      const base = await listening(child.stdout)
      const auth = configured === undefined ? undefined : basic("")
      for (const [path, method, payload] of [
        ["/kilo/auth-status", "GET"],
        ["/kilo/profile", "GET"],
        [organization, "POST", { organizationId: randomUUID() }],
        ["/provider/kilo/oauth/authorize", "POST", { method: 1 }],
        ["/provider/kilo/oauth/callback", "POST", { method: 0 }],
        ["/provider/kilo/oauth", "DELETE"],
        ["/auth/kilo", "DELETE"],
      ] as const) {
        const denied = await request(base, root, path, method, payload, auth)
        expect(denied.status, path).toBe(401)
        expect(denied.headers.get("www-authenticate"), path).toBe('Basic realm="Secure Area"')
        if (path === "/kilo/profile" || path === organization)
          expect(await denied.json(), path).toEqual({ _tag: "Unauthorized" })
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

linux("serve is managed for every host and ignores inherited selectors", hostCompatibility, 60_000)

async function hostCompatibility() {
  let calls = 0
  using cloud = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      calls++
      return new Response(null, { status: 418 })
    },
  })
  const inherited: Record<string, string>[] = [
    {},
    { KILO_CLI_TOKEN_ISSUER: "legacy", KILO_CLI_MANAGED_ACCOUNT_WIRE: "1" },
    { KILO_CLI_TOKEN_ISSUER: "uts" },
  ]
  for (const selectors of inherited) {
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
      child = serve(root, { ...selectors, KILO_SERVER_PASSWORD: password, KILO_API_URL: cloud.url.origin })
      const base = await listening(child.stdout)
      expect((await request(base, root, "/kilo/auth-status")).status, "unauthenticated").toBe(401)
      const status = await request(base, root, "/kilo/auth-status?refresh=true", "GET", undefined, basic(password))
      expect(status.status).toBe(200)
      expect(await status.json()).toEqual({
        authenticated: false,
        legacyAccount: true,
        uts: { state: "signed_out", version: null },
      })
      expect((await request(base, root, "/kilo/profile?refresh=true", "GET", undefined, basic(password))).status).toBe(401)
      const callback = await request(
        base,
        root,
        "/provider/kilo/oauth/callback",
        "POST",
        { method: 0 },
        basic(password),
      )
      expect(callback.status).toBe(400)
      expect(await callback.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
      const doc = await request(base, root, "/doc", "GET", undefined, basic(password))
      expect(doc.status).toBe(200)
      expect((await doc.json())?.paths).toHaveProperty(["/provider/kilo/oauth", "delete"])
      // Detect presence without migrating or sending the old token.
      expect(await Bun.file(auth).exists()).toBe(false)
      expect(await Bun.file(utsStore).exists()).toBe(true)
      expect(calls).toBe(0)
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
          legacyAccount: false,
          uts: { state: "signed_out", version: null },
        })
      } finally {
        child?.kill()
        await child?.exited
        await rm(root, { recursive: true, force: true })
      }
    }
  },
  60_000,
)

linux(
  "serve-named values and trailing positionals do not start serve under uts",
  async () => {
    for (const args of [
      ["--log-level", "serve"],
      ["--log-level=serve"],
      ["account", "status", "serve"],
      ["--print-logs", "foo", "serve"],
      ["--print-logs", "account", "status"],
      ["--pure", "account", "status"],
    ]) {
      const root = await mkdtemp(join(tmpdir(), "kilo-uts-serve-value-"))
      try {
        const child = cli(root, args, { KILO_CLI_TOKEN_ISSUER: "uts" })
        const [exit, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])
        expect(exit, args.join(" ")).toBe(1)
        expect(stdout, args.join(" ")).not.toContain("listening on")
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  },
  20_000,
)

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
  let catalogRequests = 0
  using gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== "/api/v1/embedding-models") return new Response(null, { status: 404 })
      catalogRequests++
      return Response.json({ defaultModel: "", models: [], aliases: {} })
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
      KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", gateway.url).href,
      KILO_API_KEY: "test-env-canary",
      KILO_ORG_ID: "test-org-canary",
      KILO_CLI_TOKEN_ISSUER: "uts",
      KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
      KILO_SERVER_PASSWORD: password,
    })
    const base = await listening(child.stdout)
    expect((await request(base, root, "/kilo/auth-status")).status).toBe(401)
    expect((await request(base, root, "/kilo/auth-status", "GET", undefined, basic("wrong"))).status).toBe(401)
    const authenticated = (path: string, method = "GET", payload?: object) =>
      request(base, root, path, method, payload, basic(password))
    const status = await authenticated("/kilo/auth-status")
    expect(await status.json()).toEqual({
      authenticated: false,
      legacyAccount: true,
      uts: { state: "signed_out", version: null },
    })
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
      ["/kilo/modes", "GET"],
      ["/indexing/models", "GET"],
      ["/kilo/notifications", "GET"],
    ] as const) {
      const response = await authenticated(path, method, payload)
      expect(response.status, path).toBe(403)
      expect(await response.json()).toEqual({ error: "not_available_in_this_mode" })
    }
    // Non-Kilo provider usage is not fenced: Kilo credentials stay hidden from the usage
    // service in managed mode, so it answers without any legacy Kilo call (asserted below).
    const usage = await authenticated("/kilocode/provider-usage")
    expect(usage.status, "provider-usage").toBe(200)
    const usageBody = await usage.json()
    expect(Array.isArray(usageBody.items)).toBe(true)
    expect(usageBody.items.some((item: { id: string }) => item.id.startsWith("kilo-managed:"))).toBe(false)
    expect((await authenticated("/kilocode/provider-usage/refresh", "POST")).status).toBe(200)
    // The managed catalogs are real UTS receivers now: signed out they are unauthorized, not refused.
    expect((await authenticated("/kilo/cloud-sessions")).status).toBe(401)
    expect((await authenticated("/kilo/models/images")).status).toBe(401)
    expect((await authenticated("/kilo/models/transcriptions")).status).toBe(401)
    expect(
      (await authenticated("/kilo/audio/transcriptions", "POST", { model: "test", input_audio: { data: "", format: "wav" } }))
        .status,
    ).toBe(401)
    const cancel = await authenticated("/provider/kilo/oauth", "DELETE")
    expect(cancel.status).toBe(409)
    expect(await cancel.json()).toEqual({ error: "invalid_request" })
    expect(await (await authenticated("/auth/kilo", "DELETE")).json()).toBe(true)
    expect(await (await authenticated("/config")).text()).not.toMatch(/test-(config|indexing)-canary/)
    const overlay = await authenticated("/config/overlay?scope=global")
    expect(overlay.status).toBe(200)
    expect(await overlay.text()).not.toMatch(/test-(config|indexing)-canary/)
    expect(JSON.parse(await readFile(auth, "utf8"))).toEqual(persisted)
    await writeFile(auth, "null")
    const statusWithNull = await authenticated("/kilo/auth-status")
    expect(statusWithNull.status).toBe(200)
    expect(await statusWithNull.json()).toEqual({
      authenticated: false,
      legacyAccount: false,
      uts: { state: "signed_out", version: null },
    })
    expect(legacyRequests).toBe(0)
    expect(catalogRequests).toBe(0)
  } finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}

test.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "organization selection validates UUIDs and requires a local HTTP peer",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-http-organization-"))
    // `kilo serve --port 0` tries 4096 first, not an ephemeral port.
    const socket = Bun.listen({ hostname: "0.0.0.0", port: 0, socket: { data() {} } })
    const port = String(socket.port)
    socket.stop(true)
    const child = cli(root, ["serve", "--hostname", "0.0.0.0", "--port", port], { KILO_SERVER_PASSWORD: password })
    try {
      const base = await listening(child.stdout)
      const own = new URL(base)
      expect(own.port).toBe(port)
      const auth = basic(password)
      const selection = { organizationId: randomUUID() }
      const malformed = await request(base, root, organization, "POST", { organizationId: "test-org" }, auth)
      expect(malformed.status, await malformed.text()).toBe(400)
      const signedOut = await request(base, root, organization, "POST", selection, auth)
      expect(signedOut.status).toBe(401)
      expect(signedOut.headers.get("www-authenticate")).toBeNull()
      const start = "/kilo/organization/start?scope=policy"
      const complete = "/kilo/organization/complete?scope=policy"
      const stepped = [
        [start, "POST", selection],
        [complete, "POST", { attemptID: "missing" }],
        [organization, "DELETE", undefined],
      ] as const
      expect((await request(base, root, start, "POST", { organizationId: "test-org" }, auth)).status).toBe(400)
      expect((await request(base, root, start, "POST", selection, auth)).status).toBe(401)
      const unknown = await request(base, root, complete, "POST", { attemptID: "missing" }, auth)
      expect(unknown.status).toBe(409)
      expect(await unknown.json()).toMatchObject({ error: "invalid_request" })
      const idle = await request(base, root, organization, "DELETE", undefined, auth)
      expect(idle.status).toBe(200)
      expect(await idle.json()).toBe(false)
      // Without scope=policy the routes refuse as unavailable in this mode.
      for (const [path, method, payload] of stepped) {
        const unscoped = await request(base, root, path.replace("?scope=policy", ""), method, payload, auth)
        expect(unscoped.status, path).toBe(403)
      }
      const forwarded = {
        forwarded: `for=127.0.0.1;host="${own.host}";proto=http`,
        "x-forwarded-for": "127.0.0.1",
        "x-forwarded-host": own.host,
        "x-forwarded-proto": "http",
      }
      const forged = await request(base, root, organization, "POST", selection, auth, {
        ...forwarded,
        origin: "http://other.invalid",
      })
      expect(forged.status).toBe(403)
      for (const [path, method, payload] of stepped) {
        const refused = await request(base, root, path, method, payload, auth, {
          ...forwarded,
          origin: "http://other.invalid",
        })
        expect(refused.status, path).toBe(403)
      }
      const address = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === "IPv4" && !entry.internal)
      if (address) {
        const foreign = await request(`http://${address.address}:${port}`, root, organization, "POST", selection, auth, {
          ...forwarded,
          host: own.host,
          origin: base,
        })
        expect(foreign.status).toBe(403)
      }
    } finally {
      child.kill()
      await child.exited
      await rm(root, { recursive: true, force: true })
    }
  },
  15_000,
)

test.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "managed audio transcription signs Gateway requests with the UTS account",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-http-transcription-"))
    const dir =
      process.platform === "darwin"
        ? join(root, "Library", "Application Support", "kilo-uts")
        : join(root, "data", "kilo-uts")
    const sub = "transcription-fixture"
    const sid = randomUUID()
    const refresh =
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url")
    const profileScope = "kilo-api:profile.read"
    const gatewayScope = "kilo-gateway:inference"
    let refuse = true
    let reject = false
    const issued = new Set<string>()
    let forwarded:
      | { auth: string | null; org: string | null; feature: string | null; body: unknown }
      | undefined
    using gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const { origin, pathname } = new URL(req.url)
        const claims = {
          iss: origin,
          env: "development",
          sub,
          sid,
          client_id: "kilo-cli",
          exp: Math.floor(Date.now() / 1000) + 600,
        }
        switch (pathname) {
          case "/introspect": {
            const form = await req.formData()
            return Response.json(
              form.get("token") === refresh
                ? { ...claims, active: true, token_type: "refresh_token", scope: `${profileScope} ${gatewayScope}` }
                : { active: false },
            )
          }
          case "/token": {
            const form = await req.formData()
            const scope = form.get("scope")
            const audience = scope === profileScope ? "kilo-api" : scope === gatewayScope ? "kilo-gateway" : undefined
            if (
              !audience ||
              form.get("resource") !== `urn:kilo:service:${audience}` ||
              form.get("refresh_token") !== refresh
            )
              return Response.json({ error: "invalid_target" }, { status: 400 })
            if (scope === gatewayScope && refuse) return Response.json({ error: "invalid_scope" }, { status: 400 })
            const access =
              "eyJ9." +
              Buffer.from(JSON.stringify({ ...claims, aud: audience, scope })).toString("base64url") +
              ".c2ln"
            if (scope === gatewayScope) issued.add(`Bearer ${access}`)
            const token = { access_token: access, scope, expires_in: 600, token_type: "Bearer" }
            return Response.json({ ...token, issued_tokens: [{ ...token, audience }] })
          }
          case "/api/profile":
            return Response.json({ user: { id: sub, email: `${sub}@example.invalid`, name: null } })
          case "/api/v1/audio/transcriptions": {
            forwarded = {
              auth: req.headers.get("authorization"),
              org: req.headers.get("x-kilocode-organizationid"),
              feature: req.headers.get("x-kilocode-feature"),
              body: await req.json(),
            }
            if (!issued.has(forwarded.auth ?? "")) return new Response(null, { status: 401 })
            if (reject) return Response.json({ error: "model_not_found" }, { status: 400 })
            return Response.json({ text: "dictated prompt", usage: { total_tokens: 3 } })
          }
          default:
            return new Response(null, { status: 404 })
        }
      },
    })
    let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
    try {
      await withAccountStore(
        dir,
        "development",
        async (store) => {
          store.verify(sub)
          await store.write({ phase: "active", grant: { sub, sid, key, refresh } })
        },
        undefined,
        async () => ({ name: "file", factory: fileCredentials(dir) }),
      )
      child = serve(root, {
        KILO_SERVER_PASSWORD: password,
        KILO_CLI_UTS_DEV_ISSUER: gateway.url.origin,
        KILO_CLI_UTS_DEV_PROFILE: gateway.url.origin + "/api/profile",
        KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", gateway.url).href,
        KILOCODE_FEATURE: "jetbrains-plugin",
      })
      const base = await listening(child.stdout)
      const transcribe = (payload: object) =>
        request(base, root, "/kilo/audio/transcriptions", "POST", payload, basic(password))
      const payload = {
        model: "speech/model",
        input_audio: { data: Buffer.from("fixture audio").toString("base64"), format: "wav" },
        prompt: "Kilo prompt",
        language: "en",
      }
      const refused = await transcribe(payload)
      expect(refused.status).toBe(401)
      expect(forwarded).toBeUndefined()
      refuse = false
      expect((await transcribe(payload)).status).toBe(401)
      expect((await request(base, root, "/kilo/auth-status?refresh=true", "GET", undefined, basic(password))).status).toBe(200)
      const ok = await transcribe(payload)
      expect(ok.status).toBe(200)
      expect(await ok.json()).toEqual({ text: "dictated prompt", usage: { total_tokens: 3 } })
      expect(forwarded?.auth).toMatch(/^Bearer eyJ/)
      expect(issued.has(forwarded?.auth ?? "")).toBe(true)
      expect(forwarded?.org).toBeNull()
      expect(forwarded?.feature).toBe("jetbrains-plugin")
      expect(forwarded?.body).toEqual(payload)
      reject = true
      const rejected = await transcribe(payload)
      expect(rejected.status).toBe(400)
      expect(await rejected.json()).toEqual({ error: "model_not_found" })
    } finally {
      child?.kill()
      await child?.exited
      await rm(root, { recursive: true, force: true })
    }
  },
  20_000,
)

linux(
  "managed logout reports local reset to the host when no credential is available",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-http-reset-"))
    const dir = join(root, "data", "kilo-uts")
    let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
    try {
      await writeFile(join(root, "gdbus"), "#!/bin/sh\nprintf '(@ao [], @ao [])\\n'\n", { mode: 0o700 })
      await withAccountStore(
        dir,
        "development",
        (store) => store.write({ phase: "enrolling", key: "fixture-key" }),
        () => ({
          async read() {
            return undefined
          },
          async write() {},
          async clear() {
            return false
          },
        }),
        async () => ({
          name: "file" as const,
          factory: () => ({
            async read() {
              return undefined
            },
            async write() {},
            async clear() {
              return false
            },
          }),
        }),
      )
      child = serve(root, {
        PATH: root + ":" + process.env.PATH,
        KILO_CLI_TOKEN_ISSUER: "uts",
        KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
        KILO_SERVER_PASSWORD: password,
      })
      const base = await listening(child.stdout)
      const host = (path: string, method?: string) => request(base, root, path, method, undefined, basic(password))
      const before = await (await host("/kilo/auth-status")).json()
      expect(before.uts).toEqual({ state: "failed", reason: "store_inconsistent" })
      const reset = await host("/auth/kilo", "DELETE")
      expect(reset.status).toBe(200)
      expect(await reset.json()).toBe("local_reset")
      expect(await (await host("/auth/kilo", "DELETE")).json()).toBe(true)
      const after = await (await host("/kilo/auth-status")).json()
      expect(after.uts).toEqual({ state: "signed_out", version: null })
    } finally {
      child?.kill()
      await child?.exited
      await rm(root, { recursive: true, force: true })
    }
  },
  15_000,
)

linux("cloud session HTTP reads and import use only the managed session grant", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-cloud-session-http-"))
  const dir = join(root, "data", "kilo-uts")
  const sid = randomUUID()
  const sub = "cloud-session-fixture"
  const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url")
  const profileScope = "kilo-api:profile.read"
  const sessionScope = "kilo-api:cloud-agent.sessions.read"
  const org = randomUUID()
  const policySid = randomUUID()
  const policyRefresh = "kilo_rt_" + Buffer.from(policySid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  const holding = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let holdNextList = false
  const id = "ses_abcdef012345GHIJKLMNOPQ"
  const cursor = "2026-01-01T00:00:00.000Z"
  const reads: Array<{ procedure: string; input: unknown }> = []
  let mode: "valid" | "malformed" | "missing" | "large" | "denied" | "untitled" = "valid"
  let sessionMint = 0
  let consent = true
  const allowed = new Map<string, string | undefined>()
  const transcript = {
    info: { id, title: "Managed fixture", slug: "managed-fixture", version: "1", time: { created: 1, updated: 2 } },
    messages: [{
      info: {
        id: "msg_fixture", sessionID: id, role: "user", time: { created: 1 },
        agent: "code", model: { providerID: "kilo", modelID: "fixture" },
      },
      parts: [{ id: "prt_fixture", sessionID: id, messageID: "msg_fixture", type: "text", text: "Managed message" }],
    }],
  }
  using receiver = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const binding = {
        iss: url.origin, env: "development", sub, sid, client_id: "kilo-cli",
        exp: Math.floor(Date.now() / 1000) + 600,
      }
      switch (url.pathname) {
        case "/introspect":
          return Response.json({ ...binding, active: true, token_type: "refresh_token", scope: `${profileScope} ${sessionScope}` })
        case "/token": {
          const form = await req.formData()
          const scope = form.get("scope")
          const credential = form.get("refresh_token")
          const dedicated = credential === policyRefresh && scope === sessionScope
          if (
            (!dedicated && credential !== refresh) || form.has("org") ||
            form.get("resource") !== "urn:kilo:service:kilo-api" || (scope !== profileScope && scope !== sessionScope)
          ) return Response.json({ error: "invalid_request" }, { status: 400 })
          if (scope === sessionScope) {
            sessionMint++
            if (!consent) return Response.json({ error: "invalid_scope" }, { status: 400 })
          }
          const aud = "kilo-api"
          const claims = { ...binding, aud, scope, ...(dedicated && { sid: policySid, org }) }
          const access_token = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
          if (scope === sessionScope) allowed.set(`Bearer ${access_token}`, dedicated ? org : undefined)
          const token = { access_token, expires_in: 600, token_type: "Bearer", scope }
          return Response.json({ ...token, issued_tokens: [{ ...token, audience: aud }] })
        }
        case "/api/profile":
          return Response.json({ user: { id: sub, email: `${sub}@example.invalid`, name: null } })
        default: {
          const bearer = req.headers.get("authorization") ?? ""
          if (!allowed.has(bearer) || req.headers.has("x-kilocode-organizationid"))
            return new Response(null, { status: 403 })
          const procedure = url.pathname.replace("/api/trpc/", "")
          reads.push({ procedure, input: JSON.parse(url.searchParams.get("input") ?? "null") })
          const result = (data: unknown) => Response.json({ result: { data } })
          if (mode === "denied") return Response.json({ error: { data: { httpStatus: 403 } } })
          if (procedure === "cliSessionsV2.list") {
            if (mode === "malformed") return Response.json({ result: {} })
            if (holdNextList) {
              holdNextList = false
              holding.resolve()
              await release.promise
            }
            const title = allowed.get(bearer) === org ? "Organization fixture" : "Managed fixture"
            return result({ cliSessions: [{ session_id: id, title, created_at: cursor, updated_at: cursor, version: 1 }], nextCursor: cursor })
          }
          if (procedure === "cliSessionsV2.getSessionMessages")
            return result(
              mode === "missing"
                ? { info: {}, messages: [] }
                : mode === "untitled"
                  ? { ...transcript, info: { id, time: { created: 7 } } }
                  : transcript,
            )
          if (procedure === "cliSessionsV2.getSessionDiff")
            return result(mode === "large" ? { kind: "too_large" } : {
              kind: "files", files: [{
                file: "restored.txt", additions: 1, deletions: 0,
                patch: "diff --git a/restored.txt b/restored.txt\nnew file mode 100644\n--- /dev/null\n+++ b/restored.txt\n@@ -0,0 +1 @@\n+restored content\n",
              }],
            })
          return new Response(null, { status: 404 })
        }
      }
    },
  })
  let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
  try {
    expect(Bun.spawnSync(["git", "init", "-q", root]).exitCode).toBe(0)
    await withAccountStore(dir, "development", async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant: { sub, sid, key, refresh } })
    }, undefined, async () => ({ name: "file", factory: fileCredentials(dir) }))
    child = serve(root, {
      KILO_SERVER_PASSWORD: password,
      KILO_CLI_UTS_DEV_ISSUER: receiver.url.origin,
      KILO_CLI_UTS_DEV_PROFILE: receiver.url.origin + "/api/profile",
      KILO_API_URL: receiver.url.origin,
      KILO_API_KEY: "legacy-canary-cloud-session",
      KILO_PLATFORM: "cli",
    })
    const base = await listening(child.stdout)
    const host = (path: string, method = "GET", payload?: object) => request(base, root, path, method, payload, basic(password))
    const importCloud = () => host("/kilo/cloud/session/import", "POST", { sessionId: id })
    consent = false
    const oldGrant = await host("/kilo/cloud-sessions")
    expect(oldGrant.status).toBe(409)
    expect(await oldGrant.json()).toMatchObject({ error: "reconnect_required" })
    expect(reads).toEqual([])
    consent = true
    expect((await host("/kilo/cloud-sessions")).status).toBe(409)
    expect(sessionMint).toBe(1)
    expect((await host("/kilo/auth-status?refresh=true")).status).toBe(200)
    const params = new URLSearchParams({ cursor, limit: "50", gitUrl: "https://example.invalid/repo.git" })
    const list = await host(`/kilo/cloud-sessions?${params}`)
    expect(list.status).toBe(200)
    expect(await list.json()).toMatchObject({ cliSessions: [{ session_id: id }], nextCursor: cursor })
    expect(reads).toEqual([{
      procedure: "cliSessionsV2.list", input: { cursor, limit: 50, gitUrl: "https://example.invalid/repo.git" },
    }])
    const preview = await host(`/kilo/cloud/session/${id}`)
    expect(preview.status).toBe(200)
    expect(await preview.json()).toEqual(transcript)
    mode = "untitled"
    const untitled = await host(`/kilo/cloud/session/${id}`)
    expect(untitled.status).toBe(200)
    expect(await untitled.json()).toMatchObject({ info: { id, title: "", time: { created: 7, updated: 7 } } })
    mode = "malformed"
    expect((await host("/kilo/cloud-sessions")).status).toBe(422)
    mode = "missing"
    expect((await host(`/kilo/cloud/session/${id}`)).status).toBe(404)
    mode = "large"
    expect((await importCloud()).status).toBe(422)
    mode = "denied"
    expect((await importCloud()).status).toBe(403)
    expect(await (await host("/session")).json()).toEqual([])
    expect(await Bun.file(join(root, "restored.txt")).exists()).toBe(false)
    mode = "valid"
    const imported = await importCloud()
    expect(imported.status, await imported.clone().text()).toBe(200)
    const session = await imported.json()
    expect(session).toMatchObject({ title: "Managed fixture" })
    expect(session.id).not.toBe(id)
    expect(await (await host(`/session/${session.id}`)).json()).toMatchObject({ id: session.id })
    const history = await (await host(`/session/${session.id}/message`)).json()
    expect(history).toMatchObject([{
      info: { sessionID: session.id, role: "user" },
      parts: [{ sessionID: session.id, type: "text", text: "Managed message" }],
    }])
    expect(history[0].info.id).not.toBe("msg_fixture")
    expect(history[0].parts[0].id).not.toBe("prt_fixture")
    expect(await readFile(join(root, "restored.txt"), "utf8")).toBe("restored content\n")
    expect(sessionMint).toBe(2)
    holdNextList = true
    const previousList = host("/kilo/cloud-sessions")
    await holding.promise
    await withAccountStore(dir, "development", async (store) => {
      store.verify(sub)
      await store.write({
        phase: "active",
        grant: { sub, sid, key, refresh },
        policy: { sub, sid: policySid, key, refresh: policyRefresh, org },
      })
    }, undefined, async () => ({ name: "file", factory: fileCredentials(dir) }))
    release.resolve()
    expect((await previousList).status).toBe(401)
    const organizationList = await host("/kilo/cloud-sessions")
    expect(organizationList.status).toBe(200)
    expect(await organizationList.json()).toMatchObject({ cliSessions: [{ title: "Organization fixture" }] })
    expect(sessionMint).toBe(3)
  } finally {
    release.resolve()
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)

linux("managed HTTP logout retires presence, which follows an external sign-in after revocation failed", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-http-presence-"))
  const dir = join(root, "data", "kilo-uts")
  const fixtureGrant = (sub: string) => {
    const sid = randomUUID()
    const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
    return { sub, sid, refresh }
  }
  const first = fixtureGrant("presence-fixture")
  const replacement = fixtureGrant("replacement-fixture")
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url")
  let current = first
  const profileScope = "kilo-api:profile.read"
  const eventScope = "event-service:events.subscribe"
  const hold = Promise.withResolvers<void>()
  const revoking = Promise.withResolvers<void>()
  const subscribed = Promise.withResolvers<unknown>()
  const resubscribed = Promise.withResolvers<unknown>()
  const closed = Promise.withResolvers<void>()
  let expectedBearer = ""
  let eventMints = 0
  let revokes = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const url = new URL(req.url)
      const binding = () => ({
        iss: url.origin, env: "development", sub: current.sub, sid: current.sid,
        client_id: "kilo-cli", exp: Math.floor(Date.now() / 1000) + 600,
      })
      switch (url.pathname) {
        case "/introspect": {
          const form = await req.formData()
          if (form.get("token") !== current.refresh) return Response.json({ active: false })
          return Response.json({ ...binding(), active: true, token_type: "refresh_token", scope: `${profileScope} ${eventScope}` })
        }
        case "/device_authorization":
          return Response.json({
            device_code: "presence_fixture_device", user_code: "BCDF-GHJK", verification_uri: url.origin + "/device",
            expires_in: 60, interval: 1,
          })
        case "/token": {
          const form = await req.formData()
          const scope = form.get("scope")
          const aud = scope === profileScope ? "kilo-api" : scope === eventScope ? "event-service" : undefined
          if (!aud || form.get("resource") !== `urn:kilo:service:${aud}`) return new Response(null, { status: 400 })
          const signIn = form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code"
          if (signIn) current = replacement
          else if (form.get("refresh_token") !== current.refresh) return Response.json({ error: "invalid_grant" }, { status: 400 })
          const access = "eyJ9." + Buffer.from(JSON.stringify({ ...binding(), aud, scope, jti: randomUUID() })).toString("base64url") + ".c2ln"
          if (aud === "event-service") {
            eventMints++
            // The real HTTP hop budgets are ten seconds each; these two healthy hops exceed ten seconds in sum.
            if (eventMints === 1) await Bun.sleep(5_250)
            expectedBearer = `Bearer ${access}`
          }
          const token = { access_token: access, scope, expires_in: 600, token_type: "Bearer" }
          return Response.json({
            ...token, issued_tokens: [{ ...token, audience: aud }],
            ...(signIn ? { refresh_token: current.refresh, refresh_token_expires_in: 3_600 } : {}),
          })
        }
        case "/api/profile": {
          const user = { id: current.sub, email: `${current.sub}@example.invalid`, name: null }
          if (url.searchParams.get("client_context") === "v1")
            return Response.json({
              user,
              organizations: [],
              hasPersonalAccount: true,
              clientContext: { status: "available", organizations: [], lockedOrganizationId: null },
            })
          return Response.json({ user })
        }
        case "/connect-ticket":
          if (!expectedBearer || req.headers.get("Authorization") !== expectedBearer) return new Response(null, { status: 403 })
          if (eventMints === 1) await Bun.sleep(5_250)
          return Response.json({ ticket: "fixture-ticket" })
        case "/connect":
          if (url.searchParams.get("ticket") === "fixture-ticket" && server.upgrade(req, { headers: { "Sec-WebSocket-Protocol": "kilo.events.v1" } })) return
          return new Response(null, { status: 403 })
        case "/revoke":
          if (++revokes > 1) return new Response(null, { status: 200 })
          revoking.resolve()
          await hold.promise
          return Response.json({ error: "invalid_grant" }, { status: 400 })
        default: return new Response(null, { status: 404 })
      }
    },
    websocket: {
      message(_ws, message) { (current === first ? subscribed : resubscribed).resolve(JSON.parse(String(message))) },
      close() { closed.resolve() },
    },
  })
  let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
  try {
    await withAccountStore(dir, "development", async (store) => {
      store.verify(first.sub)
      await store.write({ phase: "active", grant: { ...first, key } })
    }, undefined, async () => ({ name: "file", factory: fileCredentials(dir) }))
    const env = {
      KILO_SERVER_PASSWORD: password,
      KILO_CLI_UTS_DEV_ISSUER: server.url.origin,
      KILO_CLI_UTS_DEV_PROFILE: server.url.origin + "/api/profile",
      KILO_EVENT_SERVICE_URL: server.url.origin,
      KILO_PLATFORM: "cli",
    }
    child = serve(root, env)
    const base = await listening(child.stdout)
    const host = (path: string, method: string, payload?: object) => request(base, root, path, method, payload, basic(password))
    const viewer = { viewer: { id: randomUUID(), active: true }, attached: ["ses_a"], visible: ["ses_a"] }
    expect((await host("/session/viewed", "POST", viewer)).status).toBe(200)
    expect(await subscribed.promise).toEqual({ type: "context.subscribe", contexts: ["/presence/cli", "/presence/cli-session/ses_a"] })
    expect(eventMints).toBe(1)
    const logout = host("/auth/kilo", "DELETE")
    void logout.catch(() => {})
    await revoking.promise
    await closed.promise
    expect((await host("/session/viewed", "POST", viewer)).status).toBe(200)
    expect(eventMints).toBe(1)
    hold.resolve()
    const reply = await logout
    expect(reply.status).toBe(409)
    expect(await reply.json()).toEqual({ error: "revocation_pending" })
    const failedStatus = await host("/kilo/auth-status", "GET")
    expect(await failedStatus.json()).toMatchObject({ uts: { state: "failed", reason: "revocation_pending" } })

    expect(await cli(root, ["account", "logout"], env).exited).toBe(0)
    expect(await cli(root, ["account", "login", "--device"], env).exited).toBe(0)
    const nextViewer = { ...viewer, attached: ["ses_b"], visible: ["ses_b"] }
    expect((await host("/session/viewed", "POST", nextViewer)).status).toBe(200)
    expect(await resubscribed.promise).toEqual({ type: "context.subscribe", contexts: ["/presence/cli", "/presence/cli-session/ses_b"] })
    expect(eventMints).toBe(2)
    const replacementStatus = await host("/kilo/auth-status", "GET")
    expect(await replacementStatus.json()).toMatchObject({
      uts: { state: "signed_in", displayName: "replacement-fixture@example.invalid" },
    })
  } finally {
    hold.resolve()
    child?.kill()
    await child?.exited
    await server.stop(true)
    await rm(root, { recursive: true, force: true })
  }
}, 35_000)

// The source CLI uses file custody on macOS; do not enroll test credentials with a compiled CLI there.
const enroll = process.platform === "darwin" && !compiled ? test : linux

enroll("a legacy login does not block a fresh managed sign-in", () => enrollWithLegacy(false), 15_000)
enroll("a refused enrollment settles and permits reconnect on the same CLI server", () => enrollWithLegacy(true), 15_000)

async function enrollWithLegacy(reconnect: boolean) {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-reconnect-refusal-"))
  const sub = "reconnect-fixture"
  const sid = randomUUID()
  const scope = "kilo-api:profile.read"
  const verified = { id: randomUUID(), name: "Verified Organization", role: "member" }
  const stale = { id: randomUUID(), name: "Unverified Organization", role: "owner" }
  const context = {
    status: "available",
    lockedOrganizationId: null,
    organizations: [{ id: verified.id, managed: true }],
  }
  const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
  const issued = new Set<string>()
  const reads = new Set<string>()
  let enrollments = 0
  using issuer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { origin, pathname, search } = new URL(req.url)
      const claims = { iss: origin, env: "development", sub, sid, client_id: "kilo-cli", exp: Math.floor(Date.now() / 1000) + 600 }
      switch (pathname) {
        case "/device_authorization":
          if (++enrollments === 1) return Response.json({ error: "invalid_scope" }, { status: 400 })
          return Response.json({
            device_code: "reconnect_fixture_device",
            user_code: "BCDF-GHJK",
            verification_uri: origin + "/device",
            expires_in: 60,
            interval: 1,
          })
        case "/token": {
          const form = await req.formData()
          if (form.get("scope") !== scope || form.get("resource") !== "urn:kilo:service:kilo-api")
            return Response.json({ error: "invalid_target" }, { status: 400 })
          const exchange = form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code"
          const audience = "kilo-api"
          const access = "eyJ9." + Buffer.from(JSON.stringify({ ...claims, aud: audience, scope })).toString("base64url") + ".c2ln"
          issued.add(`Bearer ${access}`)
          const token = { access_token: access, scope, expires_in: 600, token_type: "Bearer" }
          return Response.json({
            ...token,
            issued_tokens: [{ ...token, audience }],
            ...(exchange ? { refresh_token: refresh, refresh_token_expires_in: 3_600 } : {}),
          })
        }
        case "/introspect":
          return Response.json({ ...claims, active: true, token_type: "refresh_token", scope })
        case "/api/profile":
        case "/api/profile/balance": {
          const bearer = req.headers.get("authorization")
          if (
            !bearer ||
            !issued.has(bearer) ||
            req.method !== "GET" ||
            (search && (pathname !== "/api/profile" || search !== "?client_context=v1")) ||
            req.headers.has("x-kilocode-organizationid")
          )
            return new Response(null, { status: 401 })
          reads.add(pathname + search)
          if (pathname === "/api/profile/balance") return Response.json({ balance: 1, isDepleted: false })
          return Response.json({
            user: { id: sub, email: `${sub}@example.invalid`, name: null },
            ...(search && { organizations: [verified, stale], hasPersonalAccount: true, clientContext: context }),
          })
        }
        default:
          return new Response(null, { status: 404 })
      }
    },
  })

  let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
  try {
    const data = join(root, "data", "kilo")
    const file = join(data, "auth.json")
    const auth = { ...persisted, another: { type: "api", key: "another-provider" } }
    await mkdir(data, { recursive: true })
    await writeFile(file, JSON.stringify(auth), { mode: 0o600 })
    child = serve(root, {
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(root, "no-secret-service")}`,
      KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
      KILO_SERVER_PASSWORD: password,
      KILO_CLI_UTS_DEV_ISSUER: issuer.url.origin,
      KILO_CLI_UTS_DEV_PROFILE: issuer.url.origin + "/api/profile",
    })
    const base = await listening(child.stdout)
    const host = (path: string, method: string, payload?: object) => request(base, root, path, method, payload, basic(password))
    expect(await (await host("/kilo/auth-status", "GET")).json()).toMatchObject({
      authenticated: false,
      legacyAccount: true,
      uts: { state: "signed_out" },
    })
    expect((await host("/kilo/profile", "GET")).status).toBe(401)
    const authorize = { method: 0, ...(reconnect && { reconnect: true }) }
    const refused = await host("/provider/kilo/oauth/authorize", "POST", authorize)
    expect(refused.status).toBe(400)
    expect(enrollments).toBe(1)
    const settled = await host("/kilo/auth-status", "GET")
    expect(await settled.json()).toMatchObject({
      uts: { state: "failed", reason: "unavailable", version: null },
    })
    expect(await Bun.file(file).json()).toEqual(auth)

    const retry = await host("/provider/kilo/oauth/authorize", "POST", authorize)
    expect(retry.status).toBe(200)
    const { attemptID } = await retry.json()
    const callback = await host("/provider/kilo/oauth/callback", "POST", { method: 0, attemptID })
    expect(callback.status).toBe(200)
    const completed = await callback.json()
    if (reconnect) {
      expect(completed).toMatchObject({ confirmationRequired: true })
      expect((await host("/provider/kilo/oauth/confirm", "POST", { attemptID })).status).toBe(200)
    } else {
      expect(completed).toBe(true)
    }
    expect(await Bun.file(file).json()).toEqual({ another: auth.another })
    // A co-running pre-7.9 editor writing a legacy Kilo row to auth.json after enrollment must not have its
    // credential wiped on background managed-account refreshes, and managed serve must still ignore it.
    const coRunning = { ...persisted, another: auth.another }
    await writeFile(file, JSON.stringify(coRunning), { mode: 0o600 })
    const status = await host("/kilo/auth-status?refresh=true", "GET")
    expect(status.status).toBe(200)
    const body = await status.json()
    expect(body).toMatchObject({
      authenticated: true,
      type: "oauth",
      legacyAccount: true,
      uts: { state: "signed_in", displayName: `${sub}@example.invalid`, version: expect.any(String) },
    })
    expect(await Bun.file(file).json()).toEqual(coRunning)
    const plain = await host("/kilo/profile", "GET")
    expect(plain.status).toBe(200)
    const personal = await plain.json()
    expect(personal.currentOrgId).toBeNull()
    expect(personal).not.toHaveProperty("policyOrganization")
    expect(personal.profile).not.toHaveProperty("organizations")
    const legacy = await host("/kilo/organization", "POST", { organizationId: verified.id })
    expect(legacy.status).toBe(403)
    expect(await legacy.json()).toMatchObject({ error: "not_available_in_this_mode" })
    const profile = await host("/kilo/profile?refresh=true&scope=policy", "GET")
    expect(profile.status).toBe(200)
    const projection = await profile.json()
    expect(projection).toMatchObject({
      profile: { email: `${sub}@example.invalid`, hasPersonalAccount: true },
      balance: { balance: 1 },
      currentOrgId: null,
      policyOrganization: true,
      accountVersion: body.uts.version,
      clientContext: { ...context, hasPersonalAccount: true },
    })
    expect(projection.profile.organizations).toEqual([verified])
    expect(await Bun.file(file).json()).toEqual(coRunning)
    expect(body).not.toHaveProperty("clientContext")
    expect(body).not.toHaveProperty("policyOrganization")
    expect(body).not.toHaveProperty("workDenied")
    expect(projection).not.toHaveProperty("workDenied")
    const denied = await host(organization, "POST", { organizationId: stale.id })
    expect(denied.status).toBe(409)
    expect(await denied.json()).toMatchObject({ reason: "organization_unknown" })
    expect(reads).toEqual(new Set(["/api/profile", "/api/profile/balance", "/api/profile?client_context=v1"]))
    const response = JSON.stringify([body, projection])
    expect(response).not.toContain(refresh)
    expect(response).not.toContain(persisted.kilo.key)
    for (const bearer of issued) expect(response).not.toContain(bearer.slice("Bearer ".length))

    expect(enrollments).toBe(2)
  } finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}

linux(
  "managed oauth refuses a peer whose Host cannot cancel or confirm",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-oauth-peer-"))
    let child: ReturnType<typeof serve> | undefined
    try {
      child = serve(root, {
        KILO_API_URL: "http://127.0.0.1:1",
        KILO_CLI_TOKEN_ISSUER: "uts",
        KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
        KILO_SERVER_PASSWORD: password,
      })
      const base = await listening(child.stdout)
      // A forwarded 127.0.0.1:<localPort> reaches the server with a Host the socket cannot match.
      const forged = { host: "127.0.0.1:1" }
      const authorize = await request(
        base,
        root,
        "/provider/kilo/oauth/authorize",
        "POST",
        { method: 0 },
        basic(password),
        forged,
      )
      expect(authorize.status).toBe(400)
      expect(await authorize.json()).toEqual({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } })
      const callback = await request(
        base,
        root,
        "/provider/kilo/oauth/callback",
        "POST",
        { method: 0, attemptID: "fixture" },
        basic(password),
        forged,
      )
      expect(callback.status).toBe(400)
      expect(await callback.json()).toEqual({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } })
      // A real loopback peer is not refused by the peer check: validation runs and reports the body.
      const loopback = await request(
        base,
        root,
        "/provider/kilo/oauth/authorize",
        "POST",
        { method: 1 },
        basic(password),
      )
      expect(loopback.status).toBe(400)
      expect(await loopback.json()).toEqual({ name: "BadRequest", data: { reason: "invalid_request" } })
    } finally {
      child?.kill()
      await child?.exited
      await rm(root, { recursive: true, force: true })
    }
  },
  20_000,
)
