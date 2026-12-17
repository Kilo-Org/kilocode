// kilo_mirror: packages/core/src/database/v1-migration.bun.ts
// The conversion of a Kilo v1 session store in place, once the user confirmed the move (host composition, rung 2). It is
// a Kilo-owned copy of the `run` loop of upstream's V1 migration and reuses its `transformSession` unchanged. What it
// adds to that loop:
// - Only the sessions the user chose (all, those since a date, or none), each with its whole tree of parents and children.
// - A session that keeps failing is tried again, then skipped and recorded with its reason, and the run goes on.
// - Progress after each batch, with the ids of the sessions that landed.
// - The v1 event journal is cleared in short transactions sized to a time budget, not in one transaction that blocks
//   every other writer for as long as tens of gigabytes take. A watermark taken before the first delete keeps the later
//   transactions to the journal as it was, so an event the server writes meanwhile is never deleted.
// - The Kilo steps: hidden and transient text parts stay out of the model context, a v1 workspace id is dropped, and
//   the editor context of a VS Code prompt moves into the message metadata. Logins are kept.
// Left out on purpose: the import of an `opencode-next.db` (no Kilo build writes one), and upstream's module state and
// status endpoint (clients read `kilocode.migration`). Upstream's startup conversion is off in every server the host
// starts (./server-process.ts), so this is the only code that converts a Kilo v1 store.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md.
export * as MigrationEngine from "./engine"

import { Database } from "@opencode/core/database/database"
import { storedAbsolutePath } from "@opencode/core/database/path"
import { V1Migration } from "@opencode/core/database/v1-migration"
import { EventSequenceTable } from "@opencode/core/event/sql"
import { KVTable } from "@opencode/core/kv/sql"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionSchema } from "@opencode/core/session/schema"
import { SessionMessageTable, SessionTable } from "@opencode/core/session/sql"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { eq, sql } from "drizzle-orm"
import { Cause, Duration, Effect, Exit, Fiber, Option, Semaphore } from "effect"
import path from "node:path"
import { MigrationInventory } from "./inventory"

export type Skipped = KiloMigrationRpc.Report["sessions"]["skipped"][number]
/** A converted session whose history the transform couldn't read whole: its title and each warning's count. */
export type Incomplete = { readonly title?: string; readonly reasons: Readonly<Record<string, number>> }

export type Progress =
  /** Rows of the v1 event journal deleted so far in this run. */
  | { readonly phase: "journal"; readonly deleted: number }
  /** Chosen sessions done (converted or skipped) out of all chosen, and the sessions that landed since the last batch. */
  | {
      readonly phase: "sessions"
      readonly done: number
      readonly total: number
      readonly skipped: number
      readonly sessionIDs: readonly string[]
    }

export type Options = {
  readonly sessions: KiloMigrationRpc.SessionChoice
  /** Runs after each batch and each journal transaction; the run waits for it. */
  readonly onProgress?: (progress: Progress) => Effect.Effect<void>
  /** Tries per session before it is skipped. */
  readonly attempts?: number
  /** Wait before the second try; it grows with each try. */
  readonly retryDelay?: Duration.Input
  /** Time one journal transaction may take, in milliseconds; the next batch is sized from it. */
  readonly budget?: number
  /** Sessions per progress batch, unless a second passes first. */
  readonly batch?: number
}

export type Result = {
  /** The sessions the user chose; those not skipped are converted. */
  readonly selected: number
  /** The sessions the user did not choose; they stay in the v1 tables and the backup. */
  readonly left: number
  readonly skipped: readonly Skipped[]
  /** The converted sessions the transform warned about (`invalid-message`, `invalid-part`, `orphan-part`), by id. */
  readonly incomplete: Readonly<Record<string, Incomplete>>
}

type Services = Database.Service | Global.Service | Project.Service | FSUtil.Service
type Db = Database.Interface["db"]
/** A connection or an open transaction: the helpers below run in both. */
type Query = Db | Parameters<Parameters<Db["transaction"]>[0]>[0]
type State = { readonly phase: "sessions"; readonly cursor?: string } | { readonly phase: "completed" }
type Kilo = {
  readonly journal?: number
  readonly skipped: readonly Skipped[]
  readonly incomplete?: Readonly<Record<string, Incomplete>>
}
type Row = {
  readonly id: string
  readonly project_id: string
  readonly directory: string
  readonly path: string | null
  readonly title: string | null
  readonly time_updated: number
  readonly imported: number
}
type Owner = { readonly project: Project.Resolved; readonly path: string }
type Placement = { readonly projectID: string; readonly directory: string; readonly owner?: Owner }

