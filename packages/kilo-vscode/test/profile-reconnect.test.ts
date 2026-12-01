import { describe, expect, it, mock } from "bun:test"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createRoot } from "solid-js"
import type { V2 } from "../webview-ui/src/v2/client"
import type { Profile } from "../webview-ui/src/v2/profile"

// The real scope builds the page's data layer, which this store does not need: every test injects its own.
await mock.module("../webview-ui/src/v2/client", () => ({
  useV2: () => {
    throw new Error("The profile store is built with an explicit scope in tests.")
  },
}))
const { createProfile } = await import("../webview-ui/src/v2/profile")

interface Scope {
  v2: V2
  account: { signedIn: boolean }
  attempts: string[]
  confirms: string[]
  cancels: string[]
  status: { value: Record<string, unknown> }
  connectError: { value: unknown }
}

function scope(): Scope {
  const account = { signedIn: false }
  const attempts: string[] = []
  const confirms: string[] = []
  const cancels: string[] = []
  const status = { value: { status: "pending" } as Record<string, unknown> }
  const connectError = { value: undefined as unknown }
  const gateway = {
    authStatus: async () => ({
      authenticated: account.signedIn,
      method: account.signedIn ? "oauth" : "none",
      organizationID: null,
    }),
    profile: async () => ({
      email: "dev@example.test",
      organizations: [],
      hasPersonalAccount: true,
      organizationID: null,
    }),
    balance: async () => null,
    kiloPass: async () => undefined,
    "auth.logout": async () => ({}),
    "organization.set": async () => ({}),
  }
  const usage = { get: async () => undefined, refresh: async () => undefined }
  const fake = {
    directory: "/project",
    report: () => undefined,
    open: () => undefined,
    api: {
      rpc: (definition: unknown) => (definition === KiloGatewayRpc.Definition ? gateway : usage),
      integration: {
        oauth: {
          connect: async () => {
            if (connectError.value !== undefined) throw connectError.value
            const attemptID = `attempt-${attempts.length + 1}`
            attempts.push(attemptID)
            return {
              data: {
                attemptID,
                url: "https://kilo.ai/device?code=ABCD-1234",
                instructions: "Open URL and enter code: ABCD-1234",
                time: { expires: Date.now() + 600_000 },
              },
            }
          },
          status: async () => ({ data: status.value }),
          confirm: async ({ attemptID, accept }: { attemptID: string; accept: true }) => {
            confirms.push(attemptID)
            if (accept !== true) throw new Error("accept must be true")
            return { data: { displayName: "Igor", confirmationRequired: false as const } }
          },
          confirm: async ({ attemptID }: { attemptID: string }) => {
            confirms.push(attemptID)
            return { data: { confirmationRequired: false } }
          },
          cancel: async ({ attemptID }: { attemptID: string }) => {
            cancels.push(attemptID)
          },
        },
      },
      credential: { remove: async () => undefined },
    },
    data: {
      on: () => () => undefined,
      location: {
        integration: {
          sync: async () => undefined,
          list: () => [{ id: "kilo", methods: [{ id: "device", type: "oauth" }], connections: [] }],
        },
      },
    },
  }
  return { v2: fake as unknown as V2, account, attempts, confirms, cancels, status, connectError }
}

const flush = async () => {
  for (let round = 0; round < 3; round++) {
    for (let micro = 0; micro < 12; micro++) await Promise.resolve()
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 0)
    await promise
  }
}

async function run<T>(fn: (profile: Profile, site: Scope) => Promise<T>) {
  const site = scope()
  const session = createRoot((dispose) => ({ profile: createProfile(site.v2), dispose }))
  try {
    return await fn(session.profile, site)
  } finally {
    session.dispose()
  }
}

describe("Reconnect Kilo on the v2 profile store", () => {
  it("reconnects the same account and shows it after completion", async () => {
    const result = await run(async (profile, site) => {
      site.status.value = { status: "pending" }
      profile.reconnect()
      await flush()
      site.status.value = { status: "complete" }
      site.account.signedIn = true
      profile.reconnect()
      await flush()
      return { attempts: site.attempts.length, shown: profile.data() !== null }
    })
    expect(result).toEqual({ attempts: 2, shown: true })
  })

  it("holds an unknown prior account and publishes nothing while the confirm route is pending", async () => {
    const result = await run(async (profile, site) => {
      site.status.value = {
        status: "confirm",
        confirmation: { displayName: "Igor", email: "igor@example.test", name: "Igor" },
        time: { created: Date.now(), expires: Date.now() + 600_000 },
      }
      profile.reconnect()
      await flush()

      expect(profile.auth().confirmRequired).toMatchObject({ email: "igor@example.test", name: "Igor" })
      expect(profile.data()).toBeNull()

      site.account.signedIn = true
      profile.confirm()
      await flush()
      return { confirms: site.confirms, shown: profile.data() !== null }
    })
    expect(result.confirms).toEqual(["attempt-1"])
    expect(result.shown).toBe(true)
  })

  it("keeps a known mismatch failed and publishes no account", async () => {
    const result = await run(async (profile, site) => {
      site.status.value = { status: "failed", message: "mismatch", reason: "account_mismatch" }
      profile.reconnect()
      await flush()
      return {
        shown: profile.data() !== null && profile.data() !== undefined,
        status: profile.auth().status,
        error: profile.auth().error,
      }
    })
    expect(result.shown).toBe(false)
    expect(result.status).toBe("error")
    expect(result.error).toContain("does not match")
  })

  it("cancel revokes the held attempt and a later confirm publishes nothing", async () => {
    const result = await run(async (profile, site) => {
      site.status.value = {
        status: "confirm",
        confirmation: { displayName: "Igor", email: "igor@example.test" },
        time: { created: Date.now(), expires: Date.now() + 600_000 },
      }
      profile.reconnect()
      await flush()

      profile.cancel()
      profile.confirm()
      await flush()
      return { cancels: site.cancels, confirms: site.confirms, shown: profile.data() !== null }
    })
    expect(result).toEqual({ cancels: ["attempt-1"], confirms: [], shown: false })
  })
})
