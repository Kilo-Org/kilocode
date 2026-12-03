import { describe, expect, test } from "bun:test"
import { createKiloClient } from "@kilocode/sdk/v2/client"
import { cliReconnect, createReconnect, type ReconnectFlow } from "../../src/kilo-provider/handlers/reconnect"

type Recorded = { method: string; pathname: string; query: URLSearchParams; body: unknown }

const ACCOUNT = "igor@example.test"

const PROJECTION = {
  displayName: "Igor",
  account: { id: "sub-1", email: ACCOUNT, name: "Igor" },
  confirmationRequired: false,
}

/**
 * The managed CLI routes the host drives: authorize, callback (which now
 * carries the projection), and the explicit confirm for a held grant. Cancel is
 * the exact-attempt DELETE.
 */
function standin(
  options: {
    held?: boolean
    mismatch?: boolean
    holdCallback?: boolean
    noAttempt?: boolean
    lifetimeMs?: number
  } = {},
) {
  const requests: Recorded[] = []
  const callbackSeen = Promise.withResolvers<void>()
  const cancelSeen = Promise.withResolvers<void>()
  const releaseCallback = Promise.withResolvers<void>()
  let confirmedYet = false
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const body = request.method === "POST" ? await request.json().catch(() => undefined) : undefined
      requests.push({ method: request.method, pathname: url.pathname, query: url.searchParams, body })
      if (url.pathname === "/provider/kilo/oauth/authorize") {
        return Response.json({
          ...(options.noAttempt ? {} : { attemptID: "attempt-1" }),
          ...(options.lifetimeMs === undefined ? {} : { expiresAt: Date.now() + options.lifetimeMs }),
          url: "https://example.test/device",
          method: "auto",
          instructions: "Open URL and enter code: ABCD-1234",
        })
      }
      if (url.pathname === "/provider/kilo/oauth/callback") {
        callbackSeen.resolve()
        if (options.holdCallback) await releaseCallback.promise
        if (options.mismatch) {
          return Response.json({ name: "BadRequest", data: { reason: "account_mismatch" } }, { status: 409 })
        }
        // The CLI's replay answers for its state now: once confirm committed, the terminal projection.
        return Response.json(!confirmedYet && options.held ? { ...PROJECTION, confirmationRequired: true } : PROJECTION)
      }
      if (url.pathname === "/provider/kilo/oauth/confirm") {
        confirmedYet = true
        return Response.json(PROJECTION)
      }
      if (url.pathname === "/kilo/auth-status")
        return Response.json({
          authenticated: true,
          organizationID: null,
          server: "https://api.kilo.ai",
          legacyAccount: true,
          uts: { state: "signed_in", displayName: "Igor", version: "grant-1" },
        })
      if (url.pathname === "/provider/kilo/oauth" && request.method === "DELETE") {
        cancelSeen.resolve()
        return Response.json(true)
      }
      if (url.pathname === "/kilo/profile")
        return Response.json({
          profile: { email: ACCOUNT, name: "Igor" },
          balance: null,
          kiloPass: null,
          accountVersion: "grant-1",
        })
      return new Response(null, { status: 404 })
    },
  })
  return { server, requests, callbackSeen, cancelSeen, releaseCallback }
}

function flowFor(origin: string) {
  const client = createKiloClient({ baseUrl: origin })
  const posted: unknown[] = []
  const committed: string[] = []
  const flow: ReconnectFlow = createReconnect(
    cliReconnect(client, () => "/workspace"),
    {
      post: (message) => posted.push(message),
      commit: async (_attemptID, version) => {
        const { data } = await client.kilo.profile(undefined, { throwOnError: true })
        if (data.accountVersion !== version) return "cancelled"
        committed.push(data.profile.email)
        return "published"
      },
    },
  )
  return { flow, posted, committed }
}

function types(posted: unknown[]) {
  return posted.map((message) =>
    typeof message === "object" && message !== null && "type" in message ? message.type : "",
  )
}

