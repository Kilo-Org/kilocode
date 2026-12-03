// kilocode_change - new file
// enableRemote() sends a UTS token for exactly the relay operation (session-ingest:live.connect),
// minted from the managed Kilo account. These tests fake only the account store and the socket, and
// cover the four outcomes a caller must distinguish: signed out, success, a retryable failure, and a
// refusal that needs the user to reconnect.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import { AccountError } from "../../../src/kilocode/account/uts"
import { Bus } from "../../../src/bus"
import { provide } from "../../../src/kilocode/instance"
import { KiloSessions } from "../../../src/kilo-sessions/kilo-sessions"
import { RemoteSender } from "../../../src/kilo-sessions/remote-sender"
import { RemoteWS } from "../../../src/kilo-sessions/remote-ws"
import { AppRuntime } from "../../../src/effect/app-runtime"
import type { RemoteProtocol } from "../../../src/kilo-sessions/remote-protocol"
import { Session } from "../../../src/session/session"
import { SessionID } from "../../../src/session/schema"
import { tmpdir } from "../../fixture/fixture"
import { Server } from "../../../src/server/server"
import z from "zod"

const account = {
  mints: 0,
  version: "fixture",
  token: "uts-live-token",
  signedOut: false,
  error: undefined as unknown,
  registrationError: undefined as Error | undefined,
  heartbeatError: undefined as Error | undefined,
}

const register = mock(
  async (_binding: { accountVersion: string }, _session: { sessionId: string; parentSessionId?: string }) => {
    if (account.registrationError) throw account.registrationError
  },
)
const createSender = RemoteSender.create
const ownerOf = (version: string) => createHash("sha256").update(version).digest("hex")
// Session Ingest POST /api/session bodies, from the automatic path.
const posts: Array<{ sessionId: string; parentSessionId?: string }> = []

void mock.module("@/kilocode/account/serve", () => ({
  serveAccount: {
    captureSessionIngestOwner: () => {
      const owner = ownerOf(account.version)
      return async () => owner
    },
    sessionIngestCredential: async (owner: string) =>
      owner === ownerOf(account.version)
        ? { token: "uts-ingest-token", owner, isCurrent: () => owner === ownerOf(account.version) }
        : undefined,
    checkLiveConnectBinding: (binding: { accountVersion: string }) => {
      if (binding.accountVersion !== account.version) throw new AccountError("Inactive account", "inactive")
    },
    registerRelaySession: register,
    liveConnectCredential: async () => {
      account.mints += 1
      if (account.signedOut) return undefined
      if (account.error) throw account.error
      return {
        token: account.token,
        expiresAt: Date.now() + 600_000,
        binding: { accountVersion: account.version, environment: "production", owner: ownerOf(account.version) },
      }
    },
  },
}))