const lock = Semaphore.makeUnsafe(1)
/** Upstream's cursor, so upstream's status endpoint and a later upstream run agree with this one. */
const STATE_KEY = "migration.v1-v2"
/** What upstream's cursor has no room for: the journal watermark and the skipped sessions. */
const KILO_KEY = "kilocode.migration.v1-v2"
const BATCH = 25
const BATCH_MS = 1_000
const REASON_LENGTH = 1_000
const MAX_CHUNK = 64

/**
 * Converts the chosen v1 sessions of the store in place and returns what moved. A stopped run picks up where it
 * stopped: the journal from its watermark, the sessions from upstream's cursor, which each session's transaction moves
 * together with its rows, so a session is never converted twice. A store already done returns at once.
 */
export function run(options: Options): Effect.Effect<Result, never, Services> {
  return lock.withPermit(
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const global = yield* Global.Service
      if (!(yield* hasLegacySessions(db))) return { selected: 0, left: 0, skipped: [], incomplete: {} }
      const sessions = yield* db.all<MigrationInventory.Session & { parent_id: string | null }>(
        sql`SELECT id, parent_id, time_created AS created, time_updated AS updated FROM session`,
      )
      const selected = choose(sessions, options.sessions)
      const result = (kilo: Kilo) => ({
        selected: selected.size,
        left: sessions.length - selected.size,
        skipped: kilo.skipped,
        incomplete: kilo.incomplete ?? {},
      })
      const state = yield* readState(db)
      if (state?.phase === "completed") return result(yield* readKilo(db))
      const now = Date.now()
      yield* db.run(sql`
          INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, time_active, sandboxes)
          VALUES (${Project.ID.global}, ${path.parse(global.data).root}, ${now}, ${now}, ${now}, '[]')
        `)
      if (state === undefined) yield* clearJournal(db, options)
      yield* convertAll(db, global, selected, options)
      yield* writeState(db, { phase: "completed" })
      return result(yield* readKilo(db))
    }).pipe(Effect.orDie),
  )
}

/** The ids of the chosen sessions (./inventory). */
function choose(sessions: readonly (MigrationInventory.Session & { parent_id: string | null })[], choice: Options["sessions"]) {
  const tree = sessions.map((session) => ({ ...session, parent: session.parent_id ?? undefined, bytes: 0 }))
  return MigrationInventory.chosen(tree, choice)
}

/**
 * Deletes the v1 event journal in transactions of about `budget` milliseconds, yielding between them so the server
 * keeps answering. Event rows range from bytes to megabytes, so the rows a transaction can delete in its budget can't be
 * told from the last one: each transaction deletes small chunks and checks the clock between them, and the chunk size
 * halves after a slow chunk and doubles after a fast one. A pause is then bounded by one chunk, not by a guess. The
 * first transaction records the highest row of the journal; every transaction deletes only rows up to it, and the one
 * that finds nothing left also records upstream's cursor, so a restart in between carries on without touching rows
 * written after the move began.
 */
function clearJournal(db: Db, options: Options) {
  return Effect.gen(function* () {
    const budget = options.budget ?? 50
    const state = { chunk: 16, deleted: 0, done: false }
    while (!state.done) {
      const deleted = yield* db
        .transaction((tx) =>
          Effect.gen(function* () {
            const started = performance.now()
            const kilo = yield* readKilo(tx)
            const mark =
              kilo.journal ?? (yield* tx.get<{ value: number | null }>(sql`SELECT max(rowid) AS value FROM event`))?.value ?? 0
            if (kilo.journal === undefined) yield* writeKilo(tx, { ...kilo, journal: mark })
            const count = { value: 0 }
            // At least one chunk per transaction, so a slow start can't keep the journal from shrinking.
            do {
              const before = performance.now()
              yield* tx.run(sql`
                  DELETE FROM event
                  WHERE rowid IN (SELECT rowid FROM event WHERE rowid <= ${mark} ORDER BY rowid LIMIT ${state.chunk})
                `)
              const changed = (yield* tx.get<{ value: number }>(sql`SELECT changes() AS value`))?.value ?? 0
              count.value += changed
              if (changed < state.chunk) {
                yield* writeState(tx, { phase: "sessions" })
                state.done = true
                break
              }
              const took = performance.now() - before
              if (took > budget / 2) state.chunk = Math.max(1, Math.floor(state.chunk / 2))
              if (took < budget / 8) state.chunk = Math.min(MAX_CHUNK, state.chunk * 2)
            } while (performance.now() - started < budget)
            return count.value
          }),
        )
        .pipe(Effect.orDie)
      state.deleted += deleted
      if (options.onProgress) yield* options.onProgress({ phase: "journal", deleted: state.deleted })
      if (!state.done) yield* breathe
    }
  })
}

