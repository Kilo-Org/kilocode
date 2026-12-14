import { describe, expect, it } from "bun:test"
import { createKiloClient, type KiloClient } from "@kilocode/sdk/v2/client"
import { sendProfile } from "../../src/kilo-provider/handlers/auth"
import { fixture } from "../fixtures/run"

const profile = {
  profile: { email: "user@example.test" },
  balance: null,
  kiloPass: null,
  currentOrgId: null,
}

function client(
  status: number,
  auth?: {
    authenticated: boolean
    type?: "api" | "oauth"
    uts?: { state: string; reason?: string; version?: string | null }
  },
) {
  const reply = (data: unknown, code: number) => ({ data, response: new Response(null, { status: code }) })
  return {
    kilo: {
      profile: async () => (status === 200 ? reply(profile, 200) : reply(undefined, status)),
      authStatus: async () => reply(auth, 200),
    },
  } as unknown as KiloClient
}

async function messages(sdk: KiloClient, read?: () => ReturnType<KiloClient["kilo"]["profile"]>) {
  const posted: unknown[] = []
  await sendProfile(sdk, (msg) => posted.push(msg), read)
  return posted
}

describe("sendProfile", () => {
  it("posts the profile", async () => {
    expect(await messages(client(200))).toEqual([{ type: "profileData", data: profile }])
  })

  it("reports a rejected OAuth login as expired", async () => {
    expect(await messages(client(401, { authenticated: true, type: "oauth" }))).toEqual([
      { type: "profileData", data: null },
      { type: "profileStatus", status: "expired" },
    ])
  })

  it("reports an inactive managed UTS login as expired", async () => {
    expect(
      await messages(
        client(401, { authenticated: false, uts: { state: "failed", reason: "inactive", version: null } }),
      ),
    ).toEqual([
      { type: "profileData", data: null },
      { type: "profileStatus", status: "expired" },
    ])
  })

  it("reports a signed-out managed UTS account as signed out, not expired", async () => {
    expect(await messages(client(401, { authenticated: false, uts: { state: "signed_out", version: null } }))).toEqual([
      { type: "profileData", data: null },
    ])
  })

  it("reports nobody signed in as signed out", async () => {
    expect(await messages(client(401, { authenticated: false }))).toEqual([{ type: "profileData", data: null }])
  })

  it("does not call an API key login expired", async () => {
    expect(await messages(client(401, { authenticated: true, type: "api" }))).toEqual([
      { type: "profileData", data: null },
    ])
  })

  it("keeps the shown account when the read could not complete", async () => {
    expect(await messages(client(400))).toEqual([{ type: "profileStatus", status: "unavailable" }])
  })

  it("retries a temporary account conflict before reporting the profile unavailable", async () => {
    const paths: string[] = []
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        paths.push(new URL(request.url).search)
        if (paths.length === 1) return Response.json({ error: "account_busy" }, { status: 409 })
        return Response.json(profile)
      },
    })
    expect(await messages(createKiloClient({ baseUrl: server.url.href }))).toEqual([
      { type: "profileData", data: profile },
    ])
    expect(paths).toEqual(["?scope=policy", "?scope=policy"])
  })

  it("keeps the shown account when the read throws", async () => {
    const sdk = client(200)
    expect(await messages(sdk, () => Promise.reject(new TypeError("fetch failed")))).toEqual([
      { type: "profileStatus", status: "unavailable" },
    ])
  })
})

it("renders expired, unavailable and stale profile states", () => fixture("profile-status"), 30_000)
