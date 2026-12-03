import { HostedScopes } from "@/kilocode/account/uts"
import { PROVIDER, provider as kiloCloud } from "@/kilocode/session-hosting/kilo-cloud"
import { isNativePath, publicDirectory } from "@/kilocode/session-hosting/native-routes"
import type { HostedSessionID, NativeRequest } from "@/kilocode/session-hosting/types"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { testEffect } from "../../lib/effect"
import { testAccount, testHostedEnv } from "./hosted-account-fixture"

const it = testEffect(Layer.empty)

const SESSION = "ses_00000000000000000000000001"

const hosted: HostedSessionID = { providerID: PROVIDER, sessionID: SESSION }

function native(path: string, query = ""): NativeRequest {
  const url = new URL(path + (query ? `?${query}` : ""), "http://localhost")
  return {
    session: hosted,
    method: "GET",
    path: url.pathname,
    query: url.searchParams,
    headers: new Headers({ accept: "text/event-stream" }),
  }
}

it.effect("recognizes the system feed as a routed native path", () =>
  Effect.sync(() => {
    expect(isNativePath("GET", "/cloud-agent/event")).toBe(true)
    expect(isNativePath("POST", "/cloud-agent/event")).toBe(false)
  }),
)

it.effect("maps the system feed onto Cloud and keeps both event streams unbounded", () => {
  const seen: Array<{ url: string; auth: string | null; signal: AbortSignal | null }> = []
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof URL ? input.href : typeof input === "string" ? input : input.url
      seen.push({ url, auth: new Headers(init?.headers).get("authorization"), signal: init?.signal ?? null })
      return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } })
    },
    { preconnect: () => undefined },
  )
  const cloud = kiloCloud({
    account: testAccount(HostedScopes.read),
    env: testHostedEnv("http://127.0.0.1:9"),
    fetch,
  })
  const directory = encodeURIComponent(publicDirectory(SESSION))
  return Effect.gen(function* () {
    const route = cloud.route
    if (!route) throw new Error("kilo-cloud must implement native routing")

    yield* route(
      native(
        "/cloud-agent/event",
        "workspace=wrk_att_x&location%5Bworkspace%5D=wrk_att_y&directory=%2Ftmp%2Fnot-target",
      ),
    )
    yield* route(native("/event"))
    yield* route(native(`/session/${SESSION}`))

    expect(seen.map((call) => call.auth)).toEqual(Array(3).fill(`Bearer ${HostedScopes.read}`))

    // The attachment selector never reaches Cloud; the directory is derived from
    // the attached root session.
    expect(seen[0].url).toBe(`http://127.0.0.1:9/kilo/cloud-agent/event?directory=${directory}`)
    expect(seen[0].url).not.toContain("wrk_att")
    // Both event streams carry the account lease, not a request timeout alone.
    expect(seen[0].signal).not.toBeNull()
    expect(seen[1].url).toBe(`http://127.0.0.1:9/kilo/event?directory=${directory}`)
    expect(seen[1].signal).not.toBeNull()
    expect(seen[2].url).toBe(`http://127.0.0.1:9/kilo/session/${SESSION}`)
    expect(seen[2].signal).not.toBeNull()

  })
})
