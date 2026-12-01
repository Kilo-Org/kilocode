import { describe, expect, mock, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as vscode from "vscode"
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

  test("logout removes the CLI credential through the same store", async () => {
    const site = standin({})
    try {
      const calls: string[] = []
      const real = client(site.server.url.origin)
      const { ctx } = context(real)
      const auth = real.auth as { remove: (input: unknown, options?: unknown) => Promise<unknown> }
      const remove = auth.remove.bind(auth)
      auth.remove = async (input, options) => {
        calls.push("auth.remove")
        return remove(input, options)
      }

      await handleLogout(ctx)

      expect(calls).toEqual(["auth.remove"])
      expect(site.requests.some((request) => request.pathname.startsWith("/auth/"))).toBe(true)
    } finally {
      site.server.stop(true)
    }
  })
})

function isType(message: unknown, type: string): boolean {
  return typeof message === "object" && message !== null && "type" in message && message.type === type
}

describe("the managed CLI spawn passes the operator selector to the real child", () => {
  test("the spawned process environment carries KILO_CLI_TOKEN_ISSUER", async () => {
    const root = mkdtempSync(join(tmpdir(), "uts-spawn-"))
    mkdirSync(join(root, "bin"), { recursive: true })
    const cli = join(root, "bin", "kilo")
    writeFileSync(
      cli,
      [
        "#!/bin/sh",
        `env > "${join(root, "child.env")}"`,
        'echo "kilo server listening on http://127.0.0.1:43210"',
        "exec sleep 30",
        "",
      ].join("\n"),
    )
    chmodSync(cli, 0o755)

    const folders = Object.getOwnPropertyDescriptor(vscode.workspace, "workspaceFolders")
    Object.defineProperty(vscode.workspace, "workspaceFolders", {
      configurable: true,
      value: [{ uri: { fsPath: root } }],
    })
    const previous = process.env.KILO_CLI_TOKEN_ISSUER
    process.env.KILO_CLI_TOKEN_ISSUER = "uts"
    // The shared unit mock is an immutable module namespace without ExtensionMode; register the same
    // shape plus that enum, then load the spawn module against it.
    const shared = await import("vscode")
    mock.module("vscode", () => ({ ...shared, ExtensionMode: { Development: 1, Production: 0 } }))
    const { ServerManager } = await import("../../src/services/cli-backend/server-manager")
    const manager = new ServerManager({
      extensionPath: root,
      extensionUri: vscode.Uri.file(root),
      extensionMode: 1,
      globalStorageUri: vscode.Uri.file(join(root, "storage")),
      workspaceState: { get: (_key: string, fallback?: unknown) => fallback, update: async () => undefined },
      extension: { packageJSON: { version: "test" } },
    } as unknown as vscode.ExtensionContext)
    try {
      const server = await manager.getServer()
      expect(server.port).toBe(43210)
      const received = readFileSync(join(root, "child.env"), "utf8")
      expect(received.split("\n").find((line) => line.startsWith("KILO_CLI_TOKEN_ISSUER="))).toBe(
        "KILO_CLI_TOKEN_ISSUER=uts",
      )
    } finally {
      manager.dispose()
      if (previous === undefined) delete process.env.KILO_CLI_TOKEN_ISSUER
      else process.env.KILO_CLI_TOKEN_ISSUER = previous
      if (folders) Object.defineProperty(vscode.workspace, "workspaceFolders", folders)
      rmSync(root, { recursive: true, force: true })
    }
  })
})
