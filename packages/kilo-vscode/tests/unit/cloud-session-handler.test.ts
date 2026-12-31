import { describe, expect, it } from "bun:test"
import { Identifier } from "@opencode-ai/core/id/id"
import {
  handleImportAndSend,
  handleRequestCloudSessions,
  handleRequestCloudSessionData,
  type CloudSessionContext,
} from "../../src/kilo-provider/handlers/cloud-session"

function stalled(options?: { signal?: AbortSignal }) {
  return new Promise<never>((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true })
  })
}

function preview(sessionId: string, current = () => true) {
  return { sessionId, requestID: "preview", directory: "/repo", scope: "account:1", current }
}

function context(sent: unknown[]) {
  return {
    client: {
      kilo: {
        cloud: {
          session: {
            get: (_params: { id: string }, options?: { signal?: AbortSignal }) => stalled(options),
            import: (_params: { sessionId: string; directory: string }, options?: { signal?: AbortSignal }) =>
              stalled(options),
          },
        },
      },
    },
    currentSession: null,
    trackedSessionIds: new Set<string>(),
    connectionService: { recordMessageSessionId: () => undefined },
    postMessage: (message: unknown) => sent.push(message),
    getWorkspaceDirectory: () => "/repo",
    gatherEditorContext: async () => ({}),
  } as unknown as CloudSessionContext
}