/** Walks the sessions from upstream's cursor, newest id first, and converts the chosen ones. */
function convertAll(db: Db, global: Global.Interface, selected: ReadonlySet<string>, options: Options) {
  return Effect.gen(function* () {
    const state = yield* readState(db)
    const start = state?.phase === "sessions" ? state.cursor : undefined
    const projects = new Map(
      (yield* db.all<{ id: string; worktree: string }>(sql`SELECT id, worktree FROM project`)).map((project) => [
        project.id,
        project.worktree,
      ]),
    )
    const lookup = { directories: new Map<string, Owner | undefined>(), timedOut: false }
    const progress = {
      cursor: start,
      done: start === undefined ? 0 : [...selected].filter((id) => id >= start).length,
      skipped: (yield* readKilo(db)).skipped.length,
      batch: [] as string[],
      flushed: Date.now(),
    }
    const flush = Effect.suspend(() => {
      const sessionIDs = progress.batch.splice(0)
      progress.flushed = Date.now()
      if (!options.onProgress) return Effect.void
      return options.onProgress({ phase: "sessions", done: progress.done, total: selected.size, skipped: progress.skipped, sessionIDs })
    })
    while (true) {
      const row = yield* next(db, progress.cursor)
      if (!row) break
      progress.cursor = row.id
      if (!selected.has(row.id)) continue
      const placement = yield* place(row, projects, global, lookup)
      const failure = yield* attempt(convertOne(db, row, placement, projects), options)
      if (failure) {
        yield* skip(db, row, failure)
        progress.skipped++
      } else {
        if (placement.owner && !projects.has(placement.owner.project.id))
          projects.set(placement.owner.project.id, placement.owner.project.canonical)
        progress.batch.push(row.id)
      }
      progress.done++
      if (progress.batch.length >= (options.batch ?? BATCH) || Date.now() - progress.flushed >= BATCH_MS) yield* flush
      yield* breathe
    }
    yield* flush
  })
}

function next(db: Db, cursor: string | undefined) {
  return db.get<Row>(sql`
    SELECT id, project_id, directory, path, title, time_updated,
      EXISTS (SELECT 1 FROM session_v2 WHERE session_v2.id = session.id) AS imported
    FROM session
    ${cursor === undefined ? sql`` : sql`WHERE id < ${cursor}`}
    ORDER BY id DESC LIMIT 1
  `)
}

/**
 * The project and directory a session lands in. A v1 workspace id is not carried (the v2 workspace model is different),
 * so every session of the global project is resolved by its directory.
 */
function place(
  row: Row,
  projects: ReadonlyMap<string, string>,
  global: Global.Interface,
  lookup: { readonly directories: Map<string, Owner | undefined>; timedOut: boolean },
) {
  return Effect.gen(function* () {
    const projectID = projects.has(row.project_id) ? row.project_id : Project.ID.global
    // Legacy ACP sessions can store a cwd relative to an unknown process directory.
    // Use the project worktree instead, and leave the original V1 row intact.
    const directory =
      !row.directory || storedAbsolutePath(row.directory)
        ? row.directory
        : (storedAbsolutePath(projects.get(projectID) ?? path.parse(global.data).root) ?? "")
    const unowned = projectID === Project.ID.global && !row.imported && directory === row.directory
    if (unowned && !lookup.timedOut && !lookup.directories.has(directory)) {
      const resolved = yield* resolveDirectory(directory)
      // One hung directory (e.g. a dead network mount) usually means more; leave the rest under global.
      if (Option.isNone(resolved)) {
        lookup.timedOut = true
        yield* Effect.logWarning("Stopped resolving V1 session directories after a timeout", { directory })
      }
      lookup.directories.set(directory, Option.getOrUndefined(resolved))
    }
    return { projectID, directory, owner: unowned ? lookup.directories.get(directory) : undefined } satisfies Placement
  })
}

