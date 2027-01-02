import { expect, test } from "bun:test"
import { createSessionIngestWriter } from "@/kilo-sessions/session-ingest-writer"

test("normalizes configured session ingest origins before comparing", async () => {
  const notices: string[] = []
  const writer = createSessionIngestWriter({
    credential: async () => ({ token: "fixture-uts", owner: "fixture-owner", isCurrent: () => true }),
    notice: (message) => {
      notices.push(message)
    },
  })
  const client = await writer.client("development", "http://localhost:8821/", "fixture-owner")
  expect(client?.url).toBe("http://localhost:8821")
  expect(notices).toEqual([])
  expect(await writer.client("development", "http://localhost:9999/", "fixture-owner")).toBeUndefined()
  expect(notices).toHaveLength(1)
  expect(await writer.client("development", "not a url", "fixture-owner")).toBeUndefined()
  expect(notices).toHaveLength(1)
})

test("an upload lease cannot authorize other session operations or survive an account switch", async () => {
  let current = true
  const requests: string[] = []
  const writer = createSessionIngestWriter({
    credential: async () => ({ token: "fixture-uts", owner: "fixture-owner", isCurrent: () => current }),
    notice: () => {},
    request: async (url, init) => {
      expect(init.verbose).toBe(false)
      expect(init.tls?.rejectUnauthorized).toBe(true)
      requests.push(url)
      return new Response(null, { status: 200 })
    },
  })
  expect(await writer.client("development", undefined, "other-owner")).toBeUndefined()
  const client = await writer.client("development", "http://localhost:8821", "fixture-owner")
  if (!client) throw new Error("fixture lease was unavailable")
  const session = `${client.url}/api/session/fixture`
  for (const suffix of ["share", "unshare", "title"]) {
    await expect(client.fetch(`${session}/${suffix}`, { method: "POST" })).rejects.toThrow("unexpected destination")
  }
  await expect(client.fetch(session, { method: "DELETE" })).rejects.toThrow("unexpected destination")
  expect((await client.fetch(`${session}/ingest`, { method: "POST" })).status).toBe(200)
  expect((await client.fetch(`${client.url}/api/session`, { method: "POST" })).status).toBe(200)
  current = false
  await expect(client.fetch(`${session}/ingest`, { method: "POST" })).rejects.toThrow("account changed")
  expect(requests).toEqual([`${session}/ingest`, `${client.url}/api/session`])
})
