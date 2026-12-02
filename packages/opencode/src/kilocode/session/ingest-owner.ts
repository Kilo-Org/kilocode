import { createHash } from "node:crypto"
import { Effect } from "effect"
import type { SessionID } from "@/session/schema"
import type { Storage } from "@/storage/storage"
import { serveAccount } from "../account/serve"

const key = (sessionId: string) => ["session-ingest-owner", createHash("sha256").update(sessionId).digest("hex")]

export function readIngestOwner(storage: Storage.Interface, sessionId: string) {
  return storage.read<unknown>(key(sessionId)).pipe(
    Effect.map((value) => (typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : undefined)),
    Effect.orElseSucceed(() => undefined),
  )
}

export const bindIngestOwner = Effect.fnUntraced(function* (
  storage: Storage.Interface,
  sessionId: SessionID,
  sourceId: SessionID | undefined,
) {
  const owner = yield* Effect.tryPromise(() => serveAccount.sessionIngestOwner()).pipe(
    Effect.orElseSucceed(() => undefined),
  )
  if (owner === undefined) return
  if (sourceId !== undefined && (yield* readIngestOwner(storage, sourceId)) !== owner) return
  yield* storage.write(key(sessionId), owner).pipe(Effect.ignore)
})
