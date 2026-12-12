# Design: moving a Kilo v1 install to v2

Status: design (Plan step 3 of the "Kilo Clients V2 Migration" workbook). The contract is in
[`packages/schema/src/kilocode/migration.ts`](../../packages/schema/src/kilocode/migration.ts). Since step 7 the server
serves `inspect` and `status` (see "What `inspect` and `status` read"); `start`, `resume` and `report` come with step 10.
Step 9 built the conversion engine (see "The conversion (step 9)"); step 10 starts it.
Steps 5 and 7 to 10 build the server side, steps 11 to 13 and 16 the clients, step 14 (lane v1) the check in v1 apps,
steps 18 and 19 the asset list and the cleanup. The decisions this note applies were made by the user and are recorded
on the workbook's Decisions page; this note does not reopen them.

## Goal

Most of the move runs on the Kilo server, and clients reach it only through one API. Each client defines only its own
UX: the TUI, VS Code, Kilo Desktop and the `kilo` CLI command show the same welcome questions, progress and report,
read from the same calls.

The move is machine-wide. v2 GA uses v1's folders and keeps `~/.local/share/kilo/kilo.db` as its session store,
converted in place, as upstream's own v2 migration does. Once a user moves, every Kilo app on the machine must update;
v1 apps stop when they find `v2-install.json`.

## API: the `kilocode.migration` RPC

| Part | Where | Rung |
|---|---|---|
| Contract | `packages/schema/src/kilocode/migration.ts` (`KiloMigrationRpc`) | 1 |
| Handlers | a plugin in `packages/kilo-plugin/src/migration/`, listed in `KiloPlugins` | 1 |
| Service | `KiloMigration.Service`, one per server process (`makeGlobalNode` in `packages/kilo-cli/src/migration/`), provided to the plugin through `HostServices` in `packages/kilo-cli/src/host.ts` | 2 |
| Store selection | `KiloDatabase.select` in `packages/kilo-cli/src/database.ts` | 2 |
| Engine | `packages/kilo-cli/src/migration/engine.ts`, a Kilo-owned mirror of upstream's `V1Migration.run` loop, registered in `script/upstream/mirrors.json`; `convert.ts` runs it on a confirmed store | 2 |
| Turning off upstream's startup conversion | the boot option `v1Migration` in `packages/server/src/options.ts` and `routes.ts`; the host's `server-process.ts` sets it to `false` | 3 |

This follows Kilo's session-sync pattern: `KiloSessionSync.Service` is a process-global host service
(`packages/kilo-cli/src/session-sync/index.ts:931-936`) that the host gives to a Kilo plugin
(`packages/kilo-cli/src/host.ts:84-112`), which serves it as an RPC. Kilo adds no HttpApi groups of its own
(`packages/kilo-plugin/src/index.ts:71-72`).

An RPC call (`POST /api/rpc/kilocode.migration/<method>`) names a Location in its query. The answer doesn't depend on
it: any Location reaches the same process-global service. Plugins load asynchronously, so a client waits for the plugin
before it calls, as it does for other Kilo RPCs (AGENTS.md, "Plugin Loading").

### Calls

| Call | Input | Output | Errors |
|---|---|---|---|
| `inspect` | `{ since? }` | `Inventory` | `failed` |
| `status` | `{}` | `Status` | `failed` |
| `start` | `{ choices, client? }` | `Status` | `not_needed`, `already_started`, `invalid_choice`, `insufficient_space`, `v1_running`, `failed` |
| `resume` | `{}` | `Status` | `not_resumable`, `failed` |
| `report` | `{}` | `Report` | `not_ready`, `failed` |

Events: `status` (a new `Status`) and `sessions` (`{ sessionIDs }`, a batch of converted sessions landed, so clients
refresh their session lists).

- `inspect` is read-only. It reports sessions (count, oldest, newest, bytes that would move), optionally the sessions
  inside a `since` window with their parents and children, the list of items found (`Item`: an open list of stable ids
  such as `sessions`, `settings`, `skills` or `agent-manager`, each with its handling `convert`, `carry` or `drop`),
  the default backup folder with the bytes a backup copies, and the free disk space. Sizes are what moves, never the
  size of `kilo.db`: on one test machine the event journal is 46 GB of a 46.9 GB store, and it never moves.
