export * as KiloMigrationRpc from "./migration.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"
import { NonNegativeInt, optional } from "../schema.js"

// The `kilocode.migration` RPC contract: the machine-wide move of a Kilo v1 install (its session store `kilo.db`, its
// data and config folders) into Kilo v2. One process-global service per server runs it; any Location can call it and
// gets the same answer. Clients import this contract from `@opencode/schema/kilocode/migration` and only define their
// own UX on top. The design is in migration-tracking/technical-notes/v1-to-v2-migration.md.
const portable = Schema.toStandardSchemaV1

/** A UTC timestamp in ISO 8601 form (`2026-12-10T01:30:00.000Z`), readable in `v2-install.json` too. */
export const Time = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/)).annotate({
  identifier: "KiloMigration.Time",
})

/** Bytes on disk, or a count of sessions or files. */
const Count = NonNegativeInt

/**
 * Where the machine is in the move:
 * - `no_v1_data`: the machine had no Kilo v1 data when v2 first started, so there is nothing to move; clients show
 *   nothing.
 * - `pending`: v1 data found and the user has not confirmed yet; clients show their welcome flow.
 * - `backing_up`: the user confirmed; the server copies the v1 data to the backup folder.
 * - `restarting`: the backup passed (or was not asked for); the server restarts on `kilo.db`. Clients reconnect.
 * - `converting`: sessions are being converted in `kilo.db`, batch by batch.
 * - `cleaning`: the move is verified; v1-only files and tables are being removed.
 * - `done`: finished; the report is ready.
 * - `failed`: stopped with an error; see `Status.error`.
 */
export const State = Schema.Literals([
  "no_v1_data",
  "pending",
  "backing_up",
  "restarting",
  "converting",
  "cleaning",
  "done",
  "failed",
]).annotate({ identifier: "KiloMigration.State" })
export type State = typeof State.Type

/** Stable id of a kind of thing the move handles, such as `sessions`, `settings` or `agent-manager`. New ids appear over time. */
export const ItemID = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/)).annotate({
  identifier: "KiloMigration.ItemID",
})

/**
 * - `convert`: rewritten into v2's format, by upstream's converter or a Kilo step.
 * - `carry`: v2 reads it in place, unchanged (settings, skills, agents, commands).
 * - `drop`: not brought over; the report names it, and it stays in the backup.
 */
export const Handling = Schema.Literals(["convert", "carry", "drop"]).annotate({ identifier: "KiloMigration.Handling" })

/** One kind of v1 thing found on this machine. Clients label it from `id` in their own copy. */
export const Item = Schema.Struct({
  id: ItemID,
  handling: Handling,
  count: optional(Count),
  bytes: optional(Count),
  /** The user may leave it out through `Choices.exclude`. */
  optional: Schema.Boolean,
}).annotate({ identifier: "KiloMigration.Item" })
export type Item = typeof Item.Type

/** Which v1 sessions to convert. A session always comes with its parent and child sessions. */
export const SessionChoice = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("since"), since: Time }),
  Schema.Struct({ kind: Schema.Literal("none") }),
]).annotate({ identifier: "KiloMigration.SessionChoice" })
export type SessionChoice = typeof SessionChoice.Type

/** What the user chose on the welcome screen. Sessions not chosen then live only in the backup. */
export const Choices = Schema.Struct({
  sessions: SessionChoice,
  backup: Schema.Boolean,
  /** Ids of optional items to leave out. Only items with `optional: true` are accepted. */
  exclude: optional(Schema.Array(ItemID)),
}).annotate({ identifier: "KiloMigration.Choices" })
export type Choices = typeof Choices.Type

const Sessions = Schema.Struct({
  count: Count,
  /** When the oldest session was created. */
  oldest: optional(Time),
  /** When the most recently used session was last updated. */
  newest: optional(Time),
  /** Bytes of the session rows, messages and parts that would move. The v1 event journal is not counted: it never moves. */
  bytes: Count,
})

/**
 * The Agent Manager worktrees that hold v1 sessions, read from each known project's `.kilo/agent-manager.json`. A
 * worktree whose sessions aren't moved keeps its files but loses their conversation in v2.
 */
export const AgentManager = Schema.Struct({
  /** Worktrees with at least one v1 session: all of them lose a conversation when no session moves. */
  worktrees: Count,
  /** With `since`: the worktrees with at least one v1 session outside that window. */
  outside: optional(Count),
}).annotate({ identifier: "KiloMigration.AgentManager" })
export type AgentManager = typeof AgentManager.Type

