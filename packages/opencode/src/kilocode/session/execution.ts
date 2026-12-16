import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { AccountContextError } from "@/kilocode/permission/account-context-wire"
import { activeBinding, admit, matches, type SessionBinding, type WorkPin } from "@/kilocode/permission/managed-context"
import * as Visibility from "@/kilocode/session/visibility"
import type { SessionID } from "@/session/schema"
import type { Storage } from "@/storage/storage"
import type { Database } from "@opencode-ai/core/database/database"
import { and, eq, isNull, sql } from "drizzle-orm"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

type Pin = { binding: WorkPin | null; verified?: true }
type History = { fresh: true } | { organization?: string | null }

const Table = sqliteTable("kilo_session_billing", {
  id: text().$type<SessionID>().primaryKey(),
  source: text().$type<SessionID>(),
  history: text({ mode: "json" }).$type<History>(),
  pin: text({ mode: "json" }).$type<Pin>(),
})

const changed = () =>
  new AccountContextError({
    reason: "session_scope_changed",
    message:
      "This session belongs to a different Kilo account or billing scope. Restore that account and scope, or start a new session.",
  })

const unknown = () =>
  new AccountContextError({
    reason: "session_scope_unknown",
    message:
      "The billing scope of this session could not be verified. Start a new session to use the current organization.",
  })

const unavailable = () =>
  new AccountContextError({
    reason: "execution_unavailable",
    message: "The session billing scope could not be saved or verified. Retry before starting work.",
  })

export const ensureBillingTable = (db: Database.Interface["db"]) =>
  db
    .run(
      `CREATE TABLE IF NOT EXISTS kilo_session_billing (
    id TEXT PRIMARY KEY NOT NULL, source TEXT, history TEXT, pin TEXT
  )`,
    )
    .pipe(Effect.orDie)

export const rememberFresh = (db: Database.Interface["db"], id: SessionID) =>
  db
    .insert(Table)
    .values({ id, history: { fresh: true } })
    .onConflictDoNothing()
    .run()
    .pipe(Effect.orDie, Effect.asVoid)

export const assertUnbound = Effect.fn("SessionBilling.assertUnbound")(function* (
  db: Database.Interface["db"],
  storage: Storage.Interface,
  id: SessionID,
  reserve: boolean,
) {
  const read = (id: SessionID) =>
    db.select().from(Table).where(eq(Table.id, id)).get().pipe(Effect.mapError(unavailable))
  const row = yield* read(id)
  const root = row?.source ?? id
  const saved = row?.source ? yield* read(root) : row
  if (row?.source && !saved) yield* unknown()
  if (saved?.pin?.binding) yield* changed()
  if (saved?.pin) return
  const prior = saved?.history ?? { organization: yield* Visibility.organization(storage, root) }
  if (!("fresh" in prior) && prior.organization !== undefined) yield* changed()
  if (reserve) {
    const pin: Pin =
      "fresh" in prior || prior.organization === null ? { binding: null, verified: true } : { binding: null }
    yield* db
      .insert(Table)
      .values({ id: root, history: prior, pin })
      .onConflictDoUpdate({ target: Table.id, set: { pin }, setWhere: and(isNull(Table.pin), isNull(Table.source)) })
      .run()
      .pipe(Effect.mapError(unavailable))
    const current = yield* read(root)
    if (!current?.pin) yield* unavailable()
    if (current?.pin?.binding) yield* changed()
  }
})

