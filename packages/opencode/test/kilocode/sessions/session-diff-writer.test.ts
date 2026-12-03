import { expect, test } from "bun:test"
import { createSessionIngestWriter } from "@/kilo-sessions/session-ingest-writer"

test("each operation lease reaches only its own routes and none survives an account switch", async () => {
  let current = true
  const requests: string[] = []
  const minted: string[] = []
  const writer = createSessionIngestWriter({
    credential: async (_owner, operation) => {
      minted.push(operation)
      return { token: `fixture-${operation}`, owner: "fixture-owner", isCurrent: () => current }
    },
    notice: () => {},
    request: async (url, init) => {
      expect(init.verbose).toBe(false)
      expect(init.tls?.rejectUnauthorized).toBe(true)
      expect(init.redirect).toBe("error")
      requests.push(`${init.method} ${url} ${new Headers(init.headers).get("authorization")}`)
      return new Response(null, { status: 200 })
    },
  })
  expect(await writer.client("development", undefined, "other-owner")).toBeUndefined()
  const write = await writer.client("development", "http://localhost:8821", "fixture-owner")
  const share = await writer.client("development", undefined, "fixture-owner", "share")
  const remove = await writer.client("development", undefined, "fixture-owner", "delete")
  if (!write || !share || !remove) throw new Error("fixture lease was unavailable")
  expect(minted).toEqual(["write", "write", "share", "delete"])
  const session = `${write.url}/api/session/fixture`
  const refused = [
    [write, `${session}/share`, "POST"],
    [write, `${session}/unshare`, "POST"],
    [write, session, "DELETE"],
    [write, `${session}/title`, "PUT"],
    [share, `${session}/ingest`, "POST"],
    [share, `${session}/title`, "POST"],
    [share, `${session}/share`, "DELETE"],
    [share, session, "DELETE"],
    [remove, session, "POST"],
    [remove, `${session}/share`, "DELETE"],
    [remove, `${session}/ingest`, "DELETE"],
    [remove, "https://ingest.kilosessions.ai/api/session/fixture", "DELETE"],
  ] as const
  for (const [client, url, method] of refused) {
    await expect(client.fetch(url, { method })).rejects.toThrow("unexpected destination")
  }
  expect(requests).toEqual([])
  await write.fetch(`${session}/ingest`, { method: "POST" })
  await write.fetch(`${write.url}/api/session`, { method: "POST" })
  await write.fetch(`${session}/title`, { method: "POST" })
  await share.fetch(`${session}/share`, { method: "POST" })
  await share.fetch(`${session}/unshare`, { method: "POST" })
  await remove.fetch(session, { method: "DELETE" })
  expect(requests).toEqual([
    `POST ${session}/ingest Bearer fixture-write`,
    `POST ${write.url}/api/session Bearer fixture-write`,
    `POST ${session}/title Bearer fixture-write`,
    `POST ${session}/share Bearer fixture-share`,
    `POST ${session}/unshare Bearer fixture-share`,
    `DELETE ${session} Bearer fixture-delete`,
  ])
  current = false
  for (const [client, url, method] of [
    [write, `${session}/ingest`, "POST"],
    [share, `${session}/share`, "POST"],
    [remove, session, "DELETE"],
  ] as const) {
    await expect(client.fetch(url, { method })).rejects.toThrow("account changed")
  }
  expect(requests).toHaveLength(6)
})
