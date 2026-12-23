// kilocode_change - new file
// enableRemote() sends a UTS token for exactly the relay operation (session-ingest:live.connect),
// minted from the managed Kilo account. These tests fake only the account store and the socket, and
// cover the four outcomes a caller must distinguish: signed out, success, a retryable failure, and a
// refusal that needs the user to reconnect.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import * as local from "../../../src/kilocode/account/local"
import { serveAccount } from "../../../src/kilocode/account/serve"
import { AccountError } from "../../../src/kilocode/account/uts"
import type { TenantRoster } from "../../../src/kilocode/account/tenant-roster"
import { Bus } from "../../../src/bus"
import { provide } from "../../../src/kilocode/instance"
import { KiloSessions } from "../../../src/kilo-sessions/kilo-sessions"
import { RemoteSender } from "../../../src/kilo-sessions/remote-sender"
import { RemoteWS } from "../../../src/kilo-sessions/remote-ws"
import { RemoteProtocol } from "../../../src/kilo-sessions/remote-protocol"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Effect } from "effect"
import { readIngestOwner } from "../../../src/kilocode/session/ingest-owner"
import { SessionID } from "../../../src/session/schema"
import { Storage } from "../../../src/storage/storage"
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
const SessionRow = z.object({ id: z.string() })

async function request(directory: string, path: string, body?: unknown) {
  const response = await Server.Default().app.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-kilo-directory": directory, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  expect(response.status).toBe(200)
  return (await response.json()) as unknown
}