export const make = Effect.fn("SessionBilling.make")(function* (
  db: Database.Interface["db"],
  storage: Storage.Interface,
  auth: Auth.Interface,
  cfg: Config.Interface,
) {
  // This table is private to local execution, not exposed by session events or exports.
  yield* ensureBillingTable(db)

  const read = (id: SessionID) => db.select().from(Table).where(eq(Table.id, id)).get()
  const insert = (value: typeof Table.$inferInsert) => db.insert(Table).values(value).onConflictDoNothing().run()
  const history = (id: SessionID) =>
    Visibility.organization(storage, id).pipe(Effect.map((organization) => ({ organization })))

  const create = Effect.fn("SessionBilling.create")(function* (id: SessionID, source?: SessionID) {
    if (!source) {
      yield* rememberFresh(db, id)
      return
    }
    const parent = yield* read(source)
    if (!parent) yield* insert({ id: source, history: yield* history(source) })
    // Even if no work has started, descendants and their source share the same eventual pin.
    yield* insert({ id, source: parent?.source ?? source })
  }, Effect.orDie)

  const check = Effect.fn("SessionBilling.admit")(function* (id: SessionID): Effect.fn.Return<SessionBinding | null, AccountContextError> {
    const state = yield* admit(auth, cfg)
    const org = state.status === "active" || state.status === "disabled" ? state.organization : null
    const active = activeBinding(state) ?? null
    const binding: WorkPin | null = active
      ? { origin: active.origin, account: active.account, organization: active.organization }
      : null
    const row = yield* read(id).pipe(Effect.mapError(unavailable))
    const root = row?.source ?? id
    const visible = yield* Visibility.organization(storage, root)
    // Read the root billing row after the async visibility check so a concurrent org pin promotion cannot be missed.
    const saved = yield* read(root).pipe(Effect.mapError(unavailable))
    if (row?.source && !saved) return yield* unknown()
    const priorOrg = saved?.history && !("fresh" in saved.history) ? saved.history.organization : undefined
    // Transient local account-store failure: fail retryably for org-scoped sessions, never claim scope changed or write a pin.
    if (state.status === "unavailable") {
      if (saved?.pin?.binding || visible != null || priorOrg != null) return yield* unavailable()
      const unverified = saved?.pin
        ? !saved.pin.verified && visible === undefined
        : !(saved?.history && "fresh" in saved.history) && visible === undefined
      if (unverified) return { anonymous: false }
      return null
    }
    if (visible != null && visible !== org) return yield* changed()
    if (priorOrg != null && priorOrg !== org) return yield* changed()
    if (saved?.pin) {
      // Promote a Personal or pre-upgrade null pin atomically to the active organization before org inference,
      // so later mixed-scope visibility clearing can never allow organization history to fall back to anonymous.
      if (saved.pin.binding === null && binding !== null) {
        yield* db
          .update(Table)
          .set({ pin: { binding, verified: true } })
          .where(and(eq(Table.id, root), sql`json_extract(${Table.pin}, '$.binding') IS NULL`))
          .run()
          .pipe(Effect.mapError(unavailable))
        const updated = yield* read(root).pipe(Effect.mapError(unavailable))
        if (!updated?.pin) return yield* unavailable()
        if (!matches(updated.pin.binding, binding)) return yield* changed()
        return active
      }
      if (!matches(saved.pin.binding, binding ?? undefined)) return yield* changed()
      // Legacy pre-upgrade null pins with cleared/missing visibility stay usable for signed-in and BYOK work,
      // but lack positive Personal provenance to send retained history over the anonymous Kilo Gateway.
      if (saved.pin.binding === null && !saved.pin.verified && visible === undefined) return { anonymous: false }
      return active
    }
    const prior = saved?.history ?? (yield* history(root))
    if (!("fresh" in prior) && prior.organization != null && prior.organization !== org) return yield* changed()

    const verified = binding !== null || "fresh" in prior || prior.organization === null || visible === null
    const pin: Pin = verified ? { binding, verified: true } : { binding }
    yield* db
      .insert(Table)
      .values({ id: root, history: prior, pin })
      .onConflictDoUpdate({ target: Table.id, set: { pin }, setWhere: and(isNull(Table.pin), isNull(Table.source)) })
      .run()
      .pipe(Effect.mapError(unavailable))
    const stored = yield* read(root).pipe(Effect.mapError(unavailable))
    if (!stored?.pin) return yield* unavailable()
    if (!matches(stored.pin.binding, binding ?? undefined)) return yield* changed()
    if (stored.pin.binding === null && !stored.pin.verified && visible === undefined) return { anonymous: false }
    return active
  })

  return { create, check }
})
