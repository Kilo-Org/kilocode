import { expect, test } from "bun:test"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { Auth } from "@/auth"
import { createSessionIngestWriter } from "@/kilo-sessions/session-ingest-writer"
import { sessionOrganization } from "@/kilocode/permission/managed-context"
import { cumulativeDiffProducer, personalDiffProducer } from "@/kilocode/session-portability/diff-provenance"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { TestConfig } from "../../fixture/config"

const sessionID = SessionID.descending()
const personal = personalDiffProducer("fixture-personal")
const other = personalDiffProducer("fixture-other")

function step(from: string, snapshot: string, subject?: string, source = sessionID): SessionV1.Part[] {
  const messageID = MessageID.ascending()
  return [
    { id: PartID.ascending(), sessionID, messageID, type: "step-start", snapshot: from },
    {
      id: PartID.ascending(),
      sessionID,
      messageID,
      type: "step-finish",
      snapshot,
      reason: "stop",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      ...(subject && { diffProducer: { sessionID: source, from, subject } }),
    },
  ]
}

test("certifies only complete, contiguous history produced by one account", () => {
  const first = step("first", "second", personal)
  expect(cumulativeDiffProducer(sessionID, [{ parts: first }, { parts: step("second", "third", personal) }])).toBe(
    personal,
  )
  for (const parts of [
    step("second", "third"),
    step("second", "third", other),
    step("other start", "third", personal),
    step("second", "third", personal, SessionID.descending()),
  ]) {
    expect(cumulativeDiffProducer(sessionID, [{ parts: first }, { parts }])).toBeUndefined()
  }
})

test("invalid session metadata and an untrusted org URL are not personal provenance", async () => {
  const org = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
  const config = TestConfig.make()
  const untrusted = TestConfig.make({
    get: () => Effect.succeed({ provider: { kilo: { api: `https://foreign.invalid/api/organizations/${org}` } } }),
  })
  const scopes = await Effect.runPromise(
    Auth.Service.use((auth) =>
      Effect.all([
        sessionOrganization(auth, config),
        sessionOrganization(auth, config, 0),
        sessionOrganization(auth, config, "not-a-uuid"),
        sessionOrganization(auth, untrusted),
      ]),
    ).pipe(Effect.provide(Auth.defaultLayer)),
  )
  expect(scopes).toEqual([null, undefined, undefined, undefined])
})

test("checks the producer only after the final config read and does not send on a retired lease", async () => {
  let subject: string | undefined = "fixture-personal"
  const requests: string[] = []
  const writer = createSessionIngestWriter({
    credential: async () => ({ token: "fixture-uts", currentSubject: () => subject }),
    notice: () => {},
    request: async (url) => {
      requests.push(url)
      return new Response(null, { status: 200 })
    },
  })
  const client = await writer.client("development", "http://localhost:8821")
  if (!client) throw new Error("fixture lease was unavailable")
  expect(await writer.authorizesPersonalDiff(client, personal, async () => null)).toBe(true)
  expect(await writer.authorizesPersonalDiff(client, personal, async () => undefined)).toBe(false)
  const config = Promise.withResolvers<null>()
  const check = writer.authorizesPersonalDiff(client, personal, () => config.promise)
  subject = undefined
  config.resolve(null)
  expect(await check).toBe(false)
  await expect(client.fetch(`${client.url}/api/session/${sessionID}/ingest`, { method: "POST" })).rejects.toThrow(
    "account changed",
  )
  expect(requests).toEqual([])
})