describe("cloud session list handler", () => {
  const request = { requestID: "list-1", limit: 50 }
  const clientFor = (cloudSessions: () => Promise<unknown>) =>
    ({ kilo: { cloudSessions } }) as unknown as CloudSessionContext["client"]

  it.each([
    [401, {}, "sign_in"],
    [403, {}, "denied"],
    [403, { error: "not_available_in_this_mode" }, "unsupported"],
    [409, { error: "reconnect_required" }, "reconnect"],
    [409, { error: "organization_access_blocked" }, "organization_auth"],
    [500, {}, "retryable"],
    [409, { error: "expired" }, "sign_in"],
    [409, { error: "store_inconsistent" }, "reconnect"],
    [409, { error: "account_mismatch" }, "retryable"],
  ])("returns sanitized failure for resolved SDK status %d", async (status, error, failure) => {
    const sent: unknown[] = []
    const client = clientFor(async () => ({ error, response: { status } }))
    await handleRequestCloudSessions({ ...context(sent), client }, request)
    expect(sent).toEqual([{ type: "cloudSessionsFailed", requestID: request.requestID, failure }])
  })

  it("accepts valid empty and populated pages but rejects missing data and malformed rows", async () => {
    const sent: unknown[] = []
    const time = "2026-01-01T00:00:00.000Z"
    const row = { session_id: "cloud", title: null, created_at: time, updated_at: time }
    for (const data of [
      { cliSessions: [], nextCursor: null },
      { cliSessions: [row], nextCursor: time },
      undefined,
      { cliSessions: [null], nextCursor: null },
    ]) {
      await handleRequestCloudSessions({ ...context(sent), client: clientFor(async () => ({ data })) }, request)
    }
    expect(sent).toEqual([
      { type: "cloudSessionsLoaded", requestID: request.requestID, sessions: [], nextCursor: null },
      { type: "cloudSessionsLoaded", requestID: request.requestID, sessions: [row], nextCursor: time },
      { type: "cloudSessionsFailed", requestID: request.requestID, failure: "invalid" },
      { type: "cloudSessionsFailed", requestID: request.requestID, failure: "invalid" },
    ])
  })

  it("offers a retry when the CLI is disconnected, rejects the request, or exceeds the list deadline", async () => {
    const sent: unknown[] = []
    const timeout = AbortSignal.timeout
    let duration: number | undefined
    AbortSignal.timeout = (ms) => {
      duration = ms
      const controller = new AbortController()
      queueMicrotask(() => controller.abort())
      return controller.signal
    }
    try {
      await handleRequestCloudSessions({ ...context(sent), client: null }, request)
      await handleRequestCloudSessions(
        {
          ...context(sent),
          client: clientFor(async () => {
            throw new Error("private transport detail")
          }),
        },
        request,
      )
      const client = {
        kilo: { cloudSessions: (_input: unknown, options: { signal: AbortSignal }) => stalled(options) },
      } as unknown as CloudSessionContext["client"]
      await handleRequestCloudSessions({ ...context(sent), client }, request)
      expect(duration).toBe(30_000)
      expect(sent).toEqual(
        Array.from({ length: 3 }, () => ({
          type: "cloudSessionsFailed",
          requestID: request.requestID,
          failure: "retryable",
        })),
      )
    } finally {
      AbortSignal.timeout = timeout
    }
  })

  it("ends the active loading request without delivering a page from the previous connection", async () => {
    const sent: unknown[] = []
    const loaded = Promise.withResolvers<unknown>()
    let current = true
    const pending = handleRequestCloudSessions(
      {
        ...context(sent),
        current: () => current,
        client: clientFor(() => loaded.promise),
      },
      request,
    )
    current = false
    loaded.resolve({ data: { cliSessions: [], nextCursor: null } })
    await pending
    expect(sent).toEqual([
      { type: "cloudSessionsFailed", requestID: request.requestID, failure: "retryable", reset: true },
    ])
  })

  it("treats a resolved SDK transport error without a response as retryable", async () => {
    const sent: unknown[] = []
    const client = clientFor(async () => ({
      error: new DOMException("private endpoint", "TimeoutError"),
      response: undefined,
    }))
    await handleRequestCloudSessions({ ...context(sent), client }, request)
    expect(sent).toEqual([{ type: "cloudSessionsFailed", requestID: request.requestID, failure: "retryable" }])
  })

  it("reports a stale import as an unsent prompt without clearing the refreshed preview", async () => {
    const sent: unknown[] = []
    const imported = Promise.withResolvers<unknown>()
    let current = true
    let prompts = 0
    const client = {
      kilo: { cloud: { session: { import: () => imported.promise } } },
      session: {
        promptAsync: async () => {
          prompts++
        },
      },
    } as unknown as CloudSessionContext["client"]
    const ctx = { ...context(sent), client, current: () => current }
    const pending = handleImportAndSend(ctx, "cloud", "Continue", "message")
    current = false
    imported.resolve({ data: { id: "local", time: { created: 1, updated: 1 } } })
    await pending
    expect(prompts).toBe(0)
    expect(ctx.currentSession).toBeNull()
    expect(sent).toEqual([
      {
        type: "sendMessageFailed",
        error: "The account or workspace changed. Your message was not sent.",
        text: "Continue",
        sessionID: "cloud:cloud",
        messageID: "message",
      },
    ])
  })

  it("rejects an imported session without timestamps before sending", async () => {
    const sent: unknown[] = []
    let prompts = 0
    const client = {
      kilo: { cloud: { session: { import: async () => ({ data: { id: "local" } }) } } },
      session: {
        promptAsync: async () => {
          prompts++
        },
      },
    } as unknown as CloudSessionContext["client"]
    await handleImportAndSend({ ...context(sent), client }, "cloud", "Continue")
    expect(prompts).toBe(0)
    expect(sent).toEqual([
      {
        type: "sendMessageFailed",
        sessionID: "cloud:cloud",
        text: "Continue",
        error: "Kilo returned invalid cloud session data. Update Kilo or contact support.",
      },
    ])
  })

  it("keeps the unsent prompt when the server reports an account change first", async () => {
    const sent: unknown[] = []
    const client = {
      kilo: {
        cloud: {
          session: { import: async () => ({ error: { error: "account_mismatch" }, response: { status: 409 } }) },
        },
      },
    } as unknown as CloudSessionContext["client"]
    await handleImportAndSend({ ...context(sent), client, current: () => true }, "cloud", "Continue", "message")
    expect(sent).toEqual([
      {
        type: "sendMessageFailed",
        error: "The account or workspace changed. Your message was not sent.",
        text: "Continue",
        sessionID: "cloud:cloud",
        messageID: "message",
      },
    ])
  })

  it("does not send a prompt after a resolved import refusal", async () => {
    const sent: unknown[] = []
    let prompts = 0
    const client = {
      kilo: {
        cloud: {
          session: {
            import: async () => ({
              error: { error: "not_available_in_this_mode" },
              response: { status: 403 },
            }),
          },
        },
      },
      session: {
        promptAsync: async () => {
          prompts++
        },
      },
    } as unknown as CloudSessionContext["client"]
    await handleImportAndSend({ ...context(sent), client }, "cloud", "Continue")
    expect(prompts).toBe(0)
    expect(sent).toEqual([
      {
        type: "sendMessageFailed",
        sessionID: "cloud:cloud",
        text: "Continue",
        error: "Update Kilo to a version that supports cloud sessions in this mode.",
      },
    ])
  })
})