- `start` takes the user's `Choices`: which sessions (`all`, `since` a date, or `none`), whether to back up, and the
  optional items to leave out (none are optional today). Settings and skills carry over as they are; there is no
  opt-out for them. `start` confirms the move: it writes `v2-install.json` and returns at once while the server works
  in the background.
- Clients label items and errors from the ids, in their own `kilo-i18n` copy. The server sends no UI text.

### What `inspect` and `status` read (step 7)

The service is `Migration.make` in `packages/kilo-cli/src/migration/index.ts`, given to the plugin
(`packages/kilo-plugin/src/migration.ts`) as `KiloMigration.Service`. It writes no file and keeps no state of its own:

- **State.** `v2-install.json` decides when it exists (`KiloDatabase.readInstall`, shared with the store gate); a record
  that cannot be decoded fails the call with `install_record_unreadable` instead of guessing. Without a record, the
  machine is `not_needed` when the session store is missing or holds `session_v2`, and `pending` otherwise. The store is
  the one this build opens (`KiloDatabase.storeFile`: `kilo.db`, or `kilo-<channel>.db` for a channel build without
  `KILO_DISABLE_CHANNEL_DB`). Like the gate, it fails closed: a store it cannot read counts as v1 data.
- **Sessions.** One read-only connection (`openReadonly`), one read transaction across the whole scan, 25 sessions per
  query, yielding to the event loop between queries. Per session it adds the stored bytes of every column of its
  `session` row, its `message` rows and its `part` rows (indexed by `session_id`). It never names `event` or
  `event_sequence`. `oldest` is the earliest creation, `newest` the latest update. The scan is cached per version of the
  store (size and mtime of the store and its WAL), so the welcome screens can ask for several windows cheaply.
- **Window.** `since` picks the sessions updated at or after it, with the whole tree each belongs to, the same rule as
  `import v1 --since`.
- **Items.** `sessions` (convert), `settings` (`kilo.json`, `kilo.jsonc` in the global config folder; carry) and
  `skills` (`SKILL.md` files and flat `*.md` files under `skill/` and `skills/`; carry), each only when found. Step 18
  adds the rest of the list.
- **Backup.** The default folder `<XDG data home>/kilo-legacy-v1`, and the bytes of what the backup copies: the store
  and its WAL, `auth.json`, `mcp-auth.json`, `memory/`, `plans/`, `storage/`, the prompt history and stash, and the
  global config folder. Kilo Desktop's config folder is added by step 8.
- **After confirmation** (any state but `pending`), `inspect` returns the state, the backup folder from the record and
  the free space, with no sessions or items: the move then works from the choices in `v2-install.json`.
- Until step 10, `start` answers `not_needed` on a machine without v1 data and `failed` (`unavailable`) otherwise;
  `resume` answers `not_resumable` and `report` `not_ready`.

## States

```mermaid
stateDiagram-v2
  [*] --> not_needed: no v1 data
  [*] --> pending: v1 data, no v2-install.json
  pending --> backing_up: start, backup chosen
  pending --> restarting: start, no backup
  backing_up --> restarting: backup passed
  restarting --> converting: server back on kilo.db
  converting --> cleaning: move verified
  cleaning --> done
  backing_up --> failed
  converting --> failed
  cleaning --> failed
  failed --> backing_up: resume
  failed --> converting: resume
  done --> [*]
```

"Not ready" on a welcome screen is not a state. Nothing is stored, the machine stays `pending`, and the client asks
again at its next start.

### Durable state

- Before confirmation nothing is stored. `pending` is derived: v1 data exists and `v2-install.json` doesn't.
- From confirmation on, `v2-install.json` is the durable state: the state, the choices, the backup result, progress
  counters, the last error and finally the report. It lives outside SQLite, so a server running on the in-memory store
  and v1 apps can both see it. It is replaced atomically (write a temporary file, then rename).
- Inside `kilo.db`, the engine keeps upstream's per-session cursor in the `kv` row `migration.v1-v2` (format
  `{ phase: "sessions", cursor }`, then `{ phase: "completed" }`), so upstream's status endpoint
  (`GET /api/experimental/migration/v1`) stays truthful.
- One engine runs per machine. Each v2 server process has its own service, so a server takes a machine-wide lock
  before it works on the move, and the others read the state from `v2-install.json` and watch it to publish `status`
  events. The lock lives in the shared data folder, not the state folder: Kilo Desktop gives its server its own
  `XDG_STATE_HOME` (`kilo-desktop/plugins/core/src/main/agent/KiloServerManager.ts:764`), so a lock in the state folder
  wouldn't be shared.