/** One session in one transaction, with upstream's cursor moved in the same transaction. */
function convertOne(db: Db, row: Row, placement: Placement, projects: ReadonlyMap<string, string>) {
  return db
    .transaction((tx) =>
      Effect.gen(function* () {
        yield* writeState(tx, { phase: "sessions", cursor: row.id })
        if (placement.projectID !== row.project_id)
          yield* Effect.logWarning("Reassigned V1 session with missing project", { sessionID: row.id, projectID: row.project_id })
        if (placement.directory !== row.directory)
          yield* Effect.logWarning("Replaced relative V1 session directory", {
            sessionID: row.id,
            directory: row.directory,
            resolved: placement.directory,
          })
        const owner = placement.owner
        if (owner && !projects.has(owner.project.id))
          yield* tx
            .insert(ProjectTable)
            .values({
              id: owner.project.id,
              worktree: owner.project.canonical,
              vcs: owner.project.vcs?.type,
              sandboxes: [],
              time_active: row.time_updated,
            })
            .onConflictDoNothing()
            .run()
        yield* tx.run(sql`
            INSERT OR IGNORE INTO session_v2 (
              id, project_id, workspace_id, parent_id, slug, directory, path, title, version, share_url,
              summary_additions, summary_deletions, summary_files, summary_diffs, metadata, cost,
              tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
              revert, permission, agent, model, time_created, time_updated, time_compacting, time_archived
            )
            SELECT
              id, ${owner?.project.id ?? placement.projectID}, NULL, parent_id, slug, ${placement.directory}, ${owner?.path ?? row.path}, title, version, share_url,
              summary_additions, summary_deletions, summary_files, summary_diffs, metadata, cost,
              tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
              revert, NULL, agent, model, time_created, time_updated, time_compacting, time_archived
            FROM session
            WHERE id = ${row.id}
          `)
        const session = yield* tx
          .select()
          .from(SessionTable)
          .where(eq(SessionTable.id, SessionSchema.ID.make(row.id)))
          .get()
        if (!session) return yield* Effect.die(new Error(`Failed to copy V1 session ${row.id}`))
        const messages = yield* tx.all<V1Migration.SourceMessage>(
          sql`SELECT id, session_id, time_created, time_updated, data FROM message WHERE session_id = ${session.id}`,
        )
        const parts = yield* tx.all<V1Migration.SourcePart>(
          sql`SELECT id, message_id, session_id, time_created, time_updated, data FROM part WHERE session_id = ${session.id}`,
        )
        const transformed = V1Migration.transformSession({ session, messages, parts: parts.filter(visible) })
        yield* Effect.forEach(transformed.warnings, (warning) => Effect.logWarning("Skipped V1 migration row", warning))
        // Recorded with the session, so a later run's report still names what this one couldn't read.
        yield* recordWarnings(tx, row, transformed.warnings)
        const contexts = editorContexts(messages)
        yield* tx.delete(SessionMessageTable).where(eq(SessionMessageTable.session_id, session.id)).run()
        yield* Effect.forEach(transformed.messages, (message) =>
          tx
            .insert(SessionMessageTable)
            .values({
              id: SessionMessage.ID.make(message.id),
              session_id: SessionSchema.ID.make(message.session_id),
              type: message.type,
              seq: message.seq,
              time_created: message.time_created,
              time_updated: message.time_updated,
              data: sql`${JSON.stringify(withEditorContext(message, contexts))}`,
            })
            .run(),
        )
        yield* tx
          .update(SessionTable)
          .set({ ...transformed.session, time_updated: session.time_updated })
          .where(eq(SessionTable.id, session.id))
          .run()
        yield* tx
          .insert(EventSequenceTable)
          .values({ aggregate_id: session.id, seq: transformed.watermark })
          .onConflictDoUpdate({
            target: EventSequenceTable.aggregate_id,
            set: { seq: transformed.watermark, owner_id: null },
          })
          .run()
      }),
    )
    .pipe(Effect.orDie)
}