describe("cloud session preview handler", () => {
  it.each(["", "pause", "clear", "resume"])("only shows bare goal status after cloud import: %j", async (args) => {
    const sent: unknown[] = []
    const notices: string[] = []
    const ctx: CloudSessionContext = {
      ...context(sent),
      client: {
        kilo: {
          cloud: {
            session: { import: async () => ({ data: { id: "local", time: { created: 1, updated: 1 } } }) },
          },
        },
        session: {
          command: async () => ({ data: { parts: [{ type: "text", text: "Goal paused" }] } }),
        },
      } as unknown as CloudSessionContext["client"],
      notify: (message) => notices.push(message),
    }
    await handleImportAndSend(
      ctx,
      "cloud",
      "/goal",
      "message",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "goal",
      args,
    )
    expect(notices).toEqual(args ? [] : ["Goal paused"])
    expect(sent).toContainEqual({ type: "sessionCommandCompleted", messageID: "message" })
  })

  it("mints a post-import messageID newer than imported messages for both prompt and command while keeping caller messageID on webview events", async () => {
    const sent: unknown[] = []
    const recorded: Array<{ messageId: string; sessionId: string }> = []
    const confirmed: Array<string | undefined> = []
    const prompted: Array<string | undefined> = []
    const commanded: Array<string | undefined> = []
    const importUpdated = Date.now() + 500
    const importedID = Identifier.create("msg", "ascending", importUpdated)
    const stalePreImport = Identifier.create("msg", "ascending", 1_000)
    const ctx: CloudSessionContext = {
      ...context(sent),
      connectionService: {
        recordMessageSessionId: (messageId, sessionId) => recorded.push({ messageId, sessionId }),
      },
      runWithMessageConfirmation: async (id, _label, fn) => {
        confirmed.push(id)
        return await fn()
      },
      client: {
        kilo: {
          cloud: {
            session: {
              import: async () => ({
                data: { id: "local-ses", time: { created: 1_000, updated: importUpdated } },
              }),
            },
          },
        },
        session: {
          promptAsync: async (input: { messageID?: string }) => {
            prompted.push(input.messageID)
            throw new Error("network dropped")
          },
          command: async (input: { messageID?: string }) => {
            commanded.push(input.messageID)
            return { data: { parts: [] } }
          },
        },
      } as unknown as CloudSessionContext["client"],
    }

    await handleImportAndSend(ctx, "cloud", "Continue", stalePreImport)
    const promptID = prompted[0]
    expect(promptID).toBeDefined()
    expect(promptID).not.toBe(stalePreImport)
    expect(promptID! > importedID).toBe(true)
    expect(recorded[0]).toEqual({ messageId: promptID!, sessionId: "local-ses" })
    expect(confirmed[0]).toBe(promptID)
    expect(sent).toContainEqual(
      expect.objectContaining({ type: "sendMessageFailed", sessionID: "local-ses", messageID: stalePreImport }),
    )

    await handleImportAndSend(
      ctx,
      "cloud",
      "/goal",
      stalePreImport,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "goal",
      "pause",
    )
    const commandID = commanded[0]
    expect(commandID).toBeDefined()
    expect(commandID).not.toBe(stalePreImport)
    expect(commandID! > importedID).toBe(true)
    expect(recorded[1]).toEqual({ messageId: commandID!, sessionId: "local-ses" })
    expect(confirmed[1]).toBe(commandID)
    expect(sent).toContainEqual({ type: "sessionCommandCompleted", messageID: stalePreImport })
  })

  it("reports a failure when the CLI preview request stalls", async () => {
    const timeout = AbortSignal.timeout
    AbortSignal.timeout = () => {
      const controller = new AbortController()
      queueMicrotask(() => controller.abort(new DOMException("The operation timed out", "TimeoutError")))
      return controller.signal
    }

    try {
      const sent: unknown[] = []
      const outcome = await Promise.race([
        handleRequestCloudSessionData(context(sent), preview("cloud-session")).then(() => "resolved" as const),
        Bun.sleep(50).then(() => "still-pending" as const),
      ])

      expect(outcome).toBe("resolved")
      expect(sent).toEqual([
        {
          type: "cloudSessionImportFailed",
          cloudSessionId: "cloud-session",
          requestID: "preview",
          error: "Cloud sessions are temporarily unavailable. Try again.",
        },
      ])
    } finally {
      AbortSignal.timeout = timeout
    }
  })

  it("sorts preview messages by time.created with id tiebreak and keeps parentID", async () => {
    const sent: unknown[] = []
    const msg = (id: string, role: "user" | "assistant", created: number, parentID?: string) => ({
      info: { id, sessionID: "cloud-session", role, parentID, time: { created } },
      parts: [],
    })
    const ctx: CloudSessionContext = {
      ...context(sent),
      client: {
        kilo: {
          cloud: {
            session: {
              get: async () => ({
                data: {
                  info: { id: "cloud-session", title: "Preview", time: { created: 1, updated: 1 } },
                  // Assistant, User per turn with same-millisecond time ties —
                  // the shape the cloud export can return.
                  messages: [
                    msg("m4", "assistant", 3000, "m3"),
                    msg("m3", "user", 3000),
                    msg("m2", "assistant", 2000, "m1"),
                    msg("m1", "user", 2000),
                  ],
                },
              }),
            },
          },
        },
      } as unknown as CloudSessionContext["client"],
    }

    await handleRequestCloudSessionData(ctx, preview("cloud-session"))

    const loaded = sent.find(
      (m): m is { type: "cloudSessionDataLoaded"; messages: Array<{ id: string; parentID?: string }> } =>
        (m as { type?: string }).type === "cloudSessionDataLoaded",
    )
    expect(loaded?.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"])
    expect(loaded?.messages.map((m) => m.parentID)).toEqual([undefined, "m1", undefined, "m3"])
    expect(loaded).toMatchObject({ requestID: "preview", scope: "account:1" })
  })

  it("drops a completed export from a stale account or route", async () => {
    const sent: unknown[] = []
    const base = context(sent)
    const result = Promise.withResolvers<unknown>()
    let current = true
    const client = {
      kilo: { cloud: { session: { get: () => result.promise } } },
    } as unknown as CloudSessionContext["client"]
    const pending = handleRequestCloudSessionData(
      { ...base, client },
      preview("cloud-session", () => current),
    )
    current = false
    result.resolve({ data: { info: { id: "cloud-session", title: "Old context" }, messages: [] } })
    await pending
    expect(sent).toEqual([])
  })

  it("reports a failure when the CLI import request stalls", async () => {
    const timeout = AbortSignal.timeout
    AbortSignal.timeout = () => {
      const controller = new AbortController()
      queueMicrotask(() => controller.abort(new DOMException("The operation timed out", "TimeoutError")))
      return controller.signal
    }

    try {
      const sent: unknown[] = []
      const outcome = await Promise.race([
        handleImportAndSend(context(sent), "cloud-session", "Continue").then(() => "resolved" as const),
        Bun.sleep(50).then(() => "still-pending" as const),
      ])

      expect(outcome).toBe("resolved")
      expect(sent).toEqual([
        {
          type: "sendMessageFailed",
          sessionID: "cloud:cloud-session",
          text: "Continue",
          error: "Cloud sessions are temporarily unavailable. Try again.",
        },
      ])
    } finally {
      AbortSignal.timeout = timeout
    }
  })
})