## Which store the server uses

Opening a store applies v2's schema migrations (`packages/core/src/database/database.ts:53`), including
`import_legacy_credentials`, which reads `auth.json` into the store. Every server start also launches upstream's
`V1Migration.layer` against the store (`packages/server/src/routes.ts:231`), which deletes every `event` row and
converts every v1 session, with no window and no backup. So the host decides the store before the server starts:

| Machine | Store the host gives the server |
|---|---|
| `kilo.db` holds unconverted v1 data and `v2-install.json` is missing (`pending`) | in-memory |
| `v2-install.json` says `backing_up` | in-memory |
| `v2-install.json` exists in any later state | `kilo.db` |
| no v1 data (`kilo.db` missing or already a v2 store) | `kilo.db`; the host writes `v2-install.json` with state `not_needed` |

The in-memory store leaves `kilo.db` and `auth.json` byte-identical until confirmation, and upstream's startup
conversion finds nothing in it. Anything done in v2 before confirmation isn't kept, so clients show only the welcome
flow until then. After the backup passes, the state becomes `restarting` and the server restarts on `kilo.db`; clients
reconnect and the engine resumes from `v2-install.json`. How the restart happens (exit code to the launcher, the
background service's own restart) is step 10's job; every launcher (service, VS Code, Desktop, `kilo migrate`) must
handle it.

`KILO_DB` pointing at an unconverted v1 store is refused (step 4).

Step 5 builds this table in `KiloDatabase.select` (`packages/kilo-cli/src/database.ts`), with these rules:

- The guard fails closed. Before `v2-install.json` exists, the server opens the store only when a read-only open
  (`openReadonly`, which creates no file beside an at-rest store) finds the `session_v2` table, which Kilo v1 never
  creates. A Kilo v1 store, an older upstream store, a file without tables, a file it cannot read and a store another
  process holds locked all get the in-memory store. The channel stores (`kilo-<channel>.db`) follow the same rule, so a
  v1 build from source that wrote `kilo-local.db` is protected too.
- A `v2-install.json` that cannot be decoded keeps the store closed. A `failed` record opens the store only when it
  failed after the backup (`error.during` is `restarting` or later).
- A process started by a server on the in-memory store (`OPENCODE_DB=:memory:`) stays on it.
- The host prints one line to stderr when it keeps the store closed, so a user running v2 before the welcome flow
  exists (steps 12 and 13) knows that the run keeps nothing.
- The adoption of an earlier build's database (`opencode*.db` copied to `kilo2*.db`) is gone: beta kilo2 data is not
  carried over (Decision, 2026-12-11), and an upstream-named file in the shared folder could be a Kilo v1 file.

Until step 10 writes `v2-install.json`, a machine with v1 data only ever runs v2 on the in-memory store.

## What the engine reuses from upstream

| Upstream piece | Use |
|---|---|
| `V1Migration.transformSession` (pure: one v1 session, its messages and parts in, v2 rows out) | reused unchanged, imported |
| v2 schema migrations on open (`DatabaseMigration.apply`), including `import_legacy_credentials` | reused unchanged, when the server opens `kilo.db` after confirmation |
| `kv` key `migration.v1-v2` and its cursor format | reused, so upstream's status and a later upstream run agree with Kilo's |
| `GET /api/experimental/migration/v1` | left as it is; Kilo clients read `kilocode.migration` instead |
| `V1Migration.run` loop: per-session transaction, cursor before each session, directory and project resolution, `session_v2` insert, message rewrite, `event_sequence` watermark | mirrored in a Kilo-owned file with the additions below |
| `V1Migration.layer`, the startup conversion | turned off in the Kilo host through a generic boot option |
| `opencode-next.db` import inside `run` (`nextPath`, `v1-migration.bun.ts:799-803`) | left out of the mirror: no Kilo build writes that file, and an upstream-named file in the shared folder would bring in sessions the user didn't choose |

The mirror adds:

- session selection: only the chosen sessions, each with its parent and child sessions;
- retry, then skip: a session that keeps failing is recorded with its reason and the run goes on (upstream stops the
  whole run, `v1-migration.bun.ts:693,734`);
- a `sessions` event and a `v2-install.json` update after each batch;
- the v1 event journal cleared in small transactions instead of one (`v1-migration.bun.ts:556-575` deletes every row
  in a single transaction, about 46 GB on one machine).

The mirror's registration in `mirrors.json` names the invariants each upstream sync re-checks: the `kv` format, the
columns copied into `session_v2`, the message rewrite through `transformSession`, the `event_sequence` watermark, and
the order (by session id, descending).

Turning off `V1Migration.layer` needs a rung 3 seam. Upstream merges the layer straight into the routes
(`packages/server/src/routes.ts:231`): there is no plugin hook (rung 1) and no service node the host could replace
(rung 2). The seam is the boot option `v1Migration?: boolean` in `AppOptions` (`packages/server/src/options.ts`); `routes.ts`
leaves the layer out when it is `false` and keeps upstream's default (on) otherwise. Every server the host starts goes
through `packages/kilo-cli/src/server-process.ts`, which passes `v1Migration: false`. A test boots `serve --stdio` on a
confirmed store and checks that the server opened it and converted nothing; with the option on, the same test fails.

## The conversion (step 9)

`MigrationEngine.run` (`packages/kilo-cli/src/migration/engine.ts`) converts the store in place with the user's choice;
`MigrationConvert.run` (`convert.ts`) runs it on its own connection to the store and refuses (`not_converting`) unless
`v2-install.json` says `restarting` or `converting`, or `failed` during one of them, so nothing opens `kilo.db` for
conversion before the user confirmed and any backup passed. Step 10 calls it and turns its progress into the record and
the `status` and `sessions` events.

1. **Journal.** Before any session, the v1 `event` rows are deleted in transactions of about 50 ms. Event rows range
   from bytes to megabytes, so a transaction can't be sized from the last one (on a copy of a real store that overshot
   to 3 s): each transaction deletes chunks of at most 64 rows and checks the clock between them, the chunk halving
   after a slow chunk and doubling after a fast one, so a pause is bounded by one chunk. The first transaction records
   the journal's highest rowid in the `kv` row `kilocode.migration.v1-v2`, and every transaction deletes only rows up to
   it, so an event the server writes meanwhile survives; the transaction that finds nothing left also writes upstream's
   `{ phase: "sessions" }`. Upstream's single transaction kept other writers out instead; split transactions need the
   watermark to keep that guarantee.