/** What `inspect` found. Sizes are what the move copies or converts, never the size of `kilo.db` alone. */
export const Inventory = Schema.Struct({
  state: State,
  sessions: Sessions,
  /** The sessions inside the window `inspect` was asked about, with their parents and children. */
  selected: optional(Sessions),
  items: Schema.Array(Item),
  /** The default backup folder and how many bytes a backup would copy. */
  backup: Schema.Struct({ path: Schema.String, bytes: Count }),
  freeBytes: Count,
  /** Missing when no known project has an Agent Manager worktree with v1 sessions. */
  agentManager: optional(AgentManager),
}).annotate({ identifier: "KiloMigration.Inventory" })
export type Inventory = typeof Inventory.Type

export const Backup = Schema.Struct({
  path: Schema.String,
  state: Schema.Literals(["skipped", "pending", "running", "passed", "failed"]),
  files: optional(Count),
  bytes: optional(Count),
  completedAt: optional(Time),
  /** Damaged backup folders the user chose to set aside before a new backup; never deleted. */
  aside: optional(Schema.Array(Schema.String)),
  /** The user chose to continue without a backup after it was found damaged (state `skipped`). */
  declined: optional(Schema.Literal(true)),
  /** The user chose to keep a backup made before their last changes to the Kilo v1 data. */
  outdated: optional(Schema.Literal(true)),
}).annotate({ identifier: "KiloMigration.Backup" })
export type Backup = typeof Backup.Type

/** Progress of the current state: bytes while backing up, sessions while converting. */
export const Progress = Schema.Struct({
  unit: Schema.Literals(["bytes", "sessions"]),
  done: Count,
  total: Count,
}).annotate({ identifier: "KiloMigration.Progress" })
export type Progress = typeof Progress.Type

/**
 * What the check of a backup found when the move passed its step again (codes `backup_damaged`, `backup_outdated`,
 * `backup_wrong`):
 * - `damaged`: `files` (relative to `path`) are missing or don't match `backup.json`;
 * - `outdated`: the session store changed after the backup of `backedUpAt`; `updated` conversations were updated since;
 * - `wrong`: the backup is of the store `found`, not `expected`.
 */
export const BackupCheck = Schema.Struct({
  case: Schema.Literals(["damaged", "outdated", "wrong"]),
  path: Schema.String,
  files: optional(Schema.Array(Schema.String)),
  updated: optional(Count),
  backedUpAt: optional(Time),
  expected: optional(Schema.String),
  found: optional(Schema.String),
}).annotate({ identifier: "KiloMigration.BackupCheck" })
export type BackupCheck = typeof BackupCheck.Type

/**
 * What the user chose after a backup check failed: `new` sets the folder aside and makes a new backup (both cases),
 * `none` continues without a backup (`damaged`), `keep` continues with the backup as it is (`outdated`).
 */
export const BackupChoice = Schema.Literals(["new", "keep", "none"]).annotate({ identifier: "KiloMigration.BackupChoice" })
export type BackupChoice = typeof BackupChoice.Type

export const Failure = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  /** The state the move was in when it failed. */
  during: State,
  /** `resume` can carry on from where it stopped. */
  resumable: Schema.Boolean,
  /** What the backup check found, when it stopped the move. */
  backup: optional(BackupCheck),
}).annotate({ identifier: "KiloMigration.Failure" })
export type Failure = typeof Failure.Type

/**
 * The session store a move converts, and the folders it works on, recorded when the user confirms it: the config
 * folder, the TUI's state folder and each Kilo Desktop state folder found (`desktop`). Only a server on `store` runs the
 * move; every step uses these folders, not the running server's own.
 */
export const Bound = Schema.Struct({
  store: Schema.String,
  config: Schema.String,
  state: Schema.String,
  desktop: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "KiloMigration.Bound" })
export type Bound = typeof Bound.Type

export const Status = Schema.Struct({
  state: State,
  /**
   * The move is bound to another session store than this server's: the server only shows it, and a Kilo build on that
   * store finishes it. Clients show it read-only, with no actions.
   */
  elsewhere: optional(Schema.Struct({ store: Schema.String })),
  progress: optional(Progress),
  /** Sessions skipped so far because they kept failing. */
  skipped: optional(Count),
  confirmedAt: optional(Time),
  backup: optional(Backup),
  error: optional(Failure),
}).annotate({ identifier: "KiloMigration.Status" })
export type Status = typeof Status.Type

export const SkippedSession = Schema.Struct({
  sessionID: Schema.String,
  title: optional(Schema.String),
  reason: Schema.String,
}).annotate({ identifier: "KiloMigration.SkippedSession" })

