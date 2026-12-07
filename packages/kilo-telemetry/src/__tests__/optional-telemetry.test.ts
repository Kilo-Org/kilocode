import { expect, test } from "bun:test"
import { Client, type Scope } from "../client"
import { Telemetry } from "../telemetry"
import { Identity } from "../identity"

test("drops unknown or revoked scopes before capture and filters serialized batches again on retry", async () => {
  const attempts: { event: string; properties: Record<string, unknown> }[][] = []
  const expiry = { allowed: true }
  const policy = { allowed: true }
  const scope = (org: string, state: { allowed: boolean }, fresh = () => true): Scope => ({
    distinctId: `account-${org}`,
    organization: org,
    current: fresh,
    check: async () => state.allowed,
  })
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      attempts.push((await request.json()).batch)
      if (attempts.length === 1) {
        policy.allowed = false
        return new Response(null, { status: 503 })
      }
      return new Response(null, { status: 204 })
    },
  })
  Client.init("", { host: server.url.origin, fetchRetryDelay: 0 })
  Client.setEnabled(true)
  Identity.setOrganizationId("selected-other")
  try {
    const revoked = scope("expired", expiry, () => expiry.allowed)
    expect(Telemetry.track("expired before flush", undefined, revoked)).toBe(true)
    expiry.allowed = false
    expect(Telemetry.track("expired before capture", undefined, revoked)).toBe(false)
    expect(Telemetry.track("unattributed session", undefined, null)).toBe(false)
    expect(Telemetry.track("unattributed session")).toBe(false)
    expect(
      Telemetry.track("allow then restrict", { kilocodeOrganizationId: "forged" }, scope("admitted", policy)),
    ).toBe(true)
    expect(
      Telemetry.track(
        "neutral",
        { kilocodeOrganizationId: "forged", $set: { kilocodeOrganizationId: "forged" } },
        Telemetry.neutral,
      ),
    ).toBe(true)
    await Client.shutdown(2000)
    expect(attempts.map((batch) => batch.map((message) => message.event))).toEqual([
      ["allow then restrict", "neutral"],
      ["neutral"],
    ])
    expect(attempts[0]?.[0]?.properties.kilocodeOrganizationId).toBe("admitted")
    expect(attempts[0]?.[1]?.properties).not.toHaveProperty("kilocodeOrganizationId")
    expect(attempts[0]?.[1]?.properties).not.toHaveProperty("$set")
  } finally {
    await Client.shutdown()
    Identity.reset()
  }
})

test("an opt-out invalidates already queued records even if telemetry is later re-enabled", async () => {
  const events: string[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      for (const item of (await request.json()).batch) events.push(item.event)
      return new Response(null, { status: 204 })
    },
  })
  Client.init("", { host: server.url.origin })
  Client.setEnabled(true)
  try {
    expect(Telemetry.track("before opt-out", undefined, Telemetry.neutral)).toBe(true)
    Client.setEnabled(false)
    expect(Telemetry.track("during opt-out", undefined, Telemetry.neutral)).toBe(false)
    Client.setEnabled(true)
    expect(Telemetry.track("after opt-in", undefined, Telemetry.neutral)).toBe(true)
    await Client.shutdown(2000)
    expect(events).toEqual(["after opt-in"])
  } finally {
    await Client.shutdown()
  }
})

test("account policy vetoes PostHog retries and later flushes for every event and alias", async () => {
  const attempts: string[][] = []
  let allowed = true
  let checks = 0
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      attempts.push((await request.json()).batch.map((message: { event: string }) => message.event))
      allowed = false
      return new Response(null, { status: 503 })
    },
  })
  Client.init("", {
    host: server.url.origin,
    fetchRetryDelay: 0,
    policy: async () => {
      checks++
      return allowed ? () => allowed : undefined
    },
  })
  Client.setEnabled(true)
  try {
    const client = Client.getClient()!
    expect(Telemetry.track("startup", undefined, Telemetry.neutral)).toBe(true)
    expect(Telemetry.track("operation", undefined, { ...Telemetry.neutral, organization: "org" })).toBe(true)
    Client.alias("account", "machine")
    await client.flush()
    expect(checks).toBe(2)
    expect(attempts).toEqual([["startup", "operation", "$create_alias"]])

    expect(Telemetry.track("shutdown", undefined, Telemetry.neutral)).toBe(true)
    Client.alias("account", "machine")
    await Client.shutdown(2000)
    expect(checks).toBe(3)
    expect(attempts).toHaveLength(1)
  } finally {
    await Client.shutdown()
  }
})
