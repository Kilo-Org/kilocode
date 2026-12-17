import { expect, test } from "bun:test"
import { AccountError, HostedScopes } from "@/kilocode/account/uts"
import type { HostedAccount } from "@/kilocode/account/serve"
import { createClient } from "@/kilocode/cloud/client"
import { CloudAuth } from "@/kilocode/cloud/auth"
import type { MessageResult } from "@/kilocode/cloud/contracts"
import { createMessageId } from "@/kilocode/cloud/message-id"
import { Identifier } from "@/id/id"
import { Effect } from "effect"

const SESSION = "workspace_12345678-1234-1234-1234-123456789abc"
const MESSAGE = createMessageId()
const UNKNOWN_MESSAGE = createMessageId()
const WEB_SESSION = Identifier.descending("session")

const account: HostedAccount = {
  userID: "user-1",
  ingestOwner: "owner-1",
  signal: new AbortController().signal,
  check() {},
  hold: () => () => {},
  credential: async (scope) => `token-${scope}`,
}

const auth: CloudAuth.Hosted = { account }

type Call = { readonly path: string; readonly auth: string | null; readonly body: string }

function serve(routes: (url: URL, request: Request, body: string) => Response | Promise<Response> | undefined): {
  server: ReturnType<typeof Bun.serve>
  calls: Call[]
} {
  const calls: Call[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const body = request.method === "POST" ? await request.text() : ""
      calls.push({ path: url.pathname + url.search, auth: request.headers.get("authorization"), body })
      return routes(url, request, body) ?? new Response(null, { status: 404 })
    },
  })
  return { server, calls }
}

const envelope = (data: unknown) => Response.json({ result: { data } })

test("mints a write credential for admissions and a read credential for the turn read", async () => {
  const { server, calls } = serve((url, _request, body) => {
    if (url.pathname === "/trpc/start") {
      const input = JSON.parse(body)
      return envelope({
        cloudAgentSessionId: SESSION,
        kiloSessionId: WEB_SESSION,
        messageId: input.message.id,
        delivery: "queued",
      })
    }
    if (url.pathname === "/trpc/send") {
      const input = JSON.parse(body)
      return envelope({
        cloudAgentSessionId: input.cloudAgentSessionId,
        status: "started",
        streamUrl: "/stream?ticket=x",
        messageId: input.message.id,
        delivery: "queued",
      })
    }
    if (url.pathname === "/trpc/getHostedTurnResult") {
      const input = JSON.parse(url.searchParams.get("input") ?? "null")
      const turn: MessageResult = {
        cloudAgentSessionId: SESSION,
        messageId: input.messageId ?? MESSAGE,
        status: "queued",
        createdAt: 1,
      }
      return envelope({ cloudAgentSessionId: SESSION, turn })
    }
    return undefined
  })

  try {
    const client = createClient({ origin: server.url.origin, auth, id: () => MESSAGE })
    const started = await Effect.runPromise(
      client.start({
        message: { prompt: "Inspect the repository" },
        agent: { mode: "code", model: "anthropic/model" },
        repository: { type: "github", repo: "o/r" },
        options: { createdOnPlatform: "kilo-cli" },
      }),
    )
    expect(started.messageId).toBe(MESSAGE)

    await Effect.runPromise(client.send({ cloudAgentSessionId: SESSION, message: { prompt: "Continue" } }))

    const latest = await Effect.runPromise(client.getHostedTurnResult({ sessionId: WEB_SESSION }))
    expect(latest.turn?.status).toBe("queued")

    const exact = await Effect.runPromise(client.getHostedTurnResult({ sessionId: SESSION, messageId: MESSAGE }))
    expect(exact.turn?.messageId).toBe(MESSAGE)

    expect(calls.map((call) => call.path)).toEqual([
      "/trpc/start",
      "/trpc/send",
      `/trpc/getHostedTurnResult?input=${encodeURIComponent(JSON.stringify({ sessionId: WEB_SESSION }))}`,
      `/trpc/getHostedTurnResult?input=${encodeURIComponent(JSON.stringify({ sessionId: SESSION, messageId: MESSAGE }))}`,
    ])
    expect(calls.map((call) => call.auth)).toEqual([
      `Bearer token-${HostedScopes.write}`,
      `Bearer token-${HostedScopes.write}`,
      `Bearer token-${HostedScopes.read}`,
      `Bearer token-${HostedScopes.read}`,
    ])
    expect(JSON.parse(calls.at(0)?.body ?? "{}").message).toEqual({ prompt: "Inspect the repository", id: MESSAGE })
  } finally {
    await server.stop(true)
  }
})