/**
 * A moved session whose history didn't come over whole, and why, each reason with a count:
 * - `v1-session-message`: messages only Kilo v1's old `session_message` table held; they are kept in `kilo.db` (table
 *   `kilo_v1_session_message`) and in the backup, but not shown in Kilo v2;
 * - `invalid-message`, `invalid-part`, `orphan-part`: rows the conversion couldn't read, left out of Kilo v2's history;
 *   the v1 tables and the backup keep them.
 * New reasons appear over time.
 */
export const IncompleteSession = Schema.Struct({
  sessionID: Schema.String,
  title: optional(Schema.String),
  reasons: Schema.Array(Schema.Struct({ reason: Schema.String, count: Count })),
}).annotate({ identifier: "KiloMigration.IncompleteSession" })
export type IncompleteSession = typeof IncompleteSession.Type

export const Outcome = Schema.Struct({
  id: ItemID,
  handling: Handling,
  result: Schema.Literals(["converted", "carried", "dropped", "excluded", "failed"]),
  count: optional(Count),
  detail: optional(Schema.String),
}).annotate({ identifier: "KiloMigration.Outcome" })

/** An Agent Manager worktree with v1 sessions that weren't moved: it stays, without their conversation. */
export const LeftWorktree = Schema.Struct({
  /** The project folder whose `.kilo/agent-manager.json` names the worktree. */
  project: Schema.String,
  path: Schema.String,
  branch: optional(Schema.String),
  /** Its v1 sessions that weren't moved (outside the chosen window, none chosen, or skipped). */
  sessions: Count,
}).annotate({ identifier: "KiloMigration.LeftWorktree" })
export type LeftWorktree = typeof LeftWorktree.Type

/**
 * Why the cleanup left a Kilo v1 item, or some of its files, where it is:
 * - `used_by_v2`: Kilo v2 reads it, or shares it.
 * - `later_version`: no v2 code reads it, but removing it needs more care; a later version may remove it.
 * - `no_backup`: the user made no backup, so the cleanup removes nothing.
 * - `not_verified`: the move couldn't be verified as successful (an item failed, a session was skipped, is missing or
 *   came over incomplete, the move ran on another store, or another program had the store open).
 * - `not_in_backup`: the backup doesn't hold this file with the same content.
 * - `differs_from_v2`: Kilo v2's copy of this file is missing or different.
 * - `remove_failed`: removing the file failed.
 * - `v2_value_kept`: Kilo v2 already had a different value, which the move kept; Kilo v1's stays in its files and the
 *   backup.
 */
export const KeptReason = Schema.Literals([
  "used_by_v2",
  "later_version",
  "no_backup",
  "not_verified",
  "not_in_backup",
  "differs_from_v2",
  "remove_failed",
  "v2_value_kept",
]).annotate({ identifier: "KiloMigration.KeptReason" })
export type KeptReason = typeof KeptReason.Type

/**
 * A Kilo v1 item, or some of its files or values (`count`), still held in Kilo v1's place, and why: the cleanup left
 * it, or the move kept a different Kilo v2 value over it.
 */
export const Kept = Schema.Struct({
  id: ItemID,
  /**
   * One of `KeptReason`. Any text is accepted, so a build that reads a record a later build wrote with a new reason
   * still reads it, and shows the reason as it is.
   */
  reason: Schema.String,
  count: optional(Count),
  /** The sessions whose values were kept (`v2_value_kept`). */
  sessions: optional(Schema.Array(Schema.String)),
  /** The files whose values were kept, when no session names them (`v2_value_kept`, such as sandbox preferences). */
  paths: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "KiloMigration.Kept" })
export type Kept = typeof Kept.Type

/** The final report: what moved, what was skipped and why, the backup, and what cleanup removed. */
export const Report = Schema.Struct({
  state: Schema.Literals(["done", "failed"]),
  completedAt: Time,
  sessions: Schema.Struct({
    moved: Count,
    /** Sessions the user did not choose; they live only in the backup. */
    left: Count,
    skipped: Schema.Array(SkippedSession),
    /** Moved sessions whose history didn't come over whole; missing when every moved session did. */
    incomplete: optional(Schema.Array(IncompleteSession)),
  }),
  items: Schema.Array(Outcome),
  /** The Agent Manager worktrees whose sessions, or some of them, weren't moved. */
  worktrees: optional(Schema.Array(LeftWorktree)),
  backup: optional(Backup),
  /** Paths of v1-only files the cleanup removed. */
  removed: Schema.Array(Schema.String),
  /**
   * What Kilo v1 still holds in its place, and why: the values the move kept a different Kilo v2 value over, and what
   * the cleanup left. Missing when neither happened yet.
   */
  kept: optional(Schema.Array(Kept)),
}).annotate({ identifier: "KiloMigration.Report" })
export type Report = typeof Report.Type