2. **Sessions.** Walked by id, newest first, from upstream's cursor. Only the chosen ones are converted: `all`, `since`
   (each session updated since then with its whole tree, `MigrationInventory.window`, the rule `inspect` counts with) or
   `none`. Each session is one transaction that moves the cursor with the session's rows, so a stopped or killed run never
   converts a session twice and picks up at the next one. Each converted session keeps its v1 id, so the Agent Manager's
   tabs in `.kilo/agent-manager.json` still name the same sessions.
3. **Retry, then skip.** A failed session's transaction rolls back and is tried again (3 tries, waits of 200 ms then
   400 ms by default). After the last try, one transaction moves the cursor past it and appends `{ sessionID, title,
   reason }` to the skipped list in `kilocode.migration.v1-v2`, so the skip survives a restart and reaches the report.
4. **Kilo steps.** Before the transform: text parts that are `ignored` or `kilocode.lifecycle: transient` are left out.
   In the copy: no v1 workspace id. After the transform: a user message gets its v1 `editorContext` under
   `metadata["kilocode.editorContext"]`. The v1 tables are not changed; step 19 removes them. Credentials are not
   cleared: v1 logins carry over (Decision, 2026-12-11), through upstream's `import_legacy_credentials` when the store is
   first opened after confirmation.
5. **Done.** Upstream's `{ phase: "completed" }`; a later run returns the result at once. The result is the chosen count,
   the count left behind and the skipped sessions; progress after each batch (25 sessions or one second) carries the
   ids that landed.

Between two transactions the engine yields to the event loop (`setImmediate`), so the server keeps answering. Measured
on a scratch copy of one real v1 store (47.0 GB; 203,040 journal rows; 254 sessions), copied out of a backup and deleted
afterwards (Decision, 2026-12-12), on an Apple SSD: the journal cleared in 19 s in 228 transactions, all 254 sessions
converted in 5.8 s with none skipped, the WAL never passed 7.8 MB, and the longest pause of the event loop was 0.53 s,
inside the largest single sessions (one transaction each, on purpose); in the journal it was 0.36 s. A synthetic store
of the same size (184,084 rows of 250 KB) took 86 s for the journal, so it is no guide to real row sizes. Tests:
`packages/kilo-cli/test/migration-engine.test.ts`.