describe("Reconnect Kilo drives the managed CLI routes", () => {
  test("a verified prior account reconnects with attempt correlation and publishes the projection", async () => {
    const site = standin()
    try {
      const { flow, posted, committed } = flowFor(site.server.url.origin)
      await flow.start()

      expect(site.requests.map((request) => `${request.method} ${request.pathname}`)).toEqual([
        "POST /provider/kilo/oauth/authorize",
        "POST /provider/kilo/oauth/callback",
        "GET /kilo/auth-status",
        "POST /provider/kilo/oauth/callback",
        "GET /kilo/profile",
      ])
      expect(site.requests[0].body).toEqual({ method: 0, flow: "device", reconnect: true })
      expect(site.requests[0].query.get("directory")).toBe("/workspace")
      expect(site.requests[1].body).toEqual({ method: 0, attemptID: "attempt-1" })
      expect(committed).toEqual([ACCOUNT])
      expect(types(posted)).toEqual(["deviceAuthStarted", "deviceAuthComplete"])
      expect(posted[0]).toMatchObject({ type: "deviceAuthStarted", expiresIn: 600 })
    } finally {
      site.server.stop(true)
    }
  })

  test("an unknown prior account is held until the verified identity is approved", async () => {
    const site = standin({ held: true })
    try {
      const { flow, posted, committed } = flowFor(site.server.url.origin)
      await flow.start()

      expect(types(posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired"])
      expect(posted[1]).toMatchObject({ account: { email: ACCOUNT, name: "Igor" } })
      expect(committed).toHaveLength(0)
      expect(site.requests.some((request) => request.pathname === "/kilo/profile")).toBe(false)

      await flow.confirm("attempt-1")

      const confirm = site.requests.find((request) => request.pathname === "/provider/kilo/oauth/confirm")
      expect(confirm?.body).toEqual({ attemptID: "attempt-1" })
      expect(committed).toEqual([ACCOUNT])
      expect(types(posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "deviceAuthComplete"])
    } finally {
      site.server.stop(true)
    }
  })

  test("a mismatched prior account stays failed and never reaches commit", async () => {
    const site = standin({ mismatch: true })
    try {
      const { flow, posted, committed } = flowFor(site.server.url.origin)
      await flow.start()

      expect(committed).toHaveLength(0)
      expect(types(posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
      expect(posted[1]).toMatchObject({ reason: "account_mismatch" })
      expect(site.requests.some((request) => request.pathname === "/kilo/profile")).toBe(false)
    } finally {
      site.server.stop(true)
    }
  })

  test("cancel sends the exact attempt and a callback that lands later publishes nothing", async () => {
    const site = standin({ holdCallback: true })
    try {
      const { flow, posted, committed } = flowFor(site.server.url.origin)
      const running = flow.start()
      await site.callbackSeen.promise

      flow.cancel()
      await site.cancelSeen.promise
      site.releaseCallback.resolve()
      await running

      const cancel = site.requests.find(
        (request) => request.method === "DELETE" && request.pathname === "/provider/kilo/oauth",
      )
      expect(cancel?.query.get("attemptID")).toBe("attempt-1")
      expect(committed).toHaveLength(0)
      expect(types(posted)).toEqual(["deviceAuthStarted", "deviceAuthCancelled"])
      expect(site.requests.some((request) => request.pathname === "/kilo/profile")).toBe(false)
    } finally {
      site.server.stop(true)
    }
  })

  test("the SDK wire deadline ends a held HTTP callback before the older CLI fallback", async () => {
    const site = standin({ holdCallback: true, lifetimeMs: 1_000 })
    try {
      const { flow, posted, committed } = flowFor(site.server.url.origin)
      await flow.start()
      await site.cancelSeen.promise
      expect(posted[0]).toMatchObject({ type: "deviceAuthStarted", expiresIn: 1 })
      expect(types(posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
      expect(site.requests.find((request) => request.method === "DELETE")?.query.get("attemptID")).toBe("attempt-1")
      expect(committed).toEqual([])
    } finally {
      site.releaseCallback.resolve()
      site.server.stop(true)
    }
  }, 3_000)

  test("an authorize answer without a managed attempt is refused before any callback", async () => {
    const site = standin({ noAttempt: true })
    try {
      const { flow, posted, committed } = flowFor(site.server.url.origin)
      await flow.start()

      expect(site.requests.map((request) => `${request.method} ${request.pathname}`)).toEqual([
        "POST /provider/kilo/oauth/authorize",
      ])
      expect(committed).toHaveLength(0)
      expect(types(posted)).toEqual(["deviceAuthFailed"])
      expect(posted[0]).toMatchObject({ reason: "not_available_in_this_mode" })
    } finally {
      site.server.stop(true)
    }
  })
})