describe("KiloSessions.enableRemote managed credential", () => {
  let options: RemoteWS.Options | undefined
  let senderOptions: Parameters<typeof createSender>[0] | undefined

  function attach() {
    const callback = senderOptions?.attachSession
    if (!callback) throw new Error("Missing relay attach fixture")
    return callback
  }

  beforeEach(() => {
    account.mints = 0
    account.version = "fixture"
    register.mockClear()
    account.signedOut = false
    account.error = undefined
    account.registrationError = undefined
    account.heartbeatError = undefined
    options = undefined
    senderOptions = undefined
    KiloSessions.resetInstanceAdvertisementForTests()
    posts.length = 0
    spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.pathname !== "/api/session") return Response.json({})
      const body = JSON.parse(String(init?.body)) as { sessionId: string; parentSessionId?: string }
      posts.push(body)
      return Response.json({ id: body.sessionId, ingestPath: `/api/session/${body.sessionId}/ingest` })
    }) as typeof fetch)

    spyOn(RemoteSender, "create").mockImplementation((value) => {
      senderOptions = value
      return { handle() {}, dispose() {} }
    })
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
        const error = await attach()(SessionID.make(id)).catch((cause: unknown) => cause)
        expect(error).toBe(account.registrationError)
        expect(KiloSessions.hasRemoteSession(id)).toBe(false)

        account.registrationError = undefined
        await attach()(SessionID.make(id))
        expect(KiloSessions.hasRemoteSession(id)).toBe(true)
      },
    })
  })

  test("advertises a registered session again when the ownership acknowledgement is missing", async () => {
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
        const error = await attach()(SessionID.make(id), true).catch((cause: unknown) => cause)
        expect(error).toBe(account.heartbeatError)
        expect((await options?.getSessions())?.sessions.map((session) => session.id)).toContain(id)
      },
    })
  })

  test("retries registration for a retained root before advertising it", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        await KiloSessions.enableRemote()
        const { id } = await AppRuntime.runPromise(Session.Service.use((svc) => svc.create()))
        account.registrationError = new Error("Registration response was interrupted")
        const error = await attach()(id, true).catch((cause: unknown) => cause)
        expect(error).toBe(account.registrationError)
        expect((await options?.getSessions())?.sessions.map((session) => session.id)).not.toContain(id)

        account.registrationError = undefined
        expect((await options?.getSessions())?.sessions.map((session) => session.id)).toContain(id)
      },
    })
  })

  test("a create from the previous account keeps its local root without registering it to the next account", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        await KiloSessions.enableRemote()
        const original = senderOptions
        if (!original) throw new Error("Missing original sender fixture")
        const started = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        const created = Promise.withResolvers<SessionID>()
        const finished = Promise.withResolvers<RemoteProtocol.Outbound>()
        const sender = createSender({
          ...original,
          conn: {
            ...original.conn,
            send: (message) => {
              if (message.type === "response") finished.resolve(message)
            },
          },
          session: {
            get: (id) => AppRuntime.runPromise(Session.Service.use((svc) => svc.get(id))),
            children: async () => [],
            create: async (input) => {
              started.resolve()
              await resume.promise
              const session = await AppRuntime.runPromise(Session.Service.use((svc) => svc.create(input)))
              created.resolve(session.id)
              return session
            },
          },
        })
        try {
          sender.handle({ type: "command", id: "previous-account", command: "create_session", data: { protocolVersion: 1 } })
          await started.promise
          KiloSessions.disableRemote()
          account.version = "next-account"
          await KiloSessions.enableRemote()
          resume.resolve()

          expect(await finished.promise).toMatchObject({
            error: "Remote ownership was not confirmed. The session was kept locally.",
          })
          const id = await created.promise
          expect((await AppRuntime.runPromise(Session.Service.use((svc) => svc.get(id)))).id).toBe(id)
          // Neither registration path gives the previous account's session to the next account.
          await KiloSessions.create(id)
          expect(await attach()(id).catch((cause: unknown) => String(cause))).toContain("another Kilo account")
          expect((await options?.getSessions())?.sessions.map((session) => session.id)).not.toContain(id)
          expect(posts.map((post) => post.sessionId)).not.toContain(id)
          expect(register).not.toHaveBeenCalled()
        } finally {
          resume.resolve()
          sender.dispose()
        }
      },
    })
  })

  test("automatic and relay registration name the same parent", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        await KiloSessions.enableRemote()
        const parent = await AppRuntime.runPromise(Session.Service.use((svc) => svc.create()))
        const child = await AppRuntime.runPromise(Session.Service.use((svc) => svc.create({ parentID: parent.id })))
        // The automatic path wins: the parent row exists first and the child names it.
        await KiloSessions.create(child.id)
        const ids = posts.map((post) => post.sessionId)
        expect(ids.indexOf(parent.id)).toBeGreaterThanOrEqual(0)
        expect(ids.indexOf(parent.id)).toBeLessThan(ids.lastIndexOf(child.id))
        const childPosts = posts.filter((post) => post.sessionId === child.id)
        expect(childPosts.length).toBeGreaterThan(0)
        expect(childPosts).toEqual(childPosts.map(() => ({ sessionId: child.id, parentSessionId: parent.id })))

        await attach()(child.id)
        expect(register.mock.calls.map(([, session]) => session)).toContainEqual({
          sessionId: child.id,
          parentSessionId: parent.id,
        })
        // The root is idle and unattached, but the relay only accepts the child with its root claimed alongside.
        expect(KiloSessions.hasRemoteSession(child.id)).toBe(true)
        expect(KiloSessions.hasRemoteSession(parent.id)).toBe(false)
        const advertised = (await options?.getSessions())?.sessions ?? []
        expect(advertised.find((session) => session.id === parent.id)).toMatchObject({ status: "idle" })
        expect(advertised.find((session) => session.id === child.id)).toMatchObject({ parentSessionId: parent.id })
      },
    })
  })
})
