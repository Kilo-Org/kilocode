# Design: moving a Kilo v1 install to v2

Status: design (Plan step 3 of the "Kilo Clients V2 Migration" workbook). The contract is in
[`packages/schema/src/kilocode/migration.ts`](../../packages/schema/src/kilocode/migration.ts). Since step 7 the server
serves `inspect` and `status` (see "What `inspect` and `status` read"); since step 10 also `start`, `resume` and
`report` (see "Running the move (step 10)").
Step 9 built the conversion engine (see "The conversion (step 9)"); step 10 starts it, and its server gate refuses
normal use until the move is done (see "The server gate (step 10)").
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
| `start` | `{ choices, client? }` | `Status` | `no_v1_data`, `already_started`, `invalid_choice`, `insufficient_space`, `v1_running`, `failed` |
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
  machine is `no_v1_data` when the session store is missing or holds `session_v2`, and `pending` otherwise. The store is
  the one this build opens (`KiloDatabase.storeFile`: `kilo.db`, or `kilo-<channel>.db` for a channel build without
  `KILO_DISABLE_CHANNEL_DB`). Like the gate, it fails closed: a store it cannot read counts as v1 data.
- **Sessions.** One read-only connection (`openReadonly`), one read transaction across the whole scan, 25 sessions per
  query, yielding to the event loop between queries. Per session it adds the stored bytes of every column of its
  `session` row, its `message` rows and its `part` rows (indexed by `session_id`). It never names `event` or
  `event_sequence`. `oldest` is the earliest creation, `newest` the latest update. The scan is cached per version of the
  store (size and mtime of the store and its WAL), so the welcome screens can ask for several windows cheaply.
- **Window.** `since` picks the sessions updated at or after it, with the whole tree each belongs to, the same rule
  `kilo migrate --sessions <period>` sends.
- **Items.** `sessions` (convert), `settings` (`kilo.json`, `kilo.jsonc` in the global config folder; carry) and
  `skills` (`SKILL.md` files and flat `*.md` files under `skill/` and `skills/`; carry), each only when found, then
  every Kilo-specific item of step 18's list that is found (see "Kilo-specific v1 files and assets").
- **Backup.** The default folder `<XDG data home>/kilo-legacy-v1`, and the bytes of what the backup copies: the store
  and its WAL, `auth.json`, `mcp-auth.json`, `memory/`, `plans/`, `storage/`, the prompt history and stash, and the
  global config folder. Kilo Desktop's config folder is added by step 8, each known project's Agent Manager file by
  step 13.
