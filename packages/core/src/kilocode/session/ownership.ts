export * as SessionOwnershipStore from "./ownership.js"

import { eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { Ownership } from "@opencode/schema/kilocode/session-ownership"
import type { Database } from "../../database/database.js"
import type { SessionSchema } from "../../session/schema.js"
import { SessionTable } from "../../session/sql.js"

// Internal storage in session_v2.metadata keeps ownership out of public metadata without a DB migration.
export const metadataKey = "$kilocode_ownership"
const decodeOwnership = Schema.decodeUnknownOption(Ownership)

export function readStored(metadata: SessionSchema.Metadata | null | undefined): {
  readonly ownership: Ownership | undefined
  readonly metadata: SessionSchema.Metadata | undefined
} {
  if (!metadata) return { ownership: undefined, metadata: undefined }
  if (!Object.hasOwn(metadata, metadataKey)) return { ownership: undefined, metadata }
  const ownership = Option.getOrUndefined(decodeOwnership(metadata[metadataKey]))
  const rest = Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== metadataKey))
  return { ownership, metadata: Object.keys(rest).length > 0 ? rest : undefined }
}

export function writeStored(
  metadata: SessionSchema.Metadata | null | undefined,
  ownership: Ownership | undefined,
): SessionSchema.Metadata | null {
  if (!ownership && (!metadata || !Object.hasOwn(metadata, metadataKey))) return metadata ?? null
  const clean = Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => key !== metadataKey))
  const next = ownership ? { ...clean, [metadataKey]: ownership } : clean
  return Object.keys(next).length > 0 ? next : null
}

export const read = Effect.fn("SessionOwnership.read")(function* (
  db: Database.Interface["db"],
  sessionID: SessionSchema.ID,
) {
  const row = yield* db
    .select({ metadata: SessionTable.metadata })
    .from(SessionTable)
    .where(eq(SessionTable.id, sessionID))
    .get()
    .pipe(Effect.orDie)
  return readStored(row?.metadata).ownership
})
