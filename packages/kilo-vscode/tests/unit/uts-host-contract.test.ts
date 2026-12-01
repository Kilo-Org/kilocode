import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { handleLogin, handleLogout, type AuthContext } from "../../src/kilo-provider/handlers/auth"
import { resolveManagedServerEnv } from "../../src/services/cli-backend/server-manager"

const packageRoot = join(import.meta.dir, "..", "..")

function source(relative: string): string {
  return readFileSync(join(packageRoot, relative), "utf8")
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value)
  else if (Array.isArray(value)) for (const item of value) strings(item, out)
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.push(key)
      strings(item, out)
    }
  }
  return out
}

function context(client: unknown) {
  const posted: unknown[] = []
  const calls: string[] = []
  const disposed: string[] = []
  const ctx: AuthContext = {
    client: client as AuthContext["client"],
    postMessage: (message) => posted.push(message),
    getWorkspaceDirectory: () => "/workspace",
    disposeGlobal: async () => {
      disposed.push("global")
    },
    invalidateProviderUsage: () => {
      calls.push("invalidateProviderUsage")
    },
    invalidateProviders: () => {
      calls.push("invalidateProviders")
    },
    fetchAndSendProviders: async () => {
      calls.push("fetchAndSendProviders")
    },
    fetchAndSendAgents: async () => {
      calls.push("fetchAndSendAgents")
    },
    fetchAndSendSpeechToTextModels: async () => {
      calls.push("fetchAndSendSpeechToTextModels")
    },
  }
  return { ctx, posted, calls, disposed }
}

function cliClient(callback: () => Promise<unknown>) {
  const calls: { name: string; input?: unknown }[] = []
  const client = {
    provider: {
      oauth: {
        authorize: async (input: unknown) => {
          calls.push({ name: "provider.oauth.authorize", input })
          return { data: { url: "https://example.test/device", instructions: "Open URL and enter code: ABCD-1234" } }
        },
        callback: async (input: unknown) => {
          calls.push({ name: "provider.oauth.callback", input })
          return { data: await callback() }
        },
      },
    },
    kilo: {
      profile: async () => {
        calls.push({ name: "kilo.profile" })
        return { data: { id: "acct_1", email: "user@example.test" } }
      },
    },
    auth: {
      remove: async (input: unknown) => {
        calls.push({ name: "auth.remove", input })
        return { data: true }
      },
    },
  }
  return { client, calls }
}

describe("VS Code account sign-in stays on the CLI contract", () => {
  test("login authorises and completes through the CLI provider OAuth API", async () => {
    const { client, calls } = cliClient(async () => ({}))
    const { ctx, posted, disposed } = context(client)

    await handleLogin(ctx, 1, () => 1)

    expect(calls.map((call) => call.name)).toEqual([
      "provider.oauth.authorize",
      "provider.oauth.callback",
      "kilo.profile",
    ])
    expect(calls[0].input).toEqual({ providerID: "kilo", method: 0, directory: "/workspace" })
    expect(disposed).toEqual(["global"])
    expect(posted[0]).toMatchObject({
      type: "deviceAuthStarted",
      code: "ABCD-1234",
      verificationUrl: "https://example.test/device",
    })
    expect(posted).toContainEqual({ type: "profileData", data: { id: "acct_1", email: "user@example.test" } })
    expect(posted.at(-1)).toEqual({ type: "deviceAuthComplete" })
  })

  test("the webview receives no credential value", async () => {
    const { client } = cliClient(async () => ({}))
    const { ctx, posted } = context(client)

    await handleLogin(ctx, 1, () => 1)

    const fields = strings(posted)
    const credentialName = /^(access_?token|refresh_?token|authorization|bearer|secret|credential)$/i
    expect(fields.filter((field) => credentialName.test(field))).toEqual([])
    expect(fields.filter((field) => /^(ey[A-Za-z0-9_-]{10,}\.|Bearer\s|kilo_pat_|sk-)/.test(field))).toEqual([])
  })

  test("a refused CLI sign-in fails visibly without a second flow", async () => {
    const { client, calls } = cliClient(async () => {
      throw new Error("sign-in was refused")
    })
    const { ctx, posted } = context(client)

    await handleLogin(ctx, 1, () => 1)

    expect(calls.filter((call) => call.name === "provider.oauth.authorize")).toHaveLength(1)
    expect(posted).toContainEqual({ type: "deviceAuthFailed", error: "sign-in was refused" })
    const completed = posted.some(
      (message) =>
        typeof message === "object" && message !== null && "type" in message && message.type === "deviceAuthComplete",
    )
    expect(completed).toBe(false)
  })

  test("logout removes the CLI credential through the same store", async () => {
    const { client, calls } = cliClient(async () => ({}))
    const { ctx } = context(client)

    await handleLogout(ctx)

    expect(calls.find((call) => call.name === "auth.remove")?.input).toEqual({ providerID: "kilo" })
  })
})

describe("the managed CLI spawn forwards the operator token issuer selector", () => {
  test("managed env keeps KILO_CLI_TOKEN_ISSUER and the rest of the user environment", () => {
    const env = resolveManagedServerEnv({
      PATH: "/usr/bin",
      KILO_CLI_TOKEN_ISSUER: "uts",
      KILO_DISABLE_CHANNEL_DB: "user-value",
    })

    expect(env.KILO_CLI_TOKEN_ISSUER).toBe("uts")
    expect(env.PATH).toBe("/usr/bin")
    expect(env.KILO_DISABLE_CHANNEL_DB).toBe("true")
  })

  test("the spawn environment is the process environment plus documented overrides", () => {
    const text = source("src/services/cli-backend/server-manager.ts")

    expect(text).toContain("...resolveManagedServerEnv(process.env)")
    expect(text).not.toContain("KILO_CLI_TOKEN_ISSUER")
  })

  test("the sign-in handler implements no second account flow or credential read", () => {
    const text = source("src/kilo-provider/handlers/auth.ts")

    expect(text).not.toContain("fetch(")
    expect(text).not.toContain("auth.json")
    expect(text).not.toContain("/api/device-auth")
    expect(text).not.toContain("KILO_CLI_TOKEN_ISSUER")
  })
})