## The install record: `v2-install.json`

- **Path**: `<XDG data home>/kilo/v2-install.json`, that is `~/.local/share/kilo/v2-install.json` on macOS, Linux and
  Windows unless `XDG_DATA_HOME` is set (`packages/util/src/global-roots.ts`). Kilo Desktop sets `XDG_STATE_HOME` and
  `KILO_CONFIG_DIR` for its server but not `XDG_DATA_HOME` (`KiloServerManager.ts:761-764`), so its v1 CLI sees the
  same file.
- **Owner**: the Kilo v2 host. It is the record of the v2 install as well as of the move.
- **When v2 writes it**: when the user confirms the move (`start`), before the backup starts, so a v1 app that starts
  during the backup or the conversion stops instead of writing to `kilo.db`. On a machine without v1 data, at the first
  start of v2. Never before confirmation on a machine with v1 data. v2 then updates it at each state change and batch.
- **Content**: `KiloMigrationRpc.InstallRecord`: `format` (1), `installedAt`, `updatedAt`, the build that wrote it first
  and last (`installedBy`, `updatedBy`: version and channel), `platform` (os, arch), and `migration`: state,
  `confirmedAt`, the client the user confirmed in, the choices, the session counts the user saw, the backup (folder,
  state, files, bytes, time), progress, the last error and the final report. Times are UTC ISO 8601 strings. Readers
  ignore fields they don't know, so later versions can add some.
- **Permissions**: owner-only (`0600`), written atomically.
- **What v1 does with it**: nothing but check that it exists, at the start of the v1 CLI bootstrap. When it exists,
  the v1 CLI exits with its own exit code and the message "You've moved to v2, please update"; v1 VS Code, JetBrains
  and Desktop show that message with the restore link (step 14, 15).
- **JetBrains hook**: a v1 CLI started with `KILO_V1_LEGACY=1` skips the check and uses the `kilo-v1-legacy` folders
  instead of `kilo`. Still open (workbook question, step 14): whether the copy covers config only or data too, who makes
  it and when, and which lane owns it.
- **Going back**: while the state is `backing_up`, or `failed` during the backup, `kilo.db` is unchanged, and deleting
  `v2-install.json` makes v1 apps work again. From `restarting` on, `kilo.db` is being converted, and only the backup
  brings v1 back.

## The backup (step 8)

`MigrationBackup.run` (`packages/kilo-cli/src/migration/backup.ts`) builds the backup; `Migration.make(...).backup()`
runs it for a move in `backing_up` and keeps `v2-install.json` current (folder, `running`, byte progress about once a
second, then `passed` with files, bytes and time, or `failed` during `backing_up`, resumable). Each record change is
published as a `status` event, which the plugin forwards. `start` (step 10) calls it.

| In `<XDG data home>/kilo-legacy-v1` | From |
|---|---|
| `data/kilo.db.tar.gz` | the session store and its `-wal`, as files, event journal included |
| `data/auth.json`, `mcp-auth.json`, `memory/`, `plans/`, `storage/` | the Kilo data folder |
| `state/prompt-history.jsonl`, `prompt-stash.jsonl` | the Kilo state folder |
| `config/` | the global config folder, whole |
| `desktop/<channel>/` | each Kilo Desktop channel's `plugins/kilo.core/agent/runtime/config/kilo` in Electron's app data folder |
| `README.txt` | restore steps with this machine's paths, no Kilo app needed |
| `backup.json` | every file with its size and SHA-256; written last |

- **Gzip, not zstd.** Bun has zstd, but the stock `tar` on macOS can't unpack zstd without a separate `zstd` program, and
  the restore must work with what the machine ships. Every macOS, Linux and Windows 10+ `tar` unpacks `tar -xzf`. Each
  entry has a pax header with its exact size, because ustar sizes stop at 8 GiB.
- **Only complete under its final name.** The backup is built in `<folder>.partial` and renamed into place after the
  check. A stopped backup leaves the partial folder; the next run deletes it and starts again. A complete folder under
  the recorded name is this move's (a run stopped between the rename and the record) and is taken as it is. A new move
  picks a folder that doesn't exist (`kilo-legacy-v1`, then `-2`, ...), so an earlier move's backup is never reused, and
  a folder in the way fails with `backup_folder_exists` without touching it.