/**
 * Kilo v1 never sent ignored text parts or its transient progress parts (`kilocode.lifecycle`, such as "Initializing
 * snapshot…") to the model, and a crash can leave the latter behind; upstream's transform keeps every assistant text
 * part. A part whose JSON can't be read stays for the transform, which skips and reports it.
 */
function visible(part: V1Migration.SourcePart) {
  const value = parse(part.data)
  if (!value || value.type !== "text") return true
  const metadata = value.metadata
  const transient =
    typeof metadata === "object" && metadata !== null && "kilocode.lifecycle" in metadata
      ? metadata["kilocode.lifecycle"] === "transient"
      : false
  return !(value.ignored === true || value.ignored === 1 || transient)
}

/** The editor context (open files, active file, shell) the VS Code client sent with each v1 prompt, by message id. */
function editorContexts(messages: readonly V1Migration.SourceMessage[]) {
  return new Map(
    messages.flatMap((message) => {
      const context = parse(message.data)?.editorContext
      return context === undefined || context === null ? [] : [[message.id, context] as const]
    }),
  )
}

/** The v2 user message has no field for the editor context, so it moves to the metadata under `kilocode.editorContext`. */
function withEditorContext(message: V1Migration.TransformResult["messages"][number], contexts: ReadonlyMap<string, unknown>) {
  const context = message.type === "user" ? contexts.get(message.id) : undefined
  if (context === undefined) return message.data
  const metadata = message.data.metadata
  return {
    ...message.data,
    metadata: { ...(typeof metadata === "object" && metadata !== null ? metadata : {}), "kilocode.editorContext": context },
  }
}

function parse(data: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(data)
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/**
 * Runs one session's conversion up to `attempts` times; a failed try rolls its transaction back. Returns the cause of
 * the last failure, or undefined when a try succeeded. An interruption is never retried.
 */
function attempt(convert: Effect.Effect<void>, options: Options) {
  const attempts = Math.max(1, options.attempts ?? 3)
  const delay = Duration.fromInputUnsafe(options.retryDelay ?? "200 millis")
  const go = (tried: number): Effect.Effect<Cause.Cause<never> | undefined> =>
    Effect.exit(convert).pipe(
      Effect.flatMap((exit) => {
        if (Exit.isSuccess(exit)) return Effect.succeed(undefined)
        if (Cause.hasInterrupts(exit.cause)) return Effect.failCause(exit.cause)
        if (tried >= attempts) return Effect.succeed(exit.cause)
        return Effect.sleep(Duration.times(delay, tried)).pipe(Effect.andThen(go(tried + 1)))
      }),
    )
  return go(1)
}

/** Records the transform's warnings of one session, replacing what an earlier try of it recorded. */
function recordWarnings(tx: Query, row: Row, warnings: readonly V1Migration.Warning[]) {
  return Effect.gen(function* () {
    const kilo = yield* readKilo(tx)
    const recorded = kilo.incomplete ?? {}
    if (warnings.length === 0 && !(row.id in recorded)) return
    const others = Object.fromEntries(Object.entries(recorded).filter(([id]) => id !== row.id))
    const reasons = Object.fromEntries(
      [...new Set(warnings.map((warning) => warning.reason))].map((reason) => [
        reason,
        warnings.filter((warning) => warning.reason === reason).length,
      ]),
    )
    const entry = { ...(row.title ? { title: row.title } : {}), reasons }
    yield* writeKilo(tx, { ...kilo, incomplete: warnings.length > 0 ? { ...others, [row.id]: entry } : others })
  })
}

/** Moves upstream's cursor past a session that kept failing and records it, in one transaction. */
function skip(db: Db, row: Row, cause: Cause.Cause<never>) {
  const reason = errorText(Cause.squash(cause)).slice(0, REASON_LENGTH)
  return Effect.logWarning("Skipped V1 session after repeated failures", { sessionID: row.id, reason }).pipe(
    Effect.andThen(
      db.transaction((tx) =>
        Effect.gen(function* () {
          yield* writeState(tx, { phase: "sessions", cursor: row.id })
          const kilo = yield* readKilo(tx)
          const entry = { sessionID: row.id, ...(row.title ? { title: row.title } : {}), reason }
          yield* writeKilo(tx, { ...kilo, skipped: [...kilo.skipped, entry] })
        }),
      ),
    ),
    Effect.orDie,
  )
}

// V1 grouped non-git sessions under global; V2 resolves an owner for each directory.
// Discovery must not publish adoption events for sessions already stored in V2.
// Any failure keeps the session under global. The lookup runs detached so a filesystem or git call
// that ignores interruption cannot stall the migration; Option.none means it timed out.
function resolveDirectory(directory: string) {
  return Effect.gen(function* () {
    const fiber = yield* Effect.forkDetach(
      Effect.gen(function* () {
        if (!directory) return
        const fs = yield* FSUtil.Service
        const normalized = yield* fs
          .realPath(path.resolve(FSUtil.windowsPath(directory)))
          .pipe(Effect.orElseSucceed(() => undefined))
        if (!normalized || !(yield* fs.isDir(normalized))) return
        const projects = yield* Project.Service
        const project = yield* projects.resolve(AbsolutePath.make(normalized), { persist: false })
        return {
          project,
          path: path.relative(project.directory, normalized).replaceAll("\\", "/"),
        }
      }),
    )
    const result = yield* Fiber.join(fiber).pipe(
      Effect.catchDefect((defect) =>
        Effect.logWarning("Failed to resolve V1 session directory", { directory, defect }).pipe(Effect.as(undefined)),
      ),
      Effect.timeoutOption("5 seconds"),
    )
    if (Option.isNone(result)) yield* Effect.forkDetach(Fiber.interrupt(fiber))
    return result
  })
}

/** Lets the event loop run other work, such as the server's requests, between two blocking SQLite calls. */
const breathe = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)))

