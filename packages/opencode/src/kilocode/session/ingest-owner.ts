import { createHash } from "node:crypto"
import { Effect } from "effect"
import type { SessionID } from "@/session/schema"
import { NotFoundError, type Storage } from "@/storage/storage"

const key = (sessionId: string) => ["session-ingest-owner", createHash("sha256").update(sessionId).digest("hex")]

export function readIngestOwner(storage: Storage.Interface, sessionId: string) {
  return storage.read<unknown>(key(sessionId)).pipe(
    Effect.map((value) => (typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : undefined)),
    Effect.orElseSucceed(() => undefined),
  )
}

export function hasIngestOwnerRecord(storage: Storage.Interface, sessionId: string) {
  return storage.read<unknown>(key(sessionId)).pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => error instanceof NotFoundError,
      () => Effect.succeed(false),
    ),
  )
}

export function writeIngestOwner(storage: Storage.Interface, sessionId: string, owner: string) {
  if (!/^[0-9a-f]{64}$/.test(owner)) return Effect.void
  return storage.write(key(sessionId), owner).pipe(Effect.ignore)
}

export function forgetIngestOwner(storage: Storage.Interface, sessionId: string) {
  return storage.remove(key(sessionId)).pipe(Effect.ignore)
}

export const bindIngestOwner = Effect.fnUntraced(function* (
  storage: Storage.Interface,
  sessionId: SessionID,
  sourceId: SessionID | undefined,
  capturedOwner: () => Promise<string | undefined>,
) {
  const owner = yield* Effect.tryPromise(capturedOwner).pipe(Effect.orElseSucceed(() => undefined))
  if (owner === undefined) return
  if (sourceId !== undefined && (yield* readIngestOwner(storage, sourceId)) !== owner) return
  yield* storage.write(key(sessionId), owner).pipe(Effect.ignore)
})
