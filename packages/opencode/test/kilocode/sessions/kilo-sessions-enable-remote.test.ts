// kilocode_change - new file
// enableRemote() sends a UTS token for exactly the relay operation (session-ingest:live.connect),
// minted from the managed Kilo account. These tests fake only the account store and the socket, and
// cover the four outcomes a caller must distinguish: signed out, success, a retryable failure, and a
// refusal that needs the user to reconnect.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { AccountError, type RelaySessionRegistration } from "../../../src/kilocode/account/uts"
import { Bus } from "../../../src/bus"
import { provide } from "../../../src/kilocode/instance"
import { KiloSessions } from "../../../src/kilo-sessions/kilo-sessions"
import { RemoteSender } from "../../../src/kilo-sessions/remote-sender"
import { RemoteWS } from "../../../src/kilo-sessions/remote-ws"
import { tmpdir } from "../../fixture/fixture"
import { Server } from "../../../src/server/server"
import z from "zod"

const account = {
  mints: 0,
  token: "uts-live-token",
  signedOut: false,
  error: undefined as unknown,
  registrationError: undefined as Error | undefined,
  registrations: [] as RelaySessionRegistration[],
  heartbeatError: undefined as Error | undefined,
}

void mock.module("@/kilocode/account/serve", () => ({
  serveAccount: {
    checkLiveConnectBinding: () => {},
    registerRelaySession: async (_binding: unknown, session: RelaySessionRegistration) => {
      account.registrations.push(session)
      if (account.registrationError) throw account.registrationError
    },
    liveConnectCredential: async () => {
      account.mints += 1
      if (account.signedOut) return undefined
      if (account.error) throw account.error
      return { token: account.token, expiresAt: Date.now() + 600_000, binding: { accountVersion: "fixture", environment: "production" } }
    },
  },
}))

describe("KiloSessions.enableRemote managed credential", () => {
  let options: RemoteWS.Options | undefined

  beforeEach(() => {
    account.mints = 0
    account.signedOut = false
    account.error = undefined
    account.registrationError = undefined
    account.registrations.length = 0
    account.heartbeatError = undefined
    options = undefined
    KiloSessions.resetInstanceAdvertisementForTests()

    spyOn(RemoteSender, "create").mockImplementation(
      () =>
        ({
          handle() {},
          dispose() {},
        }) as RemoteSender.Sender,
    )
    spyOn(RemoteWS, "connect").mockImplementation((value) => {
      options = value
      return {
        connectionId: "test-conn",
        send() {},
        heartbeat: async () => {
          if (account.heartbeatError) throw account.heartbeatError
        },
        close() {},
        get connected() {
          return true
        },
      } as RemoteWS.Connection
    })
  })

  afterEach(async () => {
    const pub = spyOn(Bus, "publish").mockResolvedValue(undefined as never)
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        KiloSessions.disableRemote()
      },
    })
    pub.mockRestore()
    mock.restore()
    delete process.env["KILO_CLI_UTS_ENVIRONMENT"]
  })

  async function enable() {
    await using tmp = await tmpdir({ git: true })
    return await provide({
      directory: tmp.path,
      fn: async () => {
        try {
          await KiloSessions.enableRemote()
          return { status: KiloSessions.remoteStatus() }
        } catch (failure) {
          return { failure }
        }
      },
    })
  }

  test("connects with a minted token for the pinned relay host", async () => {
    process.env.KILO_CLI_UTS_ENVIRONMENT = "production"
    const { status } = await enable()

    expect(options?.url).toBe("wss://ingest.kilosessions.ai")
    expect(await options?.getToken(AbortSignal.timeout(1000))).toBe(account.token)
    expect(account.mints).toBe(1)
    expect(status).toEqual({ enabled: true, connected: true })
  })

  test("targets the loopback relay in the development environment", async () => {
    process.env["KILO_CLI_UTS_ENVIRONMENT"] = "development"

    await enable()

    expect(options?.url).toBe("ws://localhost:8821")
  })

  test("a signed-out account gets a sign-in prompt and no connection", async () => {
    account.signedOut = true

    const { failure } = await enable()

    expect(failure).toBeInstanceOf(Error)
    expect(failure).toMatchObject({ outcome: "signed_out", message: expect.stringContaining("kilo account login") })
    expect(options).toBeUndefined()
  })

  test("a retryable failure reports the mint error", async () => {
    account.error = new AccountError("Kilo is temporarily unavailable; try again later", "unavailable", 30)

    const { failure } = await enable()

    expect(failure).toMatchObject({ outcome: "unavailable", retryAfterSeconds: 30 })
    expect(options).toBeUndefined()
  })

  test("a refusal names the reconnect commands", async () => {
    account.error = new AccountError("To reconnect remote access.", "reconnect_required")

    const { failure } = await enable()

    expect(String(failure)).toContain("kilo account logout")
    expect(String(failure)).toContain("kilo account login")
    expect(options).toBeUndefined()
  })

  test("a session cannot attach until registration succeeds", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        await KiloSessions.enableRemote()
        const created = await Server.Default().app.request("/session", {
          method: "POST",
          headers: { "x-kilo-directory": tmp.path, "Content-Type": "application/json" },
          body: "{}",
        })
        expect(created.status).toBe(200)
        const { id } = z.object({ id: z.string() }).parse(await created.json())
        account.registrationError = new Error("Relay registration refused")
        await expect(KiloSessions.attachRemoteSession(id)).rejects.toThrow("Relay registration refused")
        expect(KiloSessions.hasRemoteSession(id)).toBe(false)

        account.registrationError = undefined
        await KiloSessions.attachRemoteSession(id)
        expect(KiloSessions.hasRemoteSession(id)).toBe(true)
      },
    })
  })

  test("rolls back the remote draft when the ownership acknowledgement is missing", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        await KiloSessions.enableRemote()
        const created = await Server.Default().app.request("/session", {
          method: "POST",
          headers: { "x-kilo-directory": tmp.path, "Content-Type": "application/json" },
          body: "{}",
        })
        expect(created.status).toBe(200)
        const { id } = z.object({ id: z.string() }).parse(await created.json())
        account.heartbeatError = new Error("Ownership was not acknowledged")
        const error = await KiloSessions.attachRemoteSession(id, true).catch((cause: unknown) => cause)
        expect(error).toBe(account.heartbeatError)
        expect(account.registrations).toEqual([
          { sessionId: id, operation: "prepare" },
          { sessionId: id, operation: "cancel" },
        ])
        expect(KiloSessions.hasRemoteSession(id)).toBe(false)
      },
    })
  })
})