/** File name of the install record, in the shared Kilo data folder (`~/.local/share/kilo` on macOS and Linux). */
export const InstallFile = "v2-install.json"

const Build = Schema.Struct({ version: Schema.String, channel: Schema.String })

/**
 * The content of `v2-install.json`, owned by the Kilo v2 host. v2 writes it when a machine with v1 data confirms the
 * move, or at the first start of a machine without v1 data, and keeps it up to date (atomic replace). Kilo v1 apps stop
 * when the file exists; they never parse it. Readers ignore fields they do not know, so later versions can add some.
 */
export const InstallRecord = Schema.Struct({
  format: Schema.Literal(1),
  installedAt: Time,
  updatedAt: Time,
  /** The build that wrote the file first, and the build that wrote it last. */
  installedBy: Build,
  updatedBy: Build,
  platform: Schema.Struct({ os: Schema.String, arch: Schema.String }),
  migration: Schema.Struct({
    state: State,
    confirmedAt: optional(Time),
    /** The client the user confirmed in, such as `cli`, `vscode` or `desktop`. */
    client: optional(Schema.String),
    choices: optional(Choices),
    /** The session counts `inspect` showed when the user confirmed. */
    found: optional(Schema.Struct({ sessions: Count, selected: Count })),
    /** The store and folders the move works on; missing in a record written before the binding. */
    bound: optional(Bound),
    backup: optional(Backup),
    progress: optional(Progress),
    error: optional(Failure),
    report: optional(Report),
    /**
     * Where the removal of the v1 originals the move made safe to remove stands:
     * - `removing`: the files in `planned` are being removed; a stopped removal finishes them.
     * - `waiting`: the move couldn't be verified yet because another program had the store open; a later server start
     *   checks again.
     * - `done`: finished; `report.removed` and `report.kept` say what it did.
     */
    cleanup: optional(
      Schema.Struct({
        state: Schema.Literals(["removing", "waiting", "done"]),
        planned: optional(Schema.Array(Schema.String)),
      }),
    ),
  }),
}).annotate({ identifier: "KiloMigration.InstallRecord" })
export type InstallRecord = typeof InstallRecord.Type

const failed = portable(Schema.Struct({ code: Schema.String, message: Schema.String }))

export const Definition = Rpc.define({
  id: "kilocode.migration",
  methods: {
    /** Reads what v1 data the machine has. Read-only: it never changes a v1 file. With `since`, also counts that window. */
    inspect: {
      input: portable(Schema.Struct({ since: optional(Time) })),
      output: portable(Inventory),
      errors: { failed },
    },
    status: {
      input: portable(Schema.Struct({})),
      output: portable(Status),
      errors: { failed },
    },
    /**
     * Confirms the move with the user's choices, writes `v2-install.json`, and runs the backup, the restart and the
     * conversion in the background. Returns at once with the new status.
     */
    start: {
      input: portable(Schema.Struct({ choices: Choices, client: optional(Schema.String) })),
      output: portable(Status),
      errors: {
        no_v1_data: portable(Schema.Undefined),
        already_started: portable(Schema.Undefined),
        invalid_choice: portable(Schema.String),
        insufficient_space: portable(Schema.Struct({ required: Count, available: Count })),
        v1_running: portable(Schema.Array(Schema.String)),
        failed,
      },
    },
    /**
     * Carries on after a resumable failure. A restarted server resumes on its own; this is for a failure it reported.
     * After a failed backup check, `backup` is the user's choice; without one the backup is checked again.
     */
    resume: {
      input: portable(Schema.Struct({ backup: optional(BackupChoice) })),
      output: portable(Status),
      errors: { not_resumable: portable(Schema.Undefined), invalid_choice: portable(Schema.String), failed },
    },
    report: {
      input: portable(Schema.Struct({})),
      output: portable(Report),
      errors: { not_ready: portable(Schema.Undefined), failed },
    },
  },
  events: {
    /** The status changed. */
    status: { schema: portable(Status) },
    /** A batch of converted sessions landed in the store, so clients can refresh their session lists. */
    sessions: { schema: portable(Schema.Struct({ sessionIDs: Schema.Array(Schema.String) })) },
  },
})
