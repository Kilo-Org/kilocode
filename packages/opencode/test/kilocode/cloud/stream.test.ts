import { expect, test } from "bun:test"
import type { HostedAccount } from "@/kilocode/account/serve"
import { AccountError, HostedScopes } from "@/kilocode/account/uts"
import { CloudAuth } from "@/kilocode/cloud/auth"
import { PUBLIC_DIRECTORY_PREFIX, streamManagedEvents } from "@/kilocode/cloud/stream"
import { Identifier } from "@/id/id"
import { Effect } from "effect"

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

test("relays SSE payloads as JSONL from the session feed and stops on a terminal turn", async () => {
  const calls: { path: string; auth: string | null; accept: string | null }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      calls.push({
        path: url.pathname + url.search,
        auth: request.headers.get("authorization"),
        accept: request.headers.get("accept"),
      })
      const encoder = new TextEncoder()
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(': comment\ndata: {"event":"one"}\n\n'))
          controller.enqueue(encoder.encode('event: message\ndata: {"event":"two",\ndata: "part":"multi"}\n\n'))
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    },
  })

  try {
    const lines: string[] = []
    let checks = 0
    await Effect.runPromise(
      streamManagedEvents({
        origin: server.url.origin,
        auth,
        sessionID: WEB_SESSION,
        pollMs: 5,
        writeLine: (line) => {
          lines.push(line)
        },
        terminal: async () => {
          checks += 1
          return checks >= 1
        },
      }),
    )

    expect(calls).toEqual([
      {
        path: `/kilo/event?directory=${encodeURIComponent(PUBLIC_DIRECTORY_PREFIX + WEB_SESSION)}`,
        auth: `Bearer token-${HostedScopes.read}`,
        accept: "text/event-stream",
      },
    ])
    expect(lines).toEqual(['{"event":"one"}', '{"event":"two",\n"part":"multi"}'])
  } finally {
    await server.stop(true)
  }
})

test("a refused feed is a clear error, not an empty success", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response(null, { status: 403 })
    },
  })

  try {
    const error = await Effect.runPromise(
      streamManagedEvents({
        origin: server.url.origin,
        auth,
        sessionID: WEB_SESSION,
        writeLine: () => undefined,
        terminal: async () => false,
      }).pipe(Effect.flip),
    )
    expect(error.message).toBe("Managed event stream was refused")
  } finally {
    await server.stop(true)
  }
})

test("cancels the feed body when the post-response account check fails", async () => {
  let checks = 0
  let cancelled = false
  const selected: HostedAccount = {
    ...account,
    organizationID: "22222222-2222-4222-8222-222222222222",
    check() {
      if (++checks === 2) throw new AccountError("Reconnect the selected organization", "reconnect_required")
    },
  }
  const error = await Effect.runPromise(
    streamManagedEvents({
      origin: "http://cloud.test",
      auth: { account: selected, organizationID: selected.organizationID },
      sessionID: WEB_SESSION,
      writeLine: () => undefined,
      terminal: async () => false,
      fetch: Object.assign(
        async () =>
          new Response(
            new ReadableStream({
              cancel() {
                cancelled = true
              },
            }),
          ),
        { preconnect() {} },
      ),
    }).pipe(Effect.flip),
  )
  expect(error).toMatchObject({ _tag: "CloudAuthResolutionError", kind: "organization" })
  expect(cancelled).toBe(true)
})