- **Checked against the store.** The store and its `-wal` are hashed while the archive is written, the archive is read
  back and every entry's SHA-256 compared, and the files' size, change times and inode must be the same before and
  after; otherwise `backup_mismatch`. Plain copies are hashed on both sides.
- **Nobody else writing.** Before it starts, `lsof` (Linux falls back to `/proc`) must find no other process with the
  store or its `-wal` open, else `v1_running` with the process names. Windows has no such tool; the comparison above
  still catches a writer during the copy.
- **Space.** It needs half the store, the plain copies and 1 GiB headroom free next to the folder
  (`insufficient_space` with `required` and `available`); a disk that fills anyway ends the same way, with the partial
  folder removed.
- **One at a time.** `migration.lock` in the data folder (a dead owner's lock is taken over), plus a guard in the process.
- Measured on a synthetic 300 MB store: 4.2 s for the copy and the check, 91 MB on disk.

## Restore instructions

The v1 message links to <https://kilo.ai/docs/getting-started/restore-v1> and shows the backup folder recorded in
`v2-install.json`. The page source is in `packages/kilo-docs` on `origin/main`, so lane v1 publishes it from its step 14
branch, with the text lane v2 provides (step 17). The server's backup folder holds a `README.txt` with the same steps,
which works offline and without any Kilo app (step 8).

## How a stopped move resumes

| Stopped during | After a restart |
|---|---|
| `pending` | nothing to resume; the welcome flow shows again |
| `backing_up` | the backup is redone into a clean folder, never reported as complete from a partial copy (step 8) |
| `restarting` | the server is already on `kilo.db`; the engine starts converting |
| `converting` | the engine resumes: the journal from its watermark, the sessions from the `kv` cursor, which moves in the same transaction as each session's rows, so no session is converted twice |
| `cleaning` | the cleanup re-lists what is left and goes on; it only removes files it lists (step 19) |
| `failed` | stays failed until `resume`, which goes back to the state in `Failure.during` when `resumable` is true |

## Keeping SQLite work away from request handling

`bun:sqlite` calls block the event loop for their whole duration, so:

- the engine runs as a background fiber, one session per transaction, and yields between sessions;
- the event journal is cleared in batches of a bounded number of rows, each in its own transaction;
- scans that touch many rows (the inventory's byte counts, the backup's copy) run in a worker or in bounded chunks
  (the inventory uses chunks of 25 sessions, step 7; step 8 chooses for the backup);
- nothing reads the `data` column of `event` in bulk: such a query used all the memory of a test machine. Counts use
  the indexes; the event journal is never sized row by row;
- `inspect` opens `kilo.db` read-only. v1 apps may still be running at that point, so it reads a consistent snapshot
  and never assumes the file is quiet.

## Safety rules for every later step

- Before confirmation, nothing writes `kilo.db`, `auth.json` or any other v1 file (test: byte-identical, including
  after "not ready"). One exception is SQLite's own: when the store has a `-wal` file, the first reader rebuilds the
  `-shm` index beside it (the store gate at every start does). The `-shm` holds no data and SQLite rebuilds it from the
  `-wal`; `kilo.db` and the `-wal` stay byte for byte.
- Before the restart onto `kilo.db`, the server checks that no v1 process still has `kilo.db` open and refuses with
  `v1_running` (the process names) until the user quits them. A v1 app that was already running when
  `v2-install.json` appeared does not stop by itself; it only checks at start.
- Nothing is removed before the move is verified and a requested backup has passed (step 19).
- Tests and self-tests run only on throwaway profiles (`bun dev` with `KILO_V2_PROFILE`), never on the real folders.

## Later steps

| Step | What it builds from this note |
|---|---|
| 4 | `KILO_CONFIG_DIR` as an extra layer; `KILO_DB` guarded as above |
| 5 | v2 in `kilo`/`kilo.db`; the store selection table |
| 7 | the service, `inspect`, `status`, the plugin |
| 8 | the backup and its README (see "The backup") |
| 9 | the engine mirror and the boot option seam (done; see "The conversion (step 9)") |
| 10 | `start`, `resume`, `report`, the restart, the background run, events, the install record updates |
| 18 | the full item list behind `Inventory.items` and `Report.items` |
| 19 | cleanup and `Report.removed` |