test("an admission whose outcome cannot be proven is reported as unknown", async () => {
  let status = 200
  const { server } = serve((url) => {
    if (url.pathname !== "/trpc/start") return undefined
    if (status !== 200) return new Response(null, { status })
    return envelope({
      cloudAgentSessionId: SESSION,
      kiloSessionId: WEB_SESSION,
      messageId: UNKNOWN_MESSAGE,
      delivery: "queued",
    })
  })

  try {
    const client = createClient({ origin: server.url.origin, auth, id: () => MESSAGE })
    const input = {
      message: { prompt: "Inspect the repository" },
      agent: { mode: "code", model: "anthropic/model" },
      repository: { type: "github" as const, repo: "o/r" },
      options: { createdOnPlatform: "kilo-cli" as const },
    }

    const mismatch = await Effect.runPromise(client.start(input).pipe(Effect.flip))
    expect(mismatch.message).toBe("Cloud Agent start outcome is unknown; do not retry automatically")

    status = 503
    const unavailable = await Effect.runPromise(client.start(input).pipe(Effect.flip))
    expect(unavailable.message).toBe("Cloud Agent start outcome is unknown; do not retry automatically")
  } finally {
    await server.stop(true)
  }
})

test("a turn read rejects a mismatched identity and keeps the server reason for a refusal", async () => {
  let mode: "wrong-turn" | "wrong-session" | "refused" = "wrong-turn"
  const { server } = serve((url) => {
    if (url.pathname !== "/trpc/getHostedTurnResult") return undefined
    if (mode === "refused") {
      return Response.json({ error: "Message not found" }, { status: 404 })
    }
    const turn: MessageResult = {
      cloudAgentSessionId: SESSION,
      messageId: mode === "wrong-turn" ? UNKNOWN_MESSAGE : MESSAGE,
      status: "queued",
      createdAt: 1,
    }
    return envelope({
      cloudAgentSessionId: mode === "wrong-session" ? "workspace_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" : SESSION,
      turn,
    })
  })

  try {
    const client = createClient({ origin: server.url.origin, auth })
    const input = { sessionId: SESSION, messageId: MESSAGE }

    const turn = await Effect.runPromise(client.getHostedTurnResult(input).pipe(Effect.flip))
    expect(turn.message).toBe("Cloud Agent returned an invalid response")

    mode = "wrong-session"
    const session = await Effect.runPromise(client.getHostedTurnResult(input).pipe(Effect.flip))
    expect(session.message).toBe("Cloud Agent returned an invalid response")

    mode = "refused"
    const refused = await Effect.runPromise(client.getHostedTurnResult(input).pipe(Effect.flip))
    expect(refused.message).toBe("Cloud Agent session or message was not found (HTTP 404): Message not found")
  } finally {
    await server.stop(true)
  }
})

test("keeps completed admissions but rejects a stale status result", async () => {
  let current = true
  const selected: HostedAccount = {
    ...account,
    organizationID: "22222222-2222-4222-8222-222222222222",
    check() {
      if (!current) throw new AccountError("Reconnect the selected organization", "reconnect_required")
    },
  }
  const { server, calls } = serve((url, _request, body) => {
    current = false
    if (url.pathname === "/trpc/start") {
      const input = JSON.parse(body)
      return envelope({
        cloudAgentSessionId: SESSION,
        kiloSessionId: WEB_SESSION,
        messageId: input.message.id,
        delivery: "queued",
      })
    }
    if (url.pathname === "/trpc/send") {
      const input = JSON.parse(body)
      return envelope({
        cloudAgentSessionId: SESSION,
        status: "started",
        streamUrl: "/stream",
        messageId: input.message.id,
        delivery: "queued",
      })
    }
    return envelope({ cloudAgentSessionId: SESSION, turn: null })
  })
  try {
    const client = createClient({ origin: server.url.origin, auth: { account: selected, organizationID: selected.organizationID }, id: () => MESSAGE })
    current = true
    expect(await Effect.runPromise(client.start({
      message: { prompt: "Inspect" },
      agent: { mode: "code", model: "anthropic/model" },
      repository: { type: "github", repo: "o/r" },
      options: { createdOnPlatform: "kilo-cli" },
    }))).toMatchObject({ messageId: MESSAGE })
    current = true
    expect(await Effect.runPromise(client.send({ cloudAgentSessionId: SESSION, message: { prompt: "Continue" } }))).toMatchObject({ messageId: MESSAGE })
    current = true
    expect(await Effect.runPromise(client.getHostedTurnResult({ sessionId: SESSION }).pipe(Effect.flip))).toMatchObject({
      _tag: "CloudAuthResolutionError",
      kind: "organization",
    })
    expect(calls).toHaveLength(3)
  } finally {
    await server.stop(true)
  }
})