function errorText(input: unknown): string {
  if (!(input instanceof Error)) return String(input)
  const cause = input.cause
  return cause === undefined ? input.message : `${input.message}\nCaused by: ${errorText(cause)}`
}

function readState(db: Query) {
  return db
    .select({ value: KVTable.value })
    .from(KVTable)
    .where(eq(KVTable.key, STATE_KEY))
    .get()
    .pipe(
      Effect.map((row) => parseState(row?.value)),
      Effect.orDie,
    )
}

function parseState(input: unknown): State | undefined {
  if (!input || typeof input !== "object" || !("phase" in input)) return
  if (input.phase === "completed") return { phase: "completed" }
  if (input.phase !== "sessions") return
  if (!("cursor" in input) || input.cursor === undefined) return { phase: "sessions" }
  if (typeof input.cursor === "string") return { phase: "sessions", cursor: input.cursor }
}

function writeState(db: Query, value: State) {
  return upsert(db, STATE_KEY, value)
}

function readKilo(db: Query) {
  return db
    .select({ value: KVTable.value })
    .from(KVTable)
    .where(eq(KVTable.key, KILO_KEY))
    .get()
    .pipe(
      Effect.map((row): Kilo => {
        const value = row?.value
        if (!value || typeof value !== "object") return { skipped: [] }
        const journal = "journal" in value && typeof value.journal === "number" ? value.journal : undefined
        const skipped = "skipped" in value && Array.isArray(value.skipped) ? (value.skipped as Skipped[]) : []
        const incomplete =
          "incomplete" in value && typeof value.incomplete === "object" && value.incomplete !== null
            ? (value.incomplete as Record<string, Incomplete>)
            : undefined
        return { ...(journal === undefined ? {} : { journal }), skipped, ...(incomplete ? { incomplete } : {}) }
      }),
      Effect.orDie,
    )
}

function writeKilo(db: Query, value: Kilo) {
  return upsert(db, KILO_KEY, value)
}

function upsert(db: Query, key: string, value: State | Kilo) {
  return db
    .insert(KVTable)
    .values({ key, value })
    .onConflictDoUpdate({ target: KVTable.key, set: { value, time_updated: Date.now() } })
    .run()
    .pipe(Effect.orDie)
}

function hasLegacySessions(db: Db) {
  return db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session'`).pipe(
    Effect.map((row) => row !== undefined),
    Effect.orDie,
  )
}