async function createSession(directory: string, body: { parentID?: string } = {}) {
  return SessionID.make(SessionRow.parse(await request(directory, "/session", body)).id)
}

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
    KiloSessions.setAttachedSessions([])
    posts.length = 0
    // Relay credentials are synthetic; do not consult the host account store for session scope.
    spyOn(local, "localAccountVersion").mockReturnValue(null)
    spyOn(serveAccount, "captureSessionIngestOwner").mockImplementation(() => {
      const owner = ownerOf(account.version)
      return async () => owner
    })
    spyOn(serveAccount, "sessionIngestCredential").mockImplementation(async (owner) =>
      owner === ownerOf(account.version)
        ? { token: "uts-ingest-token", owner, isCurrent: () => owner === ownerOf(account.version) }
        : undefined,
    )
    spyOn(serveAccount, "checkLiveConnectBinding").mockImplementation((binding) => {
      if (binding.accountVersion !== account.version) throw new AccountError("Inactive account", "inactive")
    })
    spyOn(serveAccount, "registerRelaySession").mockImplementation(register)
    spyOn(serveAccount, "liveConnectCredential").mockImplementation(async () => {
      account.mints += 1
      if (account.signedOut) return undefined
      if (account.error) throw account.error
      return {
        token: account.token,
        expiresAt: Date.now() + 600_000,
        binding: { accountVersion: account.version, environment: "production", owner: ownerOf(account.version) },
      }
    })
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
        heartbeat: async (opts) => {
          if (account.heartbeatError) throw account.heartbeatError
          if (!opts?.requireSessionId && !opts?.detachSessionId) return
          // Like the real socket: an attach fails with the reason when the frame left it out, and a
          // detach settles only once a sent heartbeat omits the session.
          const frame = await value.getSessions()
          const omitted = frame.omitted?.find((item) => item.id === opts.requireSessionId)
          if (omitted) throw new Error(omitted.reason)
          const detached = opts.detachSessionId
          if (detached && frame.sessions.some((session) => session.id === detached))
            throw new Error("Detached session is still advertised")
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
        const id = await createSession(tmp.path)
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
        const finished = Promise.withResolvers<RemoteProtocol.Outbound>()
        const sender = createSender({
          ...original,
          conn: {
            ...original.conn,
            send: (message) => {
              if (message.type === "response") finished.resolve(message)
            },
          },
          provide: async (input) => {
            started.resolve()
            await resume.promise
            return provide(input)
          },
        })
        try {
          const before = new Set(z.array(SessionRow).parse(await request(tmp.path, "/session")).map((row) => row.id))
          sender.handle({ type: "command", id: "previous-account", command: "create_session", data: { protocolVersion: 1 } })
          await started.promise
          KiloSessions.disableRemote()
          account.version = "next-account"
          await KiloSessions.enableRemote()
          resume.resolve()

          expect(await finished.promise).toMatchObject({
            error: "Remote ownership was not confirmed. The session was kept locally.",
          })
          const created = z.array(SessionRow).parse(await request(tmp.path, "/session")).filter((row) => !before.has(row.id))
          expect(created).toHaveLength(1)
          const id = SessionID.make(created[0]?.id ?? "")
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
        const parent = await createSession(tmp.path)
        const child = await createSession(tmp.path, { parentID: parent })
        // The automatic path wins: the parent row exists first and the child names it.
        await KiloSessions.create(child)
        const ids = posts.map((post) => post.sessionId)
        expect(ids.indexOf(parent)).toBeGreaterThanOrEqual(0)
        expect(ids.indexOf(parent)).toBeLessThan(ids.lastIndexOf(child))
        const childPosts = posts.filter((post) => post.sessionId === child)
        expect(childPosts.length).toBeGreaterThan(0)
        expect(childPosts).toEqual(childPosts.map(() => ({ sessionId: child, parentSessionId: parent })))

        await attach()(child)
        expect(register.mock.calls.map(([, session]) => session)).toContainEqual({
          sessionId: child,
          parentSessionId: parent,
        })
        // The root is idle and unattached, but the relay only accepts the child with its root claimed alongside.
        expect(KiloSessions.hasRemoteSession(child)).toBe(true)
        expect(KiloSessions.hasRemoteSession(parent)).toBe(false)
        const advertised = (await options?.getSessions())?.sessions ?? []
        expect(advertised.find((session) => session.id === parent)).toMatchObject({ status: "idle" })
        expect(advertised.find((session) => session.id === child)).toMatchObject({ parentSessionId: parent })
      },
    })
  })

  test("exiting a root whose child is attached is acknowledged and stops advertising both", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        await KiloSessions.enableRemote()
        const original = senderOptions
        if (!original) throw new Error("Missing original sender fixture")
        const root = await createSession(tmp.path)
        const child = await createSession(tmp.path, { parentID: root })
        await attach()(root)
        await attach()(child)
        const reply = Promise.withResolvers<RemoteProtocol.Outbound>()
        const sender = createSender({
          ...original,
          conn: {
            ...original.conn,
            send: (message) => {
              if (message.type === "response") reply.resolve(message)
            },
          },
        })
        try {
          sender.handle({ type: "command", id: "exit-root", command: "exit_cli", sessionId: root, data: { protocolVersion: 1 } })
          // Presence moves on without the root while the child stays attached, during and after the exit.
          KiloSessions.setAttachedSessions([child])
          expect(await reply.promise).toEqual({ type: "response", id: "exit-root", result: {} })
          KiloSessions.setAttachedSessions([child])
          const ids = (await options?.getSessions())?.sessions.map((session) => session.id)
          expect(ids).not.toContain(root)
          expect(ids).not.toContain(child)

          // A new child under the detached root is refused rather than left waiting, and the root
          // stays detached.
          const late = await createSession(tmp.path, { parentID: root })
          expect(await attach()(late).catch((cause: unknown) => String(cause))).toContain("Its root session was detached")
          expect(KiloSessions.hasRemoteSession(late)).toBe(false)
          KiloSessions.setAttachedSessions([root, child])
          const after = (await options?.getSessions())?.sessions.map((session) => session.id)
          expect(after).not.toContain(root)
          expect(after).not.toContain(late)
        } finally {
          sender.dispose()
        }
      },
    })
  })

  test("Disable wins when personal roster authorization completes later", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        const waiting = Promise.withResolvers<void>()
        const authorized = Promise.withResolvers<TenantRoster>()
        const enable = KiloSessions.enableRemote(() => {
          waiting.resolve()
          return authorized.promise
        }).catch((error: unknown) => error)
        await waiting.promise
        expect(await request(tmp.path, "/remote/disable", {})).toEqual({ enabled: false, connected: false })
        authorized.resolve({
          base: "http://localhost:8821",
          tenant: "personal",
          owner: ownerOf(account.version),
          checkBinding() {},
          async getToken() { return account.token },
          async register() {},
        })
        expect(await enable).toMatchObject({ message: "Remote enable was cancelled." })
        expect(options).toBeUndefined()
        expect(KiloSessions.remoteStatus()).toEqual({ enabled: false, connected: false })
      },
    })
  })

  test("the personal heartbeat keeps two sessions when registration cannot overlap", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        let writing = false
        await KiloSessions.enableRemote(async () => ({
          base: "http://localhost:8821",
          tenant: "personal",
          owner: ownerOf(account.version),
          checkBinding() {},
          async getToken() { return account.token },
          async register() {
            if (writing) throw new AccountError("Store already locked", "account_busy")
            writing = true
            const turn = Promise.withResolvers<void>()
            setImmediate(turn.resolve)
            await turn.promise
            writing = false
          },
        }))
        const ids = [await createSession(tmp.path), await createSession(tmp.path)]
        KiloSessions.setAttachedSessions(ids)
        const frame = await options?.getSessions()
        expect(frame?.sessions.map((session) => session.id)).toEqual(ids)
      },
    })
  })

  test("a full heartbeat skips a claim that does not fit and rejects its attach", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        await KiloSessions.enableRemote()
        const roots: string[] = []
        for (let index = 0; index < RemoteProtocol.MAX_HEARTBEAT_SESSIONS - 1; index++)
          roots.push(await createSession(tmp.path))
        const root = await createSession(tmp.path)
        const child = await createSession(tmp.path, { parentID: root })
        const extra = await createSession(tmp.path)
        // One slot is left: the child needs two rows (with its root), so it is skipped and the
        // later one-row claim still fits.
        KiloSessions.setAttachedSessions([...roots, child, extra])
        const frame = await options?.getSessions()
        const ids = frame?.sessions.map((session) => session.id) ?? []
        expect(ids).toHaveLength(RemoteProtocol.MAX_HEARTBEAT_SESSIONS)
        expect(ids).toContain(extra)
        expect(ids).not.toContain(child)
        expect(ids).not.toContain(root)
        expect(frame?.omitted).toEqual([{ id: child, reason: "Too many remote sessions to advertise this one" }])
        expect(await attach()(child).catch((cause: unknown) => String(cause))).toContain(
          "Too many remote sessions to advertise this one",
        )
        const advertised = new Set(ids)
        expect(frame?.sessions.every((session) => !session.parentSessionId || advertised.has(session.parentSessionId))).toBe(true)
      },
    })
  }, 120_000)

  test("re-enabling remote after disableRemote re-advertises already attached viewer sessions", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        const id = await createSession(tmp.path)
        KiloSessions.setAttachedSessions([id])
        await KiloSessions.enableRemote()
        const first = await options?.getSessions()
        expect(first?.sessions.map((session) => session.id)).toEqual([id])

        KiloSessions.disableRemote()
        // Viewer does not re-call setAttachedSessions when open tabs are unchanged.
        await KiloSessions.enableRemote()
        const second = await options?.getSessions()
        expect(second?.sessions.map((session) => session.id)).toEqual([id])

        // Detaching a session removes it from lastPresenceIds so re-enable does not resurrect it.
        await KiloSessions.detachRemoteSession(id)
        KiloSessions.disableRemote()
        await KiloSessions.enableRemote()
        const afterDetach = await options?.getSessions()
        expect(afterDetach?.sessions).toEqual([])

        // Clearing attached sessions while disabled prevents resurrecting closed tabs.
        KiloSessions.setAttachedSessions([id])
        KiloSessions.disableRemote()
        KiloSessions.setAttachedSessions([])
        await KiloSessions.enableRemote()
        const third = await options?.getSessions()
        expect(third?.sessions).toEqual([])
      },
    })
  })

  test("remote importFromCloud uses managed UTS auth and binds ingest owner so attachSession succeeds", async () => {
    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        spyOn(serveAccount, "readSessions").mockResolvedValueOnce({
          results: [
            {
              status: 200,
              data: {
                result: {
                  data: {
                    json: {
                      info: {
                        id: "ses_cloud_clone_src",
                        title: "Cloned",
                        slug: "cloned",
                        version: "1",
                        time: { created: 1, updated: 2 },
                      },
                      messages: [
                        {
                          info: {
                            id: "msg_001",
                            sessionID: "ses_cloud_clone_src",
                            role: "user",
                            time: { created: 1 },
                            agent: "code",
                            model: { providerID: "kilo", modelID: "fixture" },
                          },
                          parts: [
                            {
                              id: "prt_001",
                              sessionID: "ses_cloud_clone_src",
                              messageID: "msg_001",
                              type: "text",
                              text: "hello",
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
            {
              status: 200,
              data: { result: { data: { json: { kind: "files", files: [] } } } },
            },
          ],
          organization: null,
          owner: ownerOf(account.version),
          check: () => {},
        })
        await KiloSessions.enableRemote()
        const importFromCloud = senderOptions?.importFromCloud
        if (!importFromCloud) throw new Error("Missing importFromCloud fixture")
        const imported = await importFromCloud("ses_cloud_clone_src")
        // Attaching the cloned session must succeed under the managed relay owner (not fail with owner mismatch).
        await attach()(imported.session.id)
        expect(register).toHaveBeenCalledWith(
          expect.objectContaining({ accountVersion: account.version }),
          expect.objectContaining({ sessionId: imported.session.id }),
        )
        // Finalizing after attach must ensure the cloned session is bootstrapped for cloud sync
        // even when Session.Event.Created fired before owner binding.
        await imported.finalize()
        expect(posts.some((post) => post.sessionId === imported.session.id)).toBe(true)
      },
    })
  })

  test("claims pre-7.9.0 cloud-synced sessions for the verified owner, isolates org/other-account denials, deduplicates concurrent claims, and enforces retry cooldown", async () => {
    const storageLayer = AppNodeBuilder.build(Storage.node)
    const runStorage = <A>(fn: (storage: Storage.Interface) => Effect.Effect<A, unknown>) =>
      Effect.runPromise(Storage.Service.use(fn).pipe(Effect.provide(storageLayer)))
    const clearOwner = (id: string) =>
      runStorage((storage) =>
        storage.remove(["session-ingest-owner", createHash("sha256").update(id).digest("hex")]).pipe(Effect.ignore),
      )

    let clock = 1_700_000_000_000
    spyOn(Date, "now").mockImplementation(() => clock)

    await using tmp = await tmpdir({ git: true })
    await provide({
      directory: tmp.path,
      fn: async () => {
        const readSessions = spyOn(serveAccount, "readSessions")
        await KiloSessions.enableRemote()

        // 1. Pre-sign-in / unshared local session (no session_share, no session-ingest-owner):
        // must fail without calling readSessions.
        const unshared = await createSession(tmp.path)
        await clearOwner(unshared)
        await runStorage((storage) => storage.remove(["session_share", unshared]).pipe(Effect.ignore))
        expect(await attach()(unshared).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(readSessions).toHaveBeenCalledTimes(0)

        // 2. Pre-7.9.0 synced session: org-scoped 403 and mismatched-owner 404 must NOT poison
        // the personal negative cache; transient 500 enforces cooldown; personal 200 claims & persists.
        const legacy = await createSession(tmp.path)
        await runStorage((storage) =>
          storage.write(["session_share", legacy], { id: legacy, ingestPath: `/api/session/${legacy}/ingest` }),
        )
        await clearOwner(legacy)

        // Org-scoped 403 -> not permanently cached for personal owner.
        readSessions.mockResolvedValueOnce({
          results: [{ status: 403, data: undefined }],
          organization: "11111111-1111-4111-8111-111111111111",
          owner: ownerOf(account.version),
          check: () => {},
        })
        expect(await attach()(legacy).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(readSessions).toHaveBeenCalledTimes(1)

        // Immediate retry within cooldown does not hammer readSessions.
        expect(await attach()(legacy).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(readSessions).toHaveBeenCalledTimes(1)

        // Advance past cooldown: mismatched-owner 404 must not poison target owner's cache.
        clock += 20_000
        readSessions.mockResolvedValueOnce({
          results: [{ status: 404, data: undefined }],
          organization: null,
          owner: ownerOf("other-account"),
          check: () => {},
        })
        expect(await attach()(legacy).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(readSessions).toHaveBeenCalledTimes(2)

        // Advance past cooldown: transient 500 does not bind or permanently deny.
        clock += 20_000
        readSessions.mockResolvedValueOnce({
          results: [{ status: 500, data: undefined }],
          organization: null,
          owner: ownerOf(account.version),
          check: () => {},
        })
        expect(await attach()(legacy).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(await runStorage((storage) => readIngestOwner(storage, legacy))).toBeUndefined()
        expect(readSessions).toHaveBeenCalledTimes(3)

        // Advance past cooldown: concurrent attaches share a single readSessions call and claim owner.
        clock += 20_000
        const gate = Promise.withResolvers<Awaited<ReturnType<typeof serveAccount.readSessions>>>()
        readSessions.mockReturnValueOnce(gate.promise)
        const first = attach()(legacy)
        const second = attach()(legacy)
        gate.resolve({
          results: [{ status: 200, data: { result: { data: { json: { kind: "files", files: [] } } } } }],
          organization: null,
          owner: ownerOf(account.version),
          check: () => {},
        })
        await Promise.all([first, second])
        expect(await runStorage((storage) => readIngestOwner(storage, legacy))).toBe(ownerOf(account.version))
        expect(readSessions).toHaveBeenCalledTimes(4)

        // Persisted owner satisfies future checks with zero additional readSessions calls.
        await attach()(legacy)
        expect(readSessions).toHaveBeenCalledTimes(4)

        // 3. Verified personal 404 for foreign/deleted pre-7.9.0 session is negative-cached.
        const foreign = await createSession(tmp.path)
        await runStorage((storage) =>
          storage.write(["session_share", foreign], { id: foreign, ingestPath: `/api/session/${foreign}/ingest` }),
        )
        await clearOwner(foreign)

        readSessions.mockResolvedValueOnce({
          results: [{ status: 404, data: undefined }],
          organization: null,
          owner: ownerOf(account.version),
          check: () => {},
        })
        expect(await attach()(foreign).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(await runStorage((storage) => readIngestOwner(storage, foreign))).toBeUndefined()
        expect(readSessions).toHaveBeenCalledTimes(5)

        // Even after cooldown, verified personal 404 stays negative-cached.
        clock += 60_000
        expect(await attach()(foreign).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(readSessions).toHaveBeenCalledTimes(5)

        // 4. HTTP 200 carrying an embedded tRPC 403 error must NOT bind owner and must cache denial.
        const embedded = await createSession(tmp.path)
        await runStorage((storage) =>
          storage.write(["session_share", embedded], { id: embedded, ingestPath: `/api/session/${embedded}/ingest` }),
        )
        await clearOwner(embedded)

        readSessions.mockResolvedValueOnce({
          results: [{ status: 200, data: { error: { json: { data: { httpStatus: 403 } } } } }],
          organization: null,
          owner: ownerOf(account.version),
          check: () => {},
        })
        expect(await attach()(embedded).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(await runStorage((storage) => readIngestOwner(storage, embedded))).toBeUndefined()
        expect(readSessions).toHaveBeenCalledTimes(6)

        clock += 60_000
        expect(await attach()(embedded).catch((cause: unknown) => String(cause))).toContain(
          "Session belongs to another Kilo account",
        )
        expect(readSessions).toHaveBeenCalledTimes(6)
      },
    })
  })
})