- **Agent Manager.** `agentManager`: how many Agent Manager worktrees hold v1 sessions (`worktrees`) and, with `since`,
  how many hold one outside that window (`outside`); missing when none does (step 13, see "The Agent Manager across the
  move (step 13)").
- **After confirmation** (any state but `pending`), `inspect` returns the state, the backup folder from the record and
  the free space, with no sessions or items: the move then works from the choices in `v2-install.json`.
- `start`, `resume` and `report` are described in "Running the move (step 10)".

## States

```mermaid
stateDiagram-v2
  [*] --> no_v1_data: no v1 data
  [*] --> pending: v1 data, no v2-install.json
  pending --> backing_up: start, backup chosen
  pending --> restarting: start, no backup
  backing_up --> restarting: backup passed
  restarting --> converting: server back on kilo.db
  converting --> cleaning: report written
  cleaning --> done
  backing_up --> failed
  converting --> failed
  cleaning --> failed
  failed --> backing_up: resume
  failed --> converting: resume
  done --> [*]
```

`no_v1_data` was called `not_needed` until 2026-12-13; the new name says why there is nothing to move (Decision,
2026-12-13).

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
| no v1 data (`kilo.db` missing or already a v2 store) | `kilo.db`; a server writes `v2-install.json` with state `no_v1_data` (only for `kilo.db`, not a channel build's own store) |
| `v2-install.json` exists in a later state, and the server's store isn't the one the move is bound to (a channel build's `kilo-<channel>.db`) | that store if it is missing or a v2 store; in-memory if it may hold v1 data |

The in-memory store leaves `kilo.db` and `auth.json` byte-identical until confirmation, and upstream's startup
conversion finds nothing in it. Anything done in v2 before confirmation isn't kept, so clients show only the welcome
flow until then. After the backup passes, the state becomes `restarting` and every server on the in-memory store starts
again on `kilo.db`, in its own process (see "Running the move (step 10)"); clients reconnect and the engine resumes from
`v2-install.json`. No launcher needs to know.

`KILO_DB` pointing at an unconverted v1 store is refused (step 4).

Step 5 builds this table in `KiloDatabase.select` (`packages/kilo-cli/src/database.ts`), with these rules:

- The guard fails closed. Before `v2-install.json` exists, the server opens the store only when a read-only open
  (`openReadonly`, which creates no file beside an at-rest store) finds the `session_v2` table, which Kilo v1 never
  creates. A Kilo v1 store, an older upstream store, a file without tables, a file it cannot read and a store another
  process holds locked all get the in-memory store. The channel stores (`kilo-<channel>.db`) follow the same rule, so a
  v1 build from source that wrote `kilo-local.db` is protected too.
- Once `v2-install.json` opens the store, it opens only the store the move is bound to (`migration.bound.store`; a
  record without it, `no_v1_data` included, is bound to `kilo.db` in the data folder, as `MigrationBind.legacy`
  says), or a store that holds no v1 data (missing, or `holdsV2Store`). Any other store stays in memory, with the stderr
  line "The move to Kilo v2 is bound to another store (...), so ... stays as it is." Without this, a channel build's
  server with v1 sessions in its own store, started while a move bound to `kilo.db` is at `restarting` or later, would
  open that store: v2's schema upgrade would replace its old `session_message` without `MigrationHistory.keep` and
  create `session_v2`, and from then on `holdsV2Store` would count it as v2, so a later move of that channel would
  report `no_v1_data` and strand its v1 sessions (Plan step 25 (c), found after the first fix). `KiloDatabase.opens`,
  which tells a held server to start again on the store, applies the same rule, so such a server never restarts in a
  loop. The move's status carries `elsewhere` on that server in every state but `no_v1_data`, `done` included, so it
  never presents its own unconverted store as moved. Tests: `test/database.test.ts` (through `KiloDatabase.select`)
  and `test/migration-bind.test.ts`.
- A `v2-install.json` that cannot be decoded keeps the store closed. A `failed` record opens the store only when it
  failed after the backup (`error.during` is `restarting` or later).
- A process started by a server on the in-memory store (`OPENCODE_DB=:memory:`) stays on it.
- The host prints one line to stderr when it keeps the store closed, so a user running v2 before the welcome flow
  exists (steps 12 and 13) knows that the run keeps nothing.
- The adoption of an earlier build's database (`opencode*.db` copied to `kilo2*.db`) is gone: beta kilo2 data is not
  carried over (Decision, 2026-12-11), and an upstream-named file in the shared folder could be a Kilo v1 file.

A child process inherits the store its parent selected. `KILO_STORE_HELD=1` beside `OPENCODE_DB=:memory:` marks the
gate's in-memory store, and an inherited default store (`kilo.db` itself) is not a `KILO_DB`: both go through the gate
again, so a service the CLI started before confirmation opens `kilo.db` once the move allows it, instead of refusing it
as a `KILO_DB` that holds v1 data. Any other inherited store is checked as `KILO_DB` is.

### The move is bound to its store and folders (Plan step 25 (c))

At confirmation `v2-install.json` records `migration.bound` (`MigrationBind`, `packages/kilo-cli/src/migration/bind.ts`;
Decision of 2026-12-16): the store the confirming server opens, the config folder, the TUI's state folder and each Kilo
Desktop state folder found. Kilo Desktop gives its server its own state home, `<app data>/<channel>/plugins/kilo.core/
agent` (`plugins/kilo.agent` in its builds before), and shares the data folder, the store and the config folder with
the TUI (kilo-desktop `KiloServerManager.ts`, `storage.ts`). So a Desktop server records the TUI's default state folder
(`~/.local/state/kilo`), and a Desktop state folder that is the TUI's (a user-set `XDG_STATE_HOME`) isn't listed.

- Every step (backup, conversion, items, report, step 19) works on the recorded folders, not the running server's own:
  Desktop carries a move started in VS Code or the TUI, and the reverse, and `cli.json` is built from the TUI's
  `kv.json` either way.
- Only a server on the recorded store runs a step, resumes or writes the record. A server on another store
  (`kilo-<channel>.db`, `KILO_DB`) only reads the record and publishes status, with `Status.elsewhere: { store }` in
  every state but `no_v1_data`, and the store gate keeps it in memory while its store may hold v1 data ("Which store
  the server uses"); the clients then show "The move to Kilo v2 is running in another Kilo build. Open Kilo from
  that build to finish it", with no action but Quit. Step 19 also checks the binding.
- A record written before the binding counts as bound to `kilo.db` in the data folder, today's config folder and the
  TUI's state folder; the first server on `kilo.db` that carries it records `bound`, with the Desktop folders it finds.
- Each Desktop state folder's Kilo v1 sandbox settings (beside it) are backed up into `desktop-state/<n>` with README
  restore steps, counted by `inspect`, converted into that folder's `<state>/sandbox` for the moved sessions, named per
  folder in the `sandbox-settings` detail, and removable by step 19 under its per-file checks. A folder v1 didn't read
  (its fallback `<data>/state` existed, which every v1 app then used) or one already handled is skipped. Other v1 files
  in a Desktop state folder stay where they are and are named in `kept` (`desktop-state`, `later_version`, a count of
  the state items' names found, and the folders); Kilo v2 writes some of the same names, so it counts what is there.
- Tests: `packages/kilo-cli/test/migration-bind.test.ts`.

## Running the move (step 10)

`MigrationMove` (`packages/kilo-cli/src/migration/move.ts`) is the part of the migration service that changes things.

- **`start`** checks that the machine is `pending`, that the choices fit the inventory (a valid `since`; `exclude` names
  only optional items, and none are optional today, else `invalid_choice`), that no other process has `kilo.db` open
  (`v1_running`), and, with a backup, that it fits on the disk (`insufficient_space`). Under the machine-wide lock it
  writes `v2-install.json`: `backing_up` with a backup (its folder `pending`), `restarting` without, the choices, the
  client, `confirmedAt`, and the session counts the user saw (`found`). Then it returns and the runner starts.
- **The runner** takes `migration.lock` for a whole pass and goes from state to state: `backing_up` runs the backup
  (step 8) unless it passed, checks again that no other process has `kilo.db` open, then writes `restarting`; in
  `restarting`, a server on the in-memory store asks to start again, and a server on `kilo.db` writes `converting`;
  `converting` runs `MigrationConvert.run` (step 9) with the recorded choice and writes progress (about once a second,
  `sessions` done of total) and a `sessions` event per batch; at the end it writes the report and `cleaning`, and
  `cleaning` runs the cleanup (step 19, see "Cleaning up after the move (step 19)") and writes `done`. Every record
  change is a `status` event.
- **Failures** leave `failed` with the state it failed in, `resumable: true`. Nothing carries on by itself after a
  failure; `resume` puts the move back into that state and the runner goes on (a failed backup folder goes back to
  `pending` and the backup is redone).
- **A server that stops** in the middle leaves the state as it is: the conversion is stopped at its next step, and the
  lock is released.
- **Every server watches** `v2-install.json` once a second: it publishes a change another process made as a `status`
  event, asks to start again once the record opens the store while it runs in memory, and runs a move that has work
  to do in `backing_up`, `restarting`, `converting` or `cleaning` when the lock is free. So a server that starts again carries on by
  itself, and another server takes over a move whose process died.
- **The restart** (Decision, 2026-12-13). `MigrationRestart.request` (`restart.ts`) wakes the host's `server-process.ts`
  mirror, which stops the server, runs `KiloDatabase.select` again and starts the server again on the same port and with
  the same password, without a second address line. Clients see a dropped connection and reconnect. Each service asks
  at most once.
- **A server that follows a move another process runs** (Decision, 2026-12-15). Every Kilo server on the machine (a
  second VS Code window, a TUI, VS Code beside `kilo migrate`) that started on the v1 machine runs on the in-memory
  store, and asks for its restart from its watch, up to a second after the record opens the store. Until that restart,
  `MigrationRestart.seen` shows a `done` move as `restarting` to its `status` call, its `status` event and its gate, so
  the gate stays closed and no client takes the empty store for the moved one. Without it, VS Code's Agent Manager read
  the moved sessions as missing and dropped them from `.kilo/agent-manager.json`. A server on `kilo.db` reads the
  converted sessions from the file and needs no restart.
- **The report** at `done`: sessions moved (chosen minus skipped), left behind (not chosen), skipped with their reasons
  (the engine's list from the `kv` row `kilocode.migration.v1-v2`), the items (see "The Kilo v1 files beside the
  sessions (step 10)"), `worktrees` (see "The Agent Manager across the move (step 13)"), the backup, `removed` and
  `kept` (step 19).
- **Machines without v1 data.** At its start, a server writes `v2-install.json` with `no_v1_data` when there is no
  record and the store is missing or a v2 store (Decision, 2026-12-13), so Kilo v1 apps stop instead of running their
  migrations on the store v2 creates. Only for `kilo.db`: a channel build's own store says nothing about the v1 store.
- Tests: `packages/kilo-cli/test/migration-move.test.ts` (choices refused with nothing written; a move without and with
  a backup; a window; the restart asked once by a server in memory and the conversion in the next; a move stopped after
  its first batch and finished by the next server with no session converted twice; a failure that waits for `resume`;
  the `no_v1_data` record; a real `serve --stdio` that runs the move through the API, starts again on `kilo.db` and
  serves the sessions; a second real server that follows the move, says `done` only once it serves the moved sessions).

## The Kilo v1 files beside the sessions (step 10)

`MigrationExtras` (`packages/kilo-cli/src/migration/extras.ts`) converts them at the end of `converting`, before the
report. Each conversion can run again (a server that stops before `done` repeats it with the same result).

- **Prompt history and stash.** The source is the file v1 used: `D/state/<file>` when it exists (v1's fallback state
  folder is sticky once it exists, `origin/main:packages/core/src/kilocode/global.ts:38-51`), else `S/<file>`. Each v1
  line becomes v2's: history `{ input, parts, mode }` becomes `{ text, files, agents, pasted, mode }`, stash
  `{ input, parts, timestamp }` becomes `{ prompt, timestamp }`. A pasted text part (`source.text`) becomes a `pasted`
  entry, a file part becomes a file with its URL as `uri`, `filename` as `name`, `source.text` as `mention` and
  `source.path` as `path`, an agent part an agent with its mention. A text part without a source is the input itself
  and is left out; an MCP resource attachment, which v2 prompts can't hold, is left out with its text kept in `text`.
  Lines already in v2's format stay as they are; unreadable lines are left out and counted in the outcome's `detail`.
  The result goes to v2's `S/<file>`, after the v1 lines any lines a v2 TUI wrote there before the move, the last 50
  kept, as v2's TUI keeps. The backup copies `S/` and `D/state/` originals.
- **Global TUI config.** `tui.json` with `tui.jsonc` merged over it (v1's order, objects merged deeply), and `kv.json`
  from the folder v1 used, go through upstream's own conversion (`ConfigMigration.run`) in a scratch folder. The result
  becomes `C/cli.json`; when `cli.json` exists (a v2 TUI may have run its own migration before the move), only the
  settings it lacks are added, keeping its comments. The v1 files stay.
- **Sandbox settings** (step 21, `MigrationSandbox`, `packages/kilo-cli/src/migration/sandbox.ts`). v1 keeps a
  session's confinement in one directory in `kilo-sandbox-policy/<sha256 of session id>/<sha256 of directory>.json` and
  the last choice in a directory in `kilo-sandbox-preference/<sha256 of directory>.json`, beside its state folder
  (`origin/main:packages/opencode/src/kilocode/sandbox/store.ts:19-31`, `preference.ts:8-12`); beside `D/state`, that
  is in `D`, once v1's fallback state folder exists. v2's sandbox plugin reads the same JSON (`enabled`, `mode`,
  `allowedHosts`, `writablePaths`, `version`; a boolean) under the same names from `S/sandbox/policy` and
  `S/sandbox/preference` (`packages/kilo-plugin/src/sandbox/store.ts`, `preference.ts`), and the move keeps session
  ids and directories, so each file is copied byte for byte (folders `0700`, files `0600`, through a temporary file).
  Only the folder v1 was reading is copied, and only the policies of the moved sessions. Left out and counted in
  `detail`: policies of sessions that weren't moved, files in the folder v1 wasn't using, and anything that isn't a
  setting file. A file v2 already has under the same name is kept; an identical one counts as converted, so a run
  repeated after a stop reports the same. v2 reads every field of both formats, so no setting lacks a v2 equivalent.
- **Project TUI config** (`.kilo/tui.json(c)`) is dropped and named (Decision, 2026-12-13).
- **`Report.items`** lists every catalog item found at the end of the session conversion, in catalog order, with its result: `carried`
  and `dropped` from the catalog's handling, `converted` for `convert` items, `failed` with the error in `detail` when
  one of the conversions above failed (the move still ends `done`: the sessions are in), `excluded` for items the user
  left out. `count` is the item's count from detection, read before the conversions write v2's files.
- Tests: `packages/kilo-cli/test/migration-extras.test.ts`, `migration-sandbox.test.ts`, and the report and sandbox tests in `migration-move.test.ts`.

## The server gate (step 10)

On a machine with Kilo v1 data, every server the host starts serves only the move until it is done (Decision,
2026-12-11). `MigrationGate.transform` (`packages/kilo-cli/src/migration/gate.ts`) wraps the whole HTTP app in the
host's `server-process.ts` mirror, outside the routes, so it holds from the first request on, also while plugins load.

- **When it is closed.** Whenever the state is not `no_v1_data` or `done`: `pending` (v1 data in the store, no
  `v2-install.json`), every state of a confirmed move, `failed`, and a `v2-install.json` that can't be decoded (fails
  closed, as the store gate does). Without `v2-install.json` the store is read once per process (a read-only open):
  that answer can't change before a confirmed move writes the file.
- **What gets through.** `POST /api/rpc/kilocode.migration/*`, `GET /api/info`, `GET /api/event` (the migration's
  `status` and `sessions` events), `GET /api/plugin` (clients wait for the migration plugin before they call it) and
  upstream's `GET /api/experimental/migration/v1`, which the TUI polls. Steps 12, 13 and 16 add what their screens
  need, in `MigrationGate.allowed`.
- **The refused call.** HTTP 503 with `{ _tag: "KiloMigrationRequired", code: "migration_required", state, message }`.
  The message says how to finish the move (open Kilo in a terminal, VS Code or Kilo Desktop, or run `kilo migrate`);
  clients show their own copy, keyed on the tag or the code. It is never `SessionNotFoundError`, so VS Code's Agent
  Manager, which prunes the sessions the server reports missing, keeps v1's entries in `.kilo/agent-manager.json`.
- **Only for authorized calls.** An unauthorized call goes on to the server, which answers 401 as for any other call,
  so the gate tells a caller without the password nothing about the machine.
- A machine without v1 data starts and serves normally (test: `packages/kilo-cli/test/migration-gate.test.ts`).

## `kilo migrate` (step 11)

The terminal and script client of the move. It reaches a server like every other command (the background service,
`--standalone` or `--server`) and only calls the `kilocode.migration` RPC: `status`, `inspect`, `start`, `status`
until the move ends, then `report`, or `resume` after a failure. The server does the work; the command decides nothing
the server could. Code: `packages/kilo-cli/src/migrate/` (`flow.ts` is the flow over an injected API and terminal,
`run.ts` the real client and terminal, `choice.ts` the `--sessions` value).

- **Choices as flags** (Decisions, 2026-12-11 and 2026-12-14): `--sessions all|none|<period>` (a duration such as `14d`,
  `2w`, `36h`, or a past date, sent as `since` with the start of the period), `--backup` or `--no-backup`, and `--yes`.
  With `--yes` both `--sessions` and a backup flag are required, so a script never skips the backup by leaving a flag
  out. Without `--yes` it asks in the terminal; without a terminal it refuses and says to pass `--yes`.
- **Questions**: what `inspect` found (sessions with dates and size, what is converted, carried and dropped), which
  sessions (all, the last 2 weeks and 30 days with the counts `inspect` gives for each window, another period, none),
  the backup with its size and the free space, then "Ready?". "Not ready" or a cancelled question changes nothing.
- **Warnings**, the same as the welcome screens: sessions left behind live only in the backup (or may not be
  recoverable without one), shown only when the choice leaves sessions behind; how many Agent Manager worktrees lose a
  conversation (`inspect`'s `agentManager`, with `since` for a window); without a backup there is no way back to v1; update the other Kilo apps; and don't start Kilo v1 or any other
  Kilo app until the move is done, printed again when the move starts or resumes.
- **Following the move**: `status` about twice a second, one progress line per change (bytes while backing up,
  sessions while converting). A dropped connection (the server starts again on `kilo.db`), a 503 and `rpc.unavailable`
  (the migration plugin of the Location isn't loaded yet) are asked again for up to two minutes, so the command waits;
  the server never does (AGENTS.md, "Plugin Loading").
- **The report**: sessions moved, left behind and skipped with reasons, the items by result, the Agent Manager worktrees
  whose sessions weren't moved, the backup, and the restore steps: the backup's `README.txt` with this machine's paths,
  and the restore page.
- **A failed move**: the step and the error, then "Resume the move?" (or `--yes` resumes); declining, or no terminal,
  prints how to resume and the restore steps. A move that is already running is followed to its report; one another
  client started first too.
- Copy: `migration.*` (shared with the welcome screens) and `cli.migrate.*` in `packages/kilo-i18n`, every locale.
- **The old import is gone**: `kilo import v1`, which copied and converted a v1 store inside the CLI process
  (`src/import/`, `importV1`/`mergeV1` in `database.ts`, the conversion in `v1-store.ts`, `v1-migration.ts`), was
  removed. What it did now runs on the server: the window rule in `MigrationInventory.window`, the Kilo steps in the
  engine (step 9), the store guards in `v1-store.ts` (only `inspect` and `holdsV2Store`, with the three tables Kilo v1
  really creates). Step 11 kept `kilo import v1` as a hidden command that only refused and pointed to `kilo migrate`,
  because VS Code's startup offer still ran it; step 13 removed both, with VS Code's Agent Manager session import.
- Tests: `packages/kilo-cli/test/migrate.test.ts` (the flow against a scripted server: every branch, retries through
  the restart, refusals) and `migrate-cli.test.ts` (the real command on throwaway machines: a move with `--yes`, the
  refusals without a terminal with the v1 files byte for byte, a failed backup resumed with `--yes`, no v1 data).

## The TUI welcome (step 12)

On a machine with v1 data the gate refuses every call but the move, and the TUI resolves its workspace (`file.list`,
then `location.get`) and mounts its data providers before any plugin or dialog runs, so before step 12 it exited at
startup with `UnexpectedStatus: 503`. The welcome is therefore not a plugin dialog (Decision, 2026-12-14):

- **Startup check** (`packages/tui/src/kilocode/migration/api.ts`, called from `kilocode/interactive-startup.ts`): when
  the workspace call fails with a 503, the TUI asks `kilocode.migration/status` (asking again while the plugin isn't
  loaded). If the move isn't done, the TUI starts in the folder it was opened in and shows the welcome; any other
  failure stays the startup error it was. A machine without v1 data makes no extra call.
- **Placement**: one marked wrapper in `app.tsx` (`KiloMigrationWelcome`, rung 4) around `PermissionProvider`, so the
  data providers, the app, its prompt and its prompt history mount only after the user continues from the report.
  Nothing reads or rewrites v2's prompt history before the move (Findings, 2026-12-13), and upstream's
  `MigrationOverlay`, which lives inside the app, is never shown during the move. The gate's allow list is unchanged.
- **One window asks** (`flow.ts`): the questions are behind a Flock lease (`<state>/locks`, heartbeat, held while the
  questions are open). Other windows say another Kilo window is setting up the move, follow the status, show the
  progress once it starts, and take over the questions if that window closes.
- **Screens** (`welcome.tsx`): what `inspect` found; which sessions (all, the last 2 weeks and 30 days with counts,
  none); the backup with its size and the free space; the warnings, with the Agent Manager count, and "Start the move" or "Not ready, quit Kilo"; the
  progress with a bar, across the restart onto `kilo.db` ("Waiting for the Kilo server…"); the report with the restore
  steps and "Continue to Kilo"; a failure with resume and the restore steps; `start`'s refusals. The screen scrolls and
  keeps its bottom (the question and its choices) in view on short terminals.
- Copy: `tui.migration.*` plus the shared `migration.*` and `cli.migrate.*` keys, every locale. Story:
  `OPENCODE_STORY=kilo-migration` (`kilocode/migration/story.tsx`), one key per state. Tests:
  `packages/tui/test/kilocode/migration-welcome.test.tsx`.

## The Agent Manager across the move (step 13)

Session ids and the shared `.kilo/agent-manager.json` carry over (steps 6 and 9), so a moved session keeps its worktree
tab. A session outside the chosen window, with `none`, or skipped isn't moved; the first time v2's Agent Manager opens
the project it drops that session from the file (`pruneSubagents`, which also drops subagent sessions), and the
worktree keeps its files without that conversation (Decision, 2026-12-14). The move tells the user:

- **`MigrationAgentManager`** (`packages/kilo-cli/src/migration/agent-manager.ts`) reads each known project's
  `.kilo/agent-manager.json` (only reads; a missing or unreadable file counts as no worktrees) and keeps, per
  worktree, the sessions the v1 store has.
- **`inspect`** returns `agentManager: { worktrees, outside? }`; the welcome screens show it next to the left-behind
  warning before the user confirms. **The report** names each worktree with sessions that weren't moved:
  `worktrees: [{ project, path, branch?, sessions }]`, `sessions` being how many weren't.
- **The backup** copies each known project's file to `projects/<n>/.kilo/agent-manager.json`, and its README has a
  step that copies each back.
- **The left-behind warning** (Decision, 2026-12-14): when the choice leaves sessions behind and the backup is off, the
  welcome screens say those sessions may not be recoverable (`migration.warning.leftLost`); the backup stays optional.
- Test: `packages/kilo-cli/test/migration-agent-manager.test.ts`: three worktrees, sessions inside and outside the
  window and one skipped; a real `serve --stdio` runs the move, the report names the two worktrees, the backup holds
  the file byte for byte, and VS Code's `WorktreeStateManager` with `pruneSubagents` against the server shows exactly the
  moved sessions in their worktrees.
- Not covered: a project the v1 store doesn't know, and a `.kilocode/agent-manager.json` v1 VS Code never moved into
  `.kilo/` (workbook Findings, 2026-12-14).

## The VS Code welcome (step 13)

VS Code shows the move in its sidebar, the way the TUI shows its welcome (Decisions, 2026-12-14 and 2026-12-15). The
server decides; the extension only follows it through the `kilocode.migration` RPC and never reads Kilo v1's files.

- **The watch** (`packages/kilo-vscode/src/migration-watch.ts`). On each server start the host asks `status` until the
  server serves everything (`no_v1_data` or `done`), every 250 ms until the first answer and then every second. It
  waits for the migration plugin: while the RPC says `rpc.unavailable` it asks again, and a plugin list that has
  loaded without `kilocode.migration` means the server has no gate. During the restart onto `kilo.db` the call fails
  for a moment and is asked again. The client waits; the server never does.
- **The hold while the move is pending.** The event-stream listeners (the Agent Manager, the organization badge, the
  speech status), the cost alerts, the indexing consent call and the browser settings migration start only once the
  watch says the server serves everything. Every Agent Manager state access (project init, the load and its legacy
  `.kilocode` move, every save) awaits `agentManagerStateReady` (`src/agent-manager/project/migration-hold.ts`), so
  `.kilo/agent-manager.json`, its `.kilocode` copy and `.git/info/exclude` stay byte for byte until the move is done.
  The work style probe reads a refused session list as "skipped", not as a machine without sessions.
- **The sidebar** (`webview-ui/src/v2/migration.tsx`) mounts the app only once the host says the server serves
  everything; it always waits for the first answer, because an app mounted on a gated server keeps the refusals it got.
  The other panels (`src/migration-panels.ts`): while pending, the commands of the Agent Manager, Settings, Profile,
  Marketplace, Changes and Subagent panels focus the sidebar, and a panel VS Code restores shows one line pointing to
  the sidebar and loads once the move is done.
- **The welcome card** (`src/migration-welcome.ts` on the host, `webview-ui/src/v2/migration.tsx` in the sidebar). The
  host runs the card on top of the watch and pushes it to the sidebar (`migrationState`, a `MigrationView` from
  `src/shared/migration-state.ts`); the sidebar posts the user's answers (`migrationAction`), and the host makes every
  call (`inspect`, `start` with `client: "vscode"`, `resume`, `report`), as the work style picker does. Same content
  and order as the TUI and `kilo migrate`: what `inspect` found, with the items grouped by their `handling` and named
  by their id (the card names no item, so an item that changes from dropped to converted needs no client change); the
  sessions question (all, last 2 weeks, last 30 days with their counts, none); the backup with its size and the free
  space; the warnings before the user confirms (left behind, with "may not be recoverable" without a backup, and the
  Agent Manager count when the choice leaves sessions behind; no backup; update your other Kilo apps; don't start
  another Kilo client until the move is done); Start, and Not ready, which changes nothing and keeps the card on the
  questions (Decision, 2026-12-14). Start shows the progress across the restart onto `kilo.db`; a failure shows its
  step and message, the restore steps, and Resume when it is resumable. A card that showed the move ends on the report
  (moved, left behind, skipped, the items by outcome, the Agent Manager worktrees not moved, the backup and the restore
  steps) and the app mounts on Continue; a machine without v1 data or already moved opens the app at once. A refusal
  of `start` is shown in words; `already_started`, `not_resumable` and `no_v1_data` mean another client got there
  first and are not errors: the card follows the status.
- **One window asks.** Once the sidebar asks for the card and the move is pending, the host takes the TUI's Flock
  lease `kilo-migration-welcome` in the `locks` folder of the Kilo state folder (`<profile>/state/kilo` or
  `<XDG_STATE_HOME>/kilo`), so VS Code and TUI windows take turns. A window without the lease shows that another Kilo
  window is setting up the move and follows the status. Both clients use `staleMs: 600_000` for this lease only.
  A waiter can take over on release or after more than 10 minutes without a heartbeat. A short sleep no longer
  triggers takeover. After a longer sleep both windows may ask, but the server accepts only one start. The holder
  releases the lease when the move leaves `pending`.
- **Tests**: `migration-watch.test.ts` (the restart, a missing or loading plugin, a failed move), the byte-for-byte
  `agent-manager-migration-hold.test.ts`, `migration-panels.test.ts`, `migration-welcome.test.ts` (questions, Not
  ready, Start, progress, report, resume, refusals, the lease with two windows on a real Flock folder),
  `migration-gate-render.test.ts` (every card state rendered) and the 503 case in `work-style-host.test.ts`.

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
   it. The move is exclusive: after confirmation, stop normal Kilo activity. The server gates normal operations and
   only one process runs the move. The entire old journal is discarded, not conversation history. The watermark
   bounds the range on resume; it does not guarantee retention of concurrent writes (SQLite can reuse rowids).
   The transaction that finds nothing left writes `{ phase: "sessions" }` so recovery never clears later v2 activity.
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
   the count left behind, the skipped sessions and the incomplete ones (below); progress after each batch (25 sessions
   or one second) carries the ids that landed.
6. **What a session couldn't bring over** (Plan step 25, Decisions of 2026-12-16). The transform's warnings
   (`invalid-message`, `invalid-part`, `orphan-part`) are counted per session and written into
   `kilocode.migration.v1-v2` in the session's own transaction, replacing an earlier try's, so they survive a restart.
   Separately, Kilo v1's core wrote some messages, such as prompts, only to its own `session_message` table, which
   upstream's schema upgrade (`20260804233008_loose_psylocke`) replaces the first time a v2 server opens `kilo.db`. Just
   before the record goes to `restarting` (after the backup, or in `start` without one, under the move's lock),
   `MigrationHistory.keep` (`history.ts`) copies every such row whose id isn't in v1's `message` table, verbatim, into
   the Kilo-owned table `kilo_v1_session_message`, only while `session_message` still has v1's shape (its foreign key
   points at `session`); a store with nothing to keep isn't written to. The rows stay out of v2's history. The report's
   `sessions.incomplete` lists each moved session with either, its reasons and counts (`v1-session-message` for the kept
   rows), and step 19's cleanup removes nothing while it has an entry (`not_verified`). Clients don't show it yet
   (Follow-up on safety and UX).

Between two transactions the engine yields to the event loop (`setImmediate`), so the server keeps answering. Measured
on a scratch copy of one real v1 store (47.0 GB; 203,040 journal rows; 254 sessions), copied out of a backup and deleted
afterwards (Decision, 2026-12-12), on an Apple SSD: the journal cleared in 19 s in 228 transactions, all 254 sessions
converted in 5.8 s with none skipped, the WAL never passed 7.8 MB, and the longest pause of the event loop was 0.53 s,
inside the largest single sessions (one transaction each, on purpose); in the journal it was 0.36 s. A synthetic store
of the same size (184,084 rows of 250 KB) took 86 s for the journal, so it is no guide to real row sizes. Tests:
`packages/kilo-cli/test/migration-engine.test.ts`.

## Kilo-specific v1 files and assets (step 18)

Every Kilo-specific thing a Kilo v1 machine can hold, beyond the sessions, settings and skills, with what v2 does with it
today and the handler the move gives it. Found from v1's code (`origin/main` at a360e0ee2a: the database migrations and
drizzle schemas, every `Global.Path.*` use, the VS Code and JetBrains extensions), never from a user's folders. `D`,
`S`, `C` are the Kilo data, state and config folders (`~/.local/share/kilo`, `~/.local/state/kilo`, `~/.config/kilo`).

Detection is `MigrationItems` (`packages/kilo-cli/src/migration/items.ts`): one catalog entry per item with its id, its
handling today and how to find it. `inspect` lists each item found, after `sessions`, `settings` and `skills`. It only
stats files and counts rows; folders that can hold whole git worktrees or indexes (`.kilo/worktrees`, the worktree
pool, a project's `.kilocode`, `indexing`, VS Code's storage) count their direct entries and are never walked. The
project folders come from the store's `project.worktree` and `project_directory.directory`, read in the same snapshot as
the sessions (`MigrationInventory.scan`), so detection never searches the disk for projects. The test helper
`v1Profile` (`packages/kilo-cli/test/lib/v1-machine.ts`) builds a machine with one of every item, all made up; the tests
check that `inspect` finds each one with its catalog handling and leaves every file of it byte for byte.

`handling` is what the move does now. Where the handling is an open product question (workbook Open questions), the item
reports what happens today, usually `drop`, and the step that decides changes the catalog: the step the legacy files question names for those. Step 21 decided the v1 data no v2 code reads (Decisions, 2026-12-15): the sandbox settings are converted, each moved session's organization data (`session-billing`, `session-organizations`) is copied into a Kilo-owned record, and boards, memory, scheduled tasks, session diffs and VS Code storage stay dropped. Dropped items stay where they
are; the backup also holds those under `D` that it copies (step 8).

### Database tables

| Table | What | v1 evidence | v2 today | Handler |
|---|---|---|---|---|
| `session`, `message`, `part` | sessions | `core/src/session/sql.ts` (no Kilo columns) | converted in place by the engine | upstream's `transformSession` in the Kilo engine (step 9); item `sessions` |
| `kilo_board`, `kilo_board_message` | Kilo Swarm boards of a main session and its subagents | migration `20260828074139_kilocode_board`, `core/src/kilocode/board/sql.ts` | nothing reads them; v2's board lives in the board plugin's key/value storage, the `kv` rows `plugin:<hex id>:board/<root>/...` of the same store (`packages/kilo-plugin/src/board/store.ts:10-15`, `packages/core/src/plugin/host.ts:699-707`) | open question, step 21 (convert into the plugin's rows, or drop); item `boards`, `drop` today |
| `kilo_continuation_intent` | idempotency records of "continue in Kilo Cloud", kept 30 days | migration `20261028192305_kilocode_continuation_intent`, `opencode/src/kilocode/session-hosting/continuation.ts:54` | v2 has no cloud continuation | dropped, named in the report; item `continuation-intents` |
| `kilo_session_billing` | each session's billing scope: `source` (the root session), `history` and `pin` (a real binding `{ origin, account, organization }` from v1 builds of 2026-12-03 to 2026-12-06); created at first use, not by a migration | `opencode/src/kilocode/session/execution.ts:16-49` | no reader | `convert`: copied with the session's organization data into its record (`MigrationOrganizations`, step 21; see "Each session's organization record (step 21)"); item `session-billing` |
| `kilo_am_project`, `kilo_am_section`, `kilo_am_tab`, `kilo_am_worktree`, `kilo_subscription` | none | no v1 code or release creates them (`git log -S` on `origin/main` and every branch finds them only in v2's `kiloV1Tables`, `packages/kilo-cli/src/v1-store.ts:122-131`, added in fb741ae239 on 2026-11-10; the kilo2 development stores were plain v2 stores and never had them either) | were listed in the old import's store guard, harmlessly | none needed; step 11 removed them with the old import |
| upstream's `todo`, `permission`, `session_share`, `project_directory`, `session_input`, `session_message`, `session_context_epoch`, `workspace`, `account`, `account_state`, `control_account`, `credential`, `data_migration` | upstream state | `core/src/database/migration/*` | v2's own schema migrations on open; `credential` gets `auth.json` | upstream; step 19 removes the v1 tables |
| `event`, `event_sequence` | the v1 event journal | `core/src/event/sql.ts` | cleared by the engine; never read in bulk | upstream rule, the engine's journal step (step 9) |
| indexes `recall_part_search_idx`, `recall_message_role_idx`, `part_session_step_finish_idx`, `message_session_time_created_id_idx` | Kilo indexes on v1 tables, no data | `core/src/kilocode/session/recall-*.ts`, `core/src/session/sql.ts:84-113` | go with the v1 tables | step 19 |

### Files and folders

| Item | Where | What | v1 evidence | v2 today | Handler (step) |
|---|---|---|---|---|---|
| `logins` | `D/auth.json` | provider keys, the Kilo login | `opencode/src/auth/index.ts:12` | imported into `credential` when `kilo.db` first opens (`import_legacy_credentials`) | upstream, `convert` (Decision 2026-12-11) |
| `mcp-logins` | `D/mcp-auth.json` | MCP OAuth tokens | `opencode/src/mcp/auth.ts:40` | no reader | dropped, named (Decision 2026-12-11) |
| `memory` | `D/memory/<slug>-<hash>/` | Kilo Memory per project | `kilo-memory/src/storage/paths.ts:90-118` | no Kilo Memory in v2 | open question, step 21; `drop` today |
| `plans` | `D/plans/` | plan files | `opencode/src/session/session.ts:424-426` | same path (`packages/kilo-plugin/src/plan/plan-file.ts:23-25`) | `carry` |
| `scheduled-tasks` | `D/storage/wakeup/`, `D/storage/cron/` | pending wakeups and cron tasks | `opencode/src/kilocode/wakeup/index.ts:65-66` | v2 keeps them in the native schedule engine and `kv` (`packages/kilo-plugin/src/wakeup/service.ts:1-3`) | open question, step 21 (convert or drop); `drop` today |
| `session-diffs` | `D/storage/session_diff/`, `session_diff_base/` | changed-files summary of each session | `opencode/src/session/summary.ts:138,186` | no reader | open question, step 21; `drop` today |
| `session-organizations` | `D/storage/session-visibility/`, `session-ingest-owner/` | each session's organization (`{ organization }`: an id, `null` for personal, no value for unknown) and the account hash that owns a personal session's sync | `opencode/src/kilocode/session/visibility.ts:22`, `ingest-owner.ts:6` | no reader | `convert`: copied with `session-billing` into each moved session's record (step 21); the moved sessions' files are removed by the cleanup once the record holds their bytes (step 19), the rest is riskier (step 24) |
| `session-export` | `D/session-export.db` (`-wal`, `-shm`), `session-export-workspace.json` | upload queue of the session export | `opencode/src/kilocode/bootstrap.ts:85-90` | no reader; v2 uses `D/session-sync/spool` | dropped, named (unsent entries) |
| `managed-permissions` | `D/managed-permissions-v1/` | cached organization permissions | `opencode/src/kilocode/permission/managed-context.ts:105` | no reader; refetched | dropped, named |
| `retention` | `D/retention/state.json` | last retention run | `opencode/src/kilocode/session/retention.ts:326` | v2 keeps its own in `kv` | dropped, named |
| `telemetry-id` | `D/telemetry-id` | machine id | `kilo-telemetry/src/identity.ts:42-51` | same path (`packages/kilo-gateway-core/src/machine.ts:9-25`) | `carry` |
| `telemetry-profile` | `D/telemetry-profile.json` | telemetry identity cache | `kilo-telemetry/src/identity.ts:18,79-107` | v2 has no such telemetry | dropped, named |
| `worktree-pool` | `D/worktree-pool/` | VS Code's warm worktrees | `kilo-vscode/src/agent-manager/pool/home.ts:25` | same path (Decision 2026-12-11) | `carry` |
| `prompt-history`, `prompt-stash` | `S/prompt-history.jsonl`, `S/prompt-stash.jsonl`, or v1's fallback `D/state/` | TUI prompts: v1 `{input, parts, mode}`, stash `{input, parts, timestamp}` | `tui/src/prompt/history.tsx:9-25,53`, `stash.tsx:9-13,36` | same path; v2's `{text, pasted, ...}` and `{prompt, timestamp}` drop every v1 line and rewrite the file (`packages/tui/src/prompt/history.tsx:73-111`, `stash.tsx:16-45`) | Kilo step `MigrationExtras.prompts` (step 10): v1's lines into v2's, from `D/state` when v1 used it, into v2's state folder; `convert` |
| `tui-state` | `S/model.json`, `session.json`, `frecency.jsonl` | recent models, pinned sessions, file frecency | `tui/src/context/local.tsx:185,489`, `prompt/frecency.tsx:42` | same paths and formats (`packages/tui/src/context/local.tsx:646-671`, `model-preference.ts:94-142`) | `carry` |
| `indexing` | `S/indexing/` | codebase index cache | `opencode/src/kilocode/indexing.ts:449` | same path (`packages/kilo-plugin/src/indexing/index.ts:173`) | `carry` |
| `runtime-state` | `S/plugin-meta.json`, `background-process/`, `session-turn/`, `daemon.json`, `claude-migration.json` | process and runtime records | `opencode/src/plugin/meta.ts:49`, `kilocode/background-process/index.ts:216-254`, `kilocode/session/turn.ts:29-34`, `kilocode/daemon/daemon.ts:89-102`, `kilocode/config/claude-migration.ts:18,115` | no reader | dropped, named |
| `sandbox-settings` | `kilo-sandbox-policy/`, `kilo-sandbox-preference/` beside `S` (in `D` under v1's fallback) | sandbox policy per session, preference per folder | `opencode/src/kilocode/sandbox/store.ts:10-31`, `preference.ts:8-23` | same formats and file names under `S/sandbox/policy` and `S/sandbox/preference` (`packages/kilo-plugin/src/sandbox/root.ts:15`, `store.ts:18`, `preference.ts:7`) | `convert`: copied as they are for the moved sessions (`MigrationSandbox`, step 21; see "The Kilo v1 files beside the sessions"); the copied originals are removed by the cleanup (step 19), the rest is riskier (step 24) |
| `tui-config` | `C/tui.json`, `S/kv.json` | TUI config and key/value state | `opencode/src/config/tui.ts:203`, `tui/src/context/kv.tsx:15` | turned once into `C/cli.json` (`packages/cli/src/config/migrate.ts:100-107`) | Kilo step `MigrationExtras.tuiConfig` (step 10) with upstream's conversion, also when the TUI never ran; `convert` |
| `tui-config-jsonc` | `C/tui.jsonc` | TUI config; v1's settings write it when no TUI config exists | `opencode/src/kilocode/tui/config.ts:26,64-70` | v2's migration reads only `tui.json` | Kilo step `MigrationExtras.tuiConfig` (step 10), merged over `tui.json` as v1 does; `convert` |
| `legacy-config` | `C/config.json`, `opencode.json(c)`, `config`, `.bash-permission-migrated` | older config names and a v1 marker | `opencode/src/config/config.ts:473-503`, `kilocode/config/config.ts:483-496` | no reader (`principles.md` section 4) | the legacy files open question; `drop` today |
| `jetbrains-settings` | `C/legacy-settings.json`, `legacy-migration-status` | v1 JetBrains' import of its older plugin | `kilo-jetbrains/.../cli/KiloCliConfigPath.kt:8-14` | no reader (JetBrains v2 out of scope) | left in place, named |
| `legacy-home` | `~/.kilo/`, `~/.kilocode/` config contents, `~/.kilocode/cli/global/settings/custom_modes.yaml`, `~/.kilocodemodes` (not `~/.kilo/bin`, the installer's folder) | home config folders, rules, workflows, modes | `opencode/src/config/paths.ts:23-41`, `kilocode/rules-migrator.ts:12`, `workflows-migrator.ts:16-17`, `modes-migrator.ts:400-406`, `install:70` | no reader | the legacy files open question; `drop` today |
| `global-kilocodeignore` | `~/.kilocode/.kilocodeignore` | ignore rules v1 applies in every project | `opencode/src/kilocode/ignore-migrator.ts:11,156-164` | no reader: v2 reads only each project's own `.kilocodeignore` (`packages/kilo-plugin/src/project-ignore.ts`), so these rules stop applying | dropped and named in the report as its own item (Decision 2026-12-14); `drop` |
| `agent-manager` | `<project>/.kilo/agent-manager.json` | VS Code Agent Manager state | `kilo-vscode/src/agent-manager/constants.ts:20-33` | same file and format; session ids carry over (Decision 2026-12-11) | `carry` |
| `agent-manager-scripts` | `<project>/.kilo/setup-script*`, `run-script*` | worktree setup and run scripts | `kilo-vscode/src/agent-manager/SetupScriptService.ts:13-17`, `run/service.ts:5-9` | same paths | `carry` |
| `worktrees` | `<project>/.kilo/worktrees/` | Agent Manager worktrees | `kilo-vscode/src/agent-manager/constants.ts:28` | same path; the move never touches them | `carry` |
| `jetbrains-agent-manager` | `<project>/.kilo/jetbrains.json`, `worktree-names.json` | v1 JetBrains Agent Manager | `kilo-jetbrains/.../rpc/KiloWorktreeRpcApiImpl.kt:1883,2063-2071` | no reader | left in place, named |
| `project-rules`, `project-workflows`, `project-mcp` | `<project>/.kilo/rules*/`, `.kilo/workflows/`, `.kilo/mcp.json` | project rules, workflows, MCP servers | `opencode/src/kilocode/rules-migrator.ts:11`, `workflows-migrator.ts:14`, `mcp-migrator.ts:177-178` | read in place (`packages/kilo-plugin/src/project-rules.ts:25-33`, `packages/core/src/kilocode/config/project-workflows.ts`, `project-defaults.ts`); rules apply to every agent, not per mode | `carry` |
| `project-tui-config` | `<project>/.kilo/tui.json(c)` | project TUI config | `opencode/src/config/tui.ts:195` | no reader | dropped and named in the report: v2 has no project TUI config (Decision 2026-12-13; Open question whether to revisit); `drop` |
| `legacy-project-used` | `<project>/.kilocodeignore`; in `<project>/.kilocode/`: `agent-manager.json`, `worktrees/` (each worktree's own `.kilocode/metadata.json` inside), `setup-script`, `setup-script.{sh,ps1,cmd,bat}`, `config.json` | the project ignore rules, legacy Agent Manager files, the project id | `opencode/src/kilocode/ignore-migrator.ts:10,166-168`, `kilo-vscode/src/agent-manager/constants.ts:22-33` (v1), `kilocode/project-id.ts` | read where they are: `ProjectIgnorePlugin` enforces the `.kilocodeignore` for read and edit (`packages/kilo-plugin/src/project-ignore.ts`), VS Code's Agent Manager moves the Agent Manager files into `.kilo/` (`packages/kilo-vscode/src/agent-manager/constants.ts:26-34`), the review tool and the Agent Manager read each worktree's `metadata.json` (`packages/kilo-plugin/src/review/worktree.ts`), the gateway sends `config.json`'s `project.id` (`packages/kilo-gateway-core/src/project.ts:43-55`) | `carry` (Decision 2026-12-14; PR #17023 review) |
| `legacy-project` | the rest of `<project>/.kilocode/` (v1 config such as `kilo.json`, rules, workflows, `mcp.json`, `run-script*`), `.kilocoderules`, `.kilocodemodes` | legacy Kilo Code project files v2 doesn't read | `opencode/src/kilocode/rules-migrator.ts:7`, `modes-migrator.ts:416` | no reader; a core test pins that `.kilocode/kilo.json` is ignored | the legacy files open question; `drop` |
| `vscode-storage` | VS Code `globalStorage/kilocode.kilo-code/`: `tasks/`, `settings/mcp_settings.json`, `settings/custom_modes.yaml`, `workflows/`, `skills/` | old Kilo Code tasks v1 can still import, MCP servers, modes, workflows, skills | `kilo-vscode/src/legacy-migration/sessions/migrate.ts:37-41`, `opencode/src/kilocode/paths.ts:14-29`, `mcp-migrator.ts:157`, `modes-migrator.ts:400` | no reader; v2 is another extension (`kilocode.kilo-code-v2`) | the legacy files open question, and the tasks in the open question, step 21; `drop` today |
| `kilo-account` | `kilo-uts` (macOS `~/Library/Application Support`, Windows LocalAppData, Linux XDG data) and the OS credential store | v1's `kilo account` store | `opencode/src/kilocode/account/local.ts:28-43` | v2 uses its own `kilo2-uts` | dropped, named (Decision 2026-12-11) |

Left out of the list on purpose: folders upstream owns and v2 shares at the same path (`D/snapshot`, `D/tool-output`,
`D/log`, `D/repos`, `D/worktree`, `S/locks`, the cache folder); client-owned state no server can or should read (VS Code
settings `kilo-code.new.*`, globalState and secrets, which a different extension id can't reach; JetBrains IDE storage;
Kilo Desktop's Electron profile, whose Kilo config folder the backup copies); and Kilo Desktop's own config layer, which
Desktop regenerates.

Found while listing (workbook Findings, 2026-12-12): v1 keeps its state in `D/state` when the XDG state folder can't be
used, while v2 falls back to `D/kilo` (`packages/kilo-cli/src/global-boot.ts:36-42`), so on such a machine the backup
misses the prompt history and stash and v2 never reads them (steps 8 and 10); v2's one-time TUI migration misses
`tui.jsonc`, the file v1's settings write (step 10); and VS Code v2 moves `.kilocode` Agent Manager files on the client
(`packages/kilo-vscode/src/agent-manager/constants.ts:23-55`), which by the server-owns-the-move rule belongs on the
server (step 13). Step 10 handles the first two (see "The Kilo v1 files beside the sessions (step 10)").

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

## Each session's organization record (step 21)

`MigrationOrganizations` (`packages/kilo-cli/src/migration/organizations.ts`) copies each moved session's organization
data at the end of `converting`, after the session conversion, like the files above (Decisions, 2026-12-15). No v2 code
reads v1's three sources yet; the v2 features that will (per-session cost visibility under an organization's
`hide_session_dollar_values` policy, billing pin enforcement, the cloud sync owner) read this record instead.

- **Sources**, per moved session: `D/storage/session-visibility/<sha256 of session id>.json` (`{ organization }`), the
  session's `kilo_session_billing` row (`source`, `history`, `pin`) and `D/storage/session-ingest-owner/<sha256 of
  session id>.json` (a JSON string, the 64-hex account hash).
- **Place**: one row of v2's `kv` table in `kilo.db`, in the plugin-storage namespace of `kilocode.session-organization`,
  keyed by the plain session id: `plugin:<each character of the plugin id as 4 hex digits>:<session id>`
  (`storage` in `packages/core/src/plugin/host.ts:699`). A Kilo plugin with the id `kilocode.session-organization`
  reads one session's record with `ctx.storage.get(sessionID)`, a primary-key lookup; other Kilo plugins go through
  that plugin, since plugin storage is per plugin id. No upstream file and no schema migration is involved; the test
  reads the records back through `storage(...)`, so a change of the key encoding fails it.
- **Format** (`MigrationOrganizations.SessionRecord`):

  ```json
  {
    "format": 1,
    "sessionID": "ses_...",
    "visibility": "{\"organization\":null}",
    "billing": { "source": null, "history": "{\"organization\":\"<id>\"}", "pin": "{\"binding\":{...}}" },
    "ingestOwner": "\"<64 hex>\""
  }
  ```

  Each value is the text v1 stored: the file's text, each column as text or `null`. A missing source is a missing key,
  and a session with none of the three gets no record. So `{}` (unknown) and `{"organization":null}` (personal), a pin
  `{"binding":null}` and a real binding, and an unreadable file all survive; readers parse with v1's rules
  (`origin/main:packages/opencode/src/kilocode/session/visibility.ts:14-31`, `execution.ts:13-21`,
  `ingest-owner.ts:8-13`). About 200 to 400 bytes per session.
- **Runs** only once `v2-install.json` says `restarting` or `converting` (after a requested backup passed), on its own
  connection to the store. A record already there with the same content counts as copied, so a run repeated after a stop
  reports the same; a different one is kept and counted. The outcome of both `session-billing` and
  `session-organizations` in `Report.items` (in `v2-install.json`) is `converted` with the counts in `detail`, or
  `failed` with the error; that outcome is the record step 19's cleanup checks before it removes the originals.
- **Left as they are** until the cleanup: the originals. Step 19's cleanup removes each moved session's files once its
  record holds their exact bytes and the backup holds them too; the `kilo_session_billing` table stays (step 24).
  Sessions that weren't moved keep their data in place and in the backup (`storage/` and the store archive).
- Tests: `packages/kilo-cli/test/migration-organizations.test.ts`.

## Cleaning up after the move (step 19)

`MigrationCleanup` (`packages/kilo-cli/src/migration/cleanup.ts`) runs in the `cleaning` state, right after the report
is written (Decisions, 2026-12-16). v2 works with every original in place; the cleanup removes only what is clearly safe,
and the rest waits for step 24 after GA or stays.

- **Verified move.** All of: the user chose a backup and it `passed` with a readable `backup.json`; no item `failed` and
  no session skipped; the store is `kilo.db` in the data folder (not another channel's store); every moved session is in
  `session_v2`; no other program has `kilo.db` open. Without a backup nothing is removed (`no_backup`). A move that
  isn't verified removes nothing (`not_verified`). Another program holding the store also fails the check while a
  second Kilo v2 app is open, because lsof can't tell a v2 server from a v1 app: the cleanup then records
  `cleanup.state: waiting`, the move still ends `done`, and each later server start checks again, once, until it finds
  no other program on the store (Decision, 2026-12-16).
- **Per file**, the file must be a regular file inside the group's folder, Kilo v2 must hold the same bytes (the
  session's organization record, or the same name under `<state>/sandbox`), and the backup must hold the same bytes:
  its `backup.json` entry for that path has the file's SHA-256, and the copy in the backup hashes to it again now.
  Otherwise the file stays (`differs_from_v2`, `not_in_backup`). A path outside the groups' folders is never removed.
  A file whose different Kilo v2 value the move kept is already listed as `v2_value_kept` (below), so it gets no second
  `differs_from_v2` entry; it stays all the same, since its bytes differ from v2's.
- **Resumable.** Before the first file goes, `v2-install.json` records `cleanup: { state: "removing", planned }`. A stop
  leaves `cleaning`; the next server checks again and finishes the list, counting files already gone as removed. Running
  it again after it finished changes nothing. A failure never fails the move: the files stay, the move ends `done` and
  the cleanup waits for the next start. Empty folders stay.
- **Recorded** in the report (and so in `v2-install.json`): `removed`, every removed file; `kept`, each item (or the
  files of one) left in place with its reason (`used_by_v2`, `later_version`, `no_backup`, `not_verified`,
  `not_in_backup`, `differs_from_v2`, `remove_failed`); and the detail of `session-organizations` and `sandbox-settings`
  says how many originals were removed. Clients don't show it yet (Follow-up on safety and UX); `report` serves it.
- **Values Kilo v2 already had** (Plan step 25, Decision of 2026-12-16). When `sandbox-settings`, `session-billing` or
  `session-organizations` finds a different Kilo v2 value (a sandbox file of the same name, a record whose billing, or
  whose organization files, differ), the move keeps v2's and lists it first in `kept`, as `v2_value_kept` with a count
  and the sessions (`sessions`) or, for sandbox preferences, the v1 files (`paths`). The item stays `converted`, and its
  `count` is the copy's own: the values it copied or found already copied, not the inventory's count. Billing and
  organization data are counted apart. `Kept.reason` accepts any text, so a build that reads a record a later build
  wrote with a new reason still reads it (`readInstall` decodes `v2-install.json` strictly).
- **The backup restore** still brings v1 back: the README copies whole folders back, the removed files among them.

The three lists of step 19's re-check (workbook Findings and Decisions, 2026-12-16; `D` data, `S` state, `C` config):

| List | What | Why |
|---|---|---|
| safest, removed by step 19 | the moved sessions' `D/storage/session-visibility/<sha256 of id>.json` and `D/storage/session-ingest-owner/<sha256 of id>.json`; the moved sessions' `kilo-sandbox-policy/<sha256 of id>/*.json` and `kilo-sandbox-preference/*.json` in the folder v1 was using | no v2 reader; v2 holds the same bytes; in the backup |
| riskier, step 24 after GA | every v1 table in `kilo.db` (`session`, `message`, `part` and their 4 Kilo indexes, `kilo_board`, `kilo_board_message`, `kilo_continuation_intent`, `kilo_session_billing`) and their space, with the sessions left behind; the step 21 originals of sessions not moved, in the folder v1 wasn't using, or different from v2's copy; `D/storage/session_diff`, `session_diff_base`, `wakeup`, `cron`, VS Code's v1 storage; `D/mcp-auth.json`; files the backup doesn't hold (`D/session-export.db*`, `session-export-workspace.json`, `managed-permissions-v1/`, `retention/`, `telemetry-profile.json`, `S/plugin-meta.json`, `background-process/`, `session-turn/`, `daemon.json`, `claude-migration.json`); `C/legacy-settings.json`, `legacy-migration-status`, `config.json`, `opencode.json(c)`, `config`, `.bash-permission-migrated`, `tui.jsonc`; v1's `D/state` prompt files; `~/.kilo`, `~/.kilocode`, `~/.kilocodemodes`, `kilo-uts` | v2 code still reads the v1 tables, dropping `session` cascades into the boards, a later step may convert the dropped kinds, or the backup doesn't hold them |
| keep | `D/auth.json`, `plans/`, `telemetry-id`, `worktree-pool/`, `memory/` (v2's home memory shares it), `S/prompt-history.jsonl`, `prompt-stash.jsonl`, `model.json`, `session.json`, `frecency.jsonl`, `indexing/`, `C/tui.json`, `S/kv.json`, v2's tables, `D/snapshot`, `log`, `repos`, `tool-output`, `worktree`, the cache, Kilo Desktop's config, every file in a project folder, the backup | v2 reads it, or it is shared |

Tests: `packages/kilo-cli/test/migration-cleanup.test.ts` (the removal after a verified move with every other file byte
for byte; nothing without a backup; nothing while another program holds the store, then a later server start removes
it; nothing for a move that isn't verified, failed or never confirmed; a file v2 holds differently or the backup
lacks; a stop halfway, then a resume and a second run; the README restore after the removal).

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
| `state-parent/kilo-sandbox-policy/`, `kilo-sandbox-preference/` | Kilo v1's sandbox settings beside the state folder (step 21) |
| `data/kilo-sandbox-policy/`, `kilo-sandbox-preference/` | the same beside v1's fallback state folder, in the data folder (step 21) |
| `config/` | the global config folder, whole |
| `desktop/<channel>/` | each Kilo Desktop channel's `plugins/kilo.core/agent/runtime/config/kilo` in Electron's app data folder |
| `desktop-state/<n>/` | Kilo v1's sandbox settings beside each Kilo Desktop channel's state folder, numbered in `migration.bound.desktop` order (step 25) |
| `projects/<n>/.kilo/agent-manager.json` | each known project's Agent Manager file, numbered in the store's project order; the README copies each back to where it was (step 13) |
| `README.txt` | restore steps with this machine's paths, no Kilo app needed |
| `backup.json` | every file with its size and SHA-256; written last |

- **Gzip, not zstd.** Bun has zstd, but the stock `tar` on macOS can't unpack zstd without a separate `zstd` program, and
  the restore must work with what the machine ships. Every macOS, Linux and Windows 10+ `tar` unpacks `tar -xzf`. Each
  entry has a pax header with its exact size, because ustar sizes stop at 8 GiB.
- **Only complete under its final name.** The backup is built in `<folder>.partial` and renamed into place after the
  check. A stopped backup leaves the partial folder; the next run deletes it and starts again. A complete folder under
  the recorded name is this move's (a run stopped between the rename and the record), and is checked again (below). A new move
  picks a folder that doesn't exist (`kilo-legacy-v1`, then `-2`, ...), so an earlier move's backup is never reused, and
  a folder in the way fails with `backup_folder_exists` without touching it.
- **Checked against the store.** The store and its `-wal` are hashed while the archive is written, the archive is read
  back and every entry's SHA-256 compared, and the files' size, change times and inode must be the same before and
  after; otherwise `backup_mismatch`. Plain copies are hashed on both sides.
- **Checked again whenever the move passes its step** (Plan step 25, Decisions of 2026-12-16 and 2026-12-17). A backup
  made before this pass (the record says it passed, or the folder was completed before its result was recorded) is
  checked by `MigrationBackup.check` before anything opens the store: `backup.json` must name this move's store, else
  `backup_wrong` (not resumable); the archive must unpack to the store files it lists, every copy hash to its entry and
  every link point where it did, else `backup_damaged` naming the files; and the store must still match the archive,
  else `backup_outdated` with the conversations updated since (`session.time_updated` after `createdAt`). Only the store
  counts: a changed login or memory file doesn't make the backup out of date. A short-lived read error (EBUSY, EAGAIN,
  EINTR, EMFILE, ENFILE) is tried once more after 500 ms. The failure carries the finding (`Failure.backup`), and the
  move waits in `failed` until the user chooses through `resume({ backup })`: none checks again; `new` renames the folder
  to `<folder>-set-aside-<YYYYMMDD-HHMMSS>` (`Backup.aside`) and makes a new backup; `none` (damaged only) continues
  without one (`Backup.declined`, state `skipped`, step 19 keeps everything as `no_backup`); `keep` (out of date only)
  continues with it (`Backup.outdated`, not checked for that again). Any other choice is `invalid_choice`. No backup
  folder is ever deleted. `kilo migrate --yes` never chooses: it prints the finding and exits 1. The three clients show
  the finding, the choices (recommended first) and, in the report, what the user chose.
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
`v2-install.json` (only when `migration.backup.state` is `passed`). The page source is in `packages/kilo-docs` on
`origin/main`, published by lane v1 in step 14 (`363e4e1e7e`) and rechecked in step 17. The server's backup folder holds
a `README.txt` with the same steps and the machine's exact paths, which works offline and without any Kilo app (step 8).
Step 1 stops Kilo v2's background service (`kilo service stop`, which stops any OS login unit first so `launchd`/`systemd`
cannot relaunch it) and removes any installed login unit (`kilo service uninstall`) before step 2 moves `kilo.db*` and
`v2-install.json` aside; `kilo uninstall` is not needed to restore v1. Step 4 restores the plain copies, including
`state-parent/` and `desktop-state/<n>/` sandbox settings when present, and step 5 restores each project's
`.kilo/agent-manager.json`.

## How a stopped move resumes

| Stopped during | After a restart |
|---|---|
| `pending` | nothing to resume; the welcome flow shows again |
| `backing_up` | the backup is redone into a clean folder, never reported as complete from a partial copy (step 8) |
| `restarting` | the server is already on `kilo.db`; the engine starts converting |
| `converting` | the engine resumes: the journal from its watermark, the sessions from the `kv` cursor, which moves in the same transaction as each session's rows, so no session is converted twice |
| `cleaning` | the cleanup checks again and finishes the files `cleanup.planned` lists; those already gone count as removed (step 19) |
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
- Nothing is removed before the move is verified and a requested backup has passed, and only the files of the confirmed
  safest list (step 19, "Cleaning up after the move (step 19)").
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
| 11 | `kilo migrate` (done; see "`kilo migrate` (step 11)") |
| 12 | the TUI welcome (done; see "The TUI welcome (step 12)") |
| 18 | the full item list behind `Inventory.items` and `Report.items` (done; see "Kilo-specific v1 files and assets") |
| 19 | the cleanup of the safest list, `Report.removed` and `Report.kept` (done; see "Cleaning up after the move (step 19)") |
| 24 | the riskier leftovers after GA (see the riskier list in "Cleaning up after the move (step 19)") |
