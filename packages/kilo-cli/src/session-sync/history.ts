import type { KiloSessionSync } from "@kilocode/kilo-plugin"
import type { KiloSessionHistoryRpc } from "@opencode/schema/kilocode/session-history"
import { Effect, Schema, type Semaphore } from "effect"
import { sql } from "drizzle-orm"
import { decode, digest, fail, request, requestBytes, sameTenant, Tenant } from "./protocol"
import type { Pull } from "./pull"
import { Store } from "./store"
import { snapshotReader } from "./snapshot"
import { historySource } from "./history-binding"

export type HistoryPull = {
  consent: Store.Consent
  project?: { id: string; directory: string }
  reader: ReturnType<typeof snapshotReader>
  check: Effect.Effect<unknown, { code: string; message: string }>
}

type Resume = (
  input: { sessionID: string; directory: string; models?: readonly { providerID: string; id: string }[] },
  source: HistoryPull,
) => Effect.Effect<{ sessionID: string }, { code: string; message: string }>

export function createHistory(db: Store.DB, resume: Resume, lock: Semaphore.Semaphore): KiloSessionSync.History {
  const open = Effect.fn(function* (
    input: { directory: string; scope?: string },
    access: KiloSessionSync.HistoryAccess,
  ) {
    const account = yield* access
    const directory = yield* Store.canonical(input.directory)
    const consent: Store.Consent = {
      directory,
      enabled: 0,
      last_success: null,
      destination: account.destination,
      local: Number(account.destination.startsWith("http:")),
      user_id: account.userID,
      organization_id: account.organizationID,
      tenant_id: account.organizationID ?? account.userID,
      tenant_type: account.organizationID ? "organization" : "user",
      source_id: "", // Read-only operations do not join a source.
    }
    const scope = yield* historyScope(consent, input.scope)
    const check = access.pipe(
      Effect.flatMap((now) =>
        now.userID === account.userID &&
        now.organizationID === account.organizationID &&
        now.destination === account.destination
          ? Effect.void
          : Effect.fail(fail("account_changed", "The active account changed. Reopen session history.")),
      ),
    )
    const reader = snapshotReader(
      (_, url, method, body) => request(url, account.token, method, body),
      (_, url) => requestBytes(url, account.token),
    )
    return { consent, check, scope, reader, token: account.token }
  })
  return {
    list: Effect.fn(function* (input, access) {
      const current = yield* open(input, access)
      const seen = new Set<string>()
      let cursor = input.cursor
      while (true) {
        const bytes = yield* requestBytes(listURL(current.consent, cursor), current.token)
        const page = yield* historyPage(new TextDecoder().decode(bytes), current.consent, current.scope)
        const ids = JSON.stringify(page.sessions.map((session) => session.sessionID))
        const local = yield* db
          .all<{ id: string }>(sql`SELECT id FROM session_v2 WHERE id IN (SELECT value FROM json_each(${ids}))`)
          .pipe(Effect.orDie)
        const localIDs = new Set(local.map((session) => session.id))
        const sessions = page.sessions.filter((session) => !localIDs.has(session.sessionID))
        yield* current.check
        if (sessions.length || !page.nextCursor) return { ...page, sessions }
        if (seen.has(page.nextCursor)) return yield* fail("invalid_response", "The service repeated a history cursor.")
        seen.add(page.nextCursor)
        cursor = page.nextCursor
      }
    }),
    preview: Effect.fn(function* (input, access) {
      const current = yield* open(input, access)
      const state = yield* current.reader.readState(current.consent, input.sessionID, false)
      const downloaded = yield* current.reader.downloadEntities(current.consent, input.sessionID, state, true)
      yield* current.check
      return previewMessages(downloaded.snapshot)
    }),
    continueLocal: Effect.fn(function* (input, access, models) {
      const current = yield* open(input, access)
      const local = yield* db.get(sql`SELECT id FROM session_v2 WHERE id=${input.sessionID}`).pipe(Effect.orDie)
      if (local) return { sessionID: input.sessionID }
      const c = current.consent
      const sourceID = yield* historySource(db, c.directory, c.destination, c.user_id, {
        type: c.tenant_type,
        id: c.tenant_id,
      })
      return yield* resume(
        { directory: current.consent.directory, sessionID: input.sessionID, models },
        { ...current, consent: { ...c, source_id: sourceID }, project: input.project },
      ).pipe(
        Effect.map((result) => ({ sessionID: result.sessionID })),
        Effect.catch((error) =>
          error.code === "already_local" ? Effect.succeed({ sessionID: input.sessionID }) : Effect.fail(error),
        ),
      )
    }, lock.withPermit),
  }
}

const Listing = Schema.Struct({
  version: Schema.Literal(1),
  items: Schema.Array(
    Schema.Struct({
      sessionID: Schema.String,
      tenant: Tenant,
      createdAt: Schema.Number,
      updatedAt: Schema.optional(Schema.Number),
      title: Schema.optional(Schema.NullOr(Schema.String)),
      archived: Schema.optional(Schema.Boolean),
    }),
  ),
  cursor: Schema.NullOr(Schema.String),
})

function historyScope(consent: Store.Consent, expected?: string) {
  const scope = digest(JSON.stringify([consent.destination, consent.user_id, consent.tenant_type, consent.tenant_id]))
  if (expected !== undefined && scope !== expected)
    return Effect.fail(fail("account_changed", "The active account changed. Reopen session history."))
  return Effect.succeed(scope)
}

function listURL(consent: Store.Consent, cursor?: string) {
  const url = new URL("/v1/sessions", consent.destination)
  url.searchParams.set("limit", "50")
  if (cursor) url.searchParams.set("cursor", cursor)
  return url.href
}

const historyPage = Effect.fn(function* (value: string, consent: Store.Consent, scope: string) {
  const page = yield* decode(Schema.fromJsonString(Listing), value)
  const tenant = { type: consent.tenant_type, id: consent.tenant_id }
  // The creator index spans all of the user's tenants, even for an organization grant.
  const sessions = page.items
    .filter((item) => !item.archived && sameTenant(item.tenant, tenant))
    .map((item) => ({
      sessionID: item.sessionID,
      updatedAt: item.updatedAt ?? item.createdAt,
      title: item.title || item.sessionID,
    }))
  return { scope, sessions, nextCursor: page.cursor ?? undefined }
})

const User = Schema.Struct({ type: Schema.Literal("user"), text: Schema.String })
const Assistant = Schema.Struct({
  type: Schema.Literal("assistant"),
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
})
const message = Schema.decodeUnknownOption(Schema.Union([User, Assistant]))

// A preview is for recognizing a conversation; continuing locally imports the complete transcript.
const previewLimit = { messages: 200, characters: 4000 }

function previewMessages(snapshot: Pull.Snapshot): typeof KiloSessionHistoryRpc.Preview.Type {
  return {
    messages: snapshot.messages.slice(-previewLimit.messages).flatMap(({ value }) => {
      const decoded = message(value)
      if (decoded._tag === "None") return []
      const entry = decoded.value
      const text =
        entry.type === "user"
          ? entry.text
          : entry.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n")
      if (!text) return []
      return [
        {
          role: entry.type,
          text: text.length > previewLimit.characters ? `${text.slice(0, previewLimit.characters)}…` : text,
        },
      ]
    }),
  }
}
