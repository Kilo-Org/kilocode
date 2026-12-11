import { Effect, Schema } from "effect"
import { Pull } from "./pull"
import { AssetMapping, Page, State, decode, deletedMessage, digest, fail, sameTenant, type Failure } from "./protocol"
import type { Store } from "./store"

export const sessionUrl = (c: Store.Consent, sessionID: string) =>
  `${c.destination}/v1/sessions/${encodeURIComponent(sessionID)}`

const blobHash = /^[0-9a-f]{64}$/
// Far above any real session (the service caps a session's entity count); it only stops a looping cursor.
const maxPages = 10_000

export function snapshotReader(
  authenticated: (c: Store.Consent, url: string, method?: string, body?: string) => Effect.Effect<unknown, Failure>,
  authenticatedBytes: (c: Store.Consent, url: string) => Effect.Effect<Uint8Array, Failure>,
) {
  const decodeText = (bytes: Uint8Array) =>
    Effect.try({
      try: () => JSON.parse(new TextDecoder().decode(bytes)) as unknown,
      catch: () => fail("invalid_response", "The sync service returned an invalid response"),
    })

  // The hash comes from the service; it is checked before it becomes part of the authenticated request path.
  const readBlob = Effect.fn(function* (c: Store.Consent, url: string, blob: { hash: string; bytes: number }) {
    if (!blobHash.test(blob.hash)) return yield* fail("invalid_response", "The sync service returned an invalid blob")
    const bytes = yield* authenticatedBytes(c, `${url}/blobs/${blob.hash}`)
    if (bytes.byteLength !== blob.bytes || digest(bytes) !== blob.hash)
      return yield* fail("asset_error", "A synced blob did not match its content hash")
    return bytes
  })

  const readState = Effect.fn("SessionSync.readState")(function* (c: Store.Consent, sessionID: string, join = true) {
    const url = sessionUrl(c, sessionID)
    let state = yield* authenticated(c, url).pipe(
      Effect.flatMap((value) => decode(State, value)),
      Effect.catch((error) =>
        error.code === "session_deleted" ? Effect.fail(fail("session_deleted", deletedMessage)) : Effect.fail(error),
      ),
    )
    if (state.sessionID !== sessionID)
      return yield* fail("invalid_response", "The sync service returned another session")
    if (state.deleted) return yield* fail("session_deleted", deletedMessage)
    if (state.creatorID !== c.user_id || !sameTenant(state.tenant, { type: c.tenant_type, id: c.tenant_id }))
      return yield* fail("source_conflict", "The cloud session belongs to another producer or account")
    const joined =
      state.sources === undefined
        ? state.sourceID === c.source_id
        : state.sources.some((source) => source.sourceID === c.source_id)
    if (join && !joined) {
      state = yield* authenticated(
        c,
        url,
        "PUT",
        JSON.stringify({ version: 1, sourceID: c.source_id, client: "cli" }),
      ).pipe(
        Effect.flatMap((value) => decode(State, value)),
        Effect.catch((error) =>
          error.code === "session_deleted" ? Effect.fail(fail("session_deleted", deletedMessage)) : Effect.fail(error),
        ),
      )
      if (state.deleted) return yield* fail("session_deleted", deletedMessage)
    }
    return state as Extract<State, { deleted: false }>
  })

  const downloadEntities = Effect.fn("SessionSync.downloadEntities")(function* (
    c: Store.Consent,
    sessionID: string,
    state: Extract<State, { deleted: false }>,
    transcriptOnly = false,
  ) {
    const url = sessionUrl(c, sessionID)
    const entities: Pull.ResolvedEntity[] = []
    const blobs: { hash: string; bytes: number; data: Uint8Array; mime?: string; messageID?: string }[] = []
    let cursor: string | null = null
    let revision: number | undefined
    let position = state.position
    const seen = new Set<string>()
    while (true) {
      const query = new URLSearchParams({ limit: "100" })
      if (cursor) query.set("cursor", cursor)
      if (revision !== undefined) query.set("revision", String(revision))
      const page = yield* authenticatedBytes(c, `${url}/entities?${query.toString()}`).pipe(
        Effect.flatMap(decodeText),
        Effect.flatMap((value) => decode(Page, value)),
      )
      if (page.sessionID !== sessionID)
        return yield* fail("invalid_response", "The sync service returned another session")
      if (revision === undefined) {
        revision = page.revision
        position = page.position
      }
      const entries = transcriptOnly
        ? page.entities.filter((entity) => entity.kind === "message" || entity.kind === "message-part")
        : page.entities
      for (const entity of entries) {
        if ("value" in entity) {
          entities.push({ kind: entity.kind, id: entity.id, value: entity.value, sourceID: entity.sourceID })
          continue
        }
        const bytes = yield* readBlob(c, url, entity.blob)
        const value = yield* decodeText(bytes)
        const parsed = yield* decode(Schema.Json, value)
        entities.push({ kind: entity.kind, id: entity.id, value: parsed, sourceID: entity.sourceID })
      }
      if (!page.next) break
      if (seen.has(page.next) || seen.size >= maxPages)
        return yield* fail("invalid_response", "The sync service repeated an entity cursor")
      seen.add(page.next)
      cursor = page.next
    }
    for (const entity of entities) {
      if (entity.kind !== "asset") continue
      const mapping = Schema.decodeUnknownOption(AssetMapping)(entity.value)
      if (mapping._tag === "None") continue
      const data = yield* readBlob(c, url, mapping.value.blob)
      blobs.push({
        hash: mapping.value.blob.hash,
        bytes: mapping.value.blob.bytes,
        data,
        ...(mapping.value.mime === undefined ? {} : { mime: mapping.value.mime }),
        ...(mapping.value.entity === undefined ? {} : { messageID: mapping.value.entity.id.split("/")[0]! }),
      })
    }
    return { state, snapshot: Pull.buildSnapshot(entities, position), position, blobs }
  })

  const downloadSnapshot = Effect.fn("SessionSync.downloadSnapshot")(function* (c: Store.Consent, sessionID: string) {
    const state = yield* readState(c, sessionID)
    return yield* downloadEntities(c, sessionID, state)
  })

  return { readState, downloadEntities, downloadSnapshot }
}
