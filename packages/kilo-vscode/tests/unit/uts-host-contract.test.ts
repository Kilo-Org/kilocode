import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { createKiloClient } from "@kilocode/sdk/v2/client"
import { handleLogin, handleLogout, type AuthContext } from "../../src/kilo-provider/handlers/auth"

const CREDENTIAL_NAME = /^(access_?token|refresh_?token|authorization|bearer|secret|credential)$/i
const CREDENTIAL_VALUE = /^(ey[A-Za-z0-9_-]{10,}\.|Bearer\s|kilo_pat_|sk-)/

/** Synthetic credentials, built at runtime so no credential-shaped literal sits in the file. */
const CLI_CREDENTIALS = {
  access_token: ["ey" + "JhbGciOiJIUzI1NiJ9", "synthetic", "access"].join("."),
  refresh_token: "kilo_pat_" + "synthetic_refresh",
}

type Recorded = { method: string; pathname: string; query: URLSearchParams; body: unknown }

/** A stand-in CLI HTTP surface: the same routes the SDK client calls, with recorded requests. */
function standin(options: { callbackStatus?: number; credentials?: boolean }) {
  const requests: Recorded[] = []
  const authorize = {
    attemptID: "attempt-1",
    url: "https://example.test/device",
    instructions: "Open URL and enter code: ABCD-1234",
    ...(options.credentials ? CLI_CREDENTIALS : {}),
  }
  const callback = options.credentials ? { ...CLI_CREDENTIALS } : true
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      let body: unknown
      if (request.method === "POST") body = await request.json().catch(() => undefined)
      requests.push({ method: request.method, pathname: url.pathname, query: url.searchParams, body })
      if (url.pathname === "/provider/kilo/oauth/authorize") return Response.json(authorize)
      if (url.pathname === "/provider/kilo/oauth/callback") {
        if (options.callbackStatus !== undefined)
          return Response.json({ error: "refused" }, { status: options.callbackStatus })
        return Response.json(callback)
      }
      if (url.pathname === "/kilo/profile")
        return Response.json({ profile: { email: "user@example.test", name: "User" }, balance: null, kiloPass: null })
      if (url.pathname === "/kilo/auth-status")
        return Response.json({ authenticated: false, uts: { state: "signed_out", version: null } })
      if (url.pathname === "/auth/kilo" && request.method === "DELETE") return Response.json(true)
      return new Response(null, { status: 404 })
    },
  })
  return { server, requests, authorize, callback }
}

function context(client: AuthContext["client"]) {
  const posted: unknown[] = []
  const disposed: string[] = []
  const ctx: AuthContext = {
    client,
    postMessage: (message) => posted.push(message),
    getWorkspaceDirectory: () => "/workspace",
    disposeGlobal: async () => {
      disposed.push("global")
    },
    invalidateProviderUsage: () => undefined,
    invalidateProviders: () => undefined,
    fetchAndSendProviders: async () => undefined,
    fetchAndSendAgents: async () => undefined,
    fetchAndSendSpeechToTextModels: async () => undefined,
  }
  return { ctx, posted, disposed }
}

function client(baseUrl: string) {
  return createKiloClient({ baseUrl })
}

describe("VS Code account sign-in stays on the CLI contract", () => {
  test("login authorises and completes through the real SDK against the CLI routes", async () => {
    const site = standin({})
    try {
      const { ctx, posted, disposed } = context(client(site.server.url.origin))

      await handleLogin(ctx, 1, () => 1)

      expect(site.requests.map((request) => `${request.method} ${request.pathname}`)).toEqual([
        "POST /provider/kilo/oauth/authorize",
        "POST /provider/kilo/oauth/callback",
        "GET /kilo/profile",
      ])
      for (const request of site.requests.slice(0, 2)) {
        expect(request.query.get("directory")).toBe("/workspace")
        expect(request.body).toMatchObject({ method: 0 })
      }
      expect(disposed).toEqual(["global"])
      expect(posted[0]).toMatchObject({
        type: "deviceAuthStarted",
        code: "ABCD-1234",
        verificationUrl: "https://example.test/device",
      })
      expect(posted.some((message) => isType(message, "profileData"))).toBe(true)
      expect(posted.at(-1)).toEqual({ type: "deviceAuthComplete" })
    } finally {
      site.server.stop(true)
    }
  })

  test("a non-2xx callback throws through the SDK and leaves only a visible refusal", async () => {
    const site = standin({ callbackStatus: 500 })
    try {
      const { ctx, posted } = context(client(site.server.url.origin))

      await handleLogin(ctx, 1, () => 1)

      expect(site.requests.filter((request) => request.pathname.endsWith("/oauth/authorize"))).toHaveLength(1)
      expect(site.requests.some((request) => request.pathname === "/kilo/profile")).toBe(false)
      expect(posted.some((message) => isType(message, "deviceAuthFailed"))).toBe(true)
      expect(posted.some((message) => isType(message, "deviceAuthComplete"))).toBe(false)
      expect(posted.some((message) => isType(message, "profileData"))).toBe(false)
    } finally {
      site.server.stop(true)
    }
  })

  test("a credential-bearing CLI response completes without a credential in the posted payload", async () => {
    const site = standin({ credentials: true })
    try {
      const { ctx, posted } = context(client(site.server.url.origin))

      await handleLogin(ctx, 1, () => 1)

      // The run completed, so the handler read past the authorize and callback results.
      expect(posted.at(-1)).toEqual({ type: "deviceAuthComplete" })

      const payload = JSON.stringify(posted)
      for (const value of Object.values(CLI_CREDENTIALS)) expect(payload.includes(value)).toBe(false)

      // Load-bearing control: the raw CLI responses carried both values, and the scanner finds them.
      const raw = JSON.stringify([site.authorize, site.callback])
      for (const value of Object.values(CLI_CREDENTIALS)) expect(raw.includes(value)).toBe(true)
    } finally {
      site.server.stop(true)
    }
  })

  test("logout removes the exact CLI credential route and clears the webview profile", async () => {
    const site = standin({})
    try {
      const { ctx, posted } = context(client(site.server.url.origin))

      await handleLogout(ctx)

      expect(site.requests.map((request) => `${request.method} ${request.pathname}`)).toEqual([
        "DELETE /auth/kilo",
        "GET /kilo/auth-status",
      ])
      expect(posted).toContainEqual({ type: "profileData", data: null })
      expect(posted.some((message) => isType(message, "error"))).toBe(false)
    } finally {
      site.server.stop(true)
    }
  })
})

function isType(message: unknown, type: string): boolean {
  return typeof message === "object" && message !== null && "type" in message && message.type === type
}

describe("the VS Code backend selects the account issuer", () => {
  for (const mode of ["linux", "macos", "windows"]) {
    test.skipIf(process.platform !== "linux")(
      `the ${mode} launcher passes no inherited account selector`,
      () => {
        const child = Bun.spawnSync(
          [
            process.execPath,
            "--preload",
            fileURLToPath(new URL("../setup/vscode-mock.ts", import.meta.url)),
            fileURLToPath(new URL("../fixtures/uts-host-spawn.ts", import.meta.url)),
            mode,
          ],
          { stdout: "pipe", stderr: "pipe", timeout: 4_000 },
        )
        expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
      },
    )
  }
})
