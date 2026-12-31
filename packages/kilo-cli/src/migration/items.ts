// Every Kilo-specific kind of thing a Kilo v1 machine can hold, beyond its sessions, settings and skills, and how the
// move handles it today. `inspect` lists each one found as an `Item`, so clients and the report name it. Detection only
// reads: it stats files and folders and counts rows the store scan already read. Nothing here opens a file for writing.
//
// `handling` is what the move does with the item now: `convert` (rewritten into v2's format, by upstream's code or a
// Kilo step), `carry` (v2 reads it in place, unchanged) or `drop` (not brought over; it stays where it is and in the
// backup when the backup copies it). Items whose handling is an open product question report what happens today, and
// the step that decides changes it here. The list, its evidence and the step that handles each item are in
// migration-tracking/technical-notes/v1-to-v2-migration.md ("Kilo-specific v1 files and assets").
export * as MigrationItems from "./items"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { lstat, readdir } from "node:fs/promises"
import path from "node:path"
import { MigrationInventory } from "./inventory"

export type Input = {
  /** The Kilo data, config and state folders, and Kilo Desktop's own state folders (./bind). */
  readonly paths: {
    readonly data: string
    readonly config: string
    readonly state: string
    readonly desktop?: readonly string[]
  }
  readonly home: string
  readonly env: Record<string, string | undefined>
  readonly store: MigrationInventory.Store
}

type Found = { readonly count: number; readonly bytes: number }

type Definition = {
  readonly id: string
  readonly handling: KiloMigrationRpc.Item["handling"]
  readonly find: (input: Input) => Promise<Found>
}

/** The items found on this machine, in catalog order. An item with nothing found is left out. */
export async function detect(input: Input): Promise<KiloMigrationRpc.Item[]> {
  const found = await Promise.all(catalog.map(async (item) => ({ item, found: await item.find(input) })))
  return found
    .filter((entry) => entry.found.count > 0)
    .map((entry) => ({
      id: entry.item.id,
      handling: entry.item.handling,
      count: entry.found.count,
      bytes: entry.found.bytes,
      optional: false,
    }))
}

/** Where v1 keeps its state when the XDG state folder can't be used: `<data>/state`, sticky once it exists. */
export function legacyState(data: string) {
  return path.join(data, "state")
}

/** VS Code's global storage folder of the Kilo v1 extension (`kilocode.kilo-code`), where VS Code itself puts it. */
export function vscodeStorage(home: string, env: Record<string, string | undefined>) {
  const user =
    process.platform === "darwin"
      ? path.join(home, "Library", "Application Support", "Code", "User")
      : process.platform === "win32"
        ? path.join(env.APPDATA ?? path.join(home, "AppData", "Roaming"), "Code", "User")
        : path.join(env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "Code", "User")
  return path.join(user, "globalStorage", "kilocode.kilo-code")
}

/** Where Kilo v1's `kilo account` keeps its login store (`kilo-uts`); its secrets are in the OS credential store. */
export function accountStore(home: string, env: Record<string, string | undefined>) {
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "kilo-uts")
  if (process.platform === "win32")
    return path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "kilo-uts")
  const xdg = env.XDG_DATA_HOME
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".local", "share"), "kilo-uts")
}

/** Kilo v1's sandbox settings, beside the state folder: per-session policies and per-folder preferences. */
export function sandboxSettings(state: string) {
  return ["kilo-sandbox-policy", "kilo-sandbox-preference"].map((name) => path.join(path.dirname(state), name))
}

const none: Found = { count: 0, bytes: 0 }

/** Files and bytes of every path that exists among `targets` (files or folders, walked whole). */
async function files(targets: readonly string[]): Promise<Found> {
  const sizes = await Promise.all(targets.map(MigrationInventory.size))
  return sizes.reduce((sum, size) => ({ count: sum.count + size.files, bytes: sum.bytes + size.bytes }), none)
}

/**
 * For folders that can hold whole git worktrees or large indexes, which detection must not walk: each existing target
 * counts its direct entries (a file counts one) and the bytes of its direct files only.
 */
async function shallow(targets: readonly string[]): Promise<Found> {
  const found = await Promise.all(
    targets.map(async (target): Promise<Found> => {
      const stat = await lstat(target).catch(() => undefined)
      if (!stat) return none
      if (!stat.isDirectory()) return { count: 1, bytes: stat.size }
      const entries = await readdir(target, { withFileTypes: true }).catch(() => [])
      const sizes = await Promise.all(
        entries
          .filter((entry) => entry.isFile())
          .map((entry) =>
            lstat(path.join(target, entry.name)).then(
              (file) => file.size,
              () => 0,
            ),
          ),
      )
      return { count: entries.length, bytes: sizes.reduce((sum, size) => sum + size, 0) }
    }),
  )
  return found.reduce((sum, item) => ({ count: sum.count + item.count, bytes: sum.bytes + item.bytes }), none)
}

/** Rows and bytes of the store's Kilo-only `tables`; the count is the rows of the first, the bytes are all of them. */
function rows(input: Input, tables: readonly (typeof MigrationInventory.kiloTables)[number][]): Found {
  const present = tables.map((table) => input.store.tables[table])
  return {
    count: present[0]?.rows ?? 0,
    bytes: present.reduce((sum, table) => sum + (table?.bytes ?? 0), 0),
  }
}

/** The bytes under `names` in each project folder; the count is the number of projects that have any of them. */
function inProjects(input: Input, names: readonly string[], measure = files): Promise<Found> {
  return perProject(input, (dir) => measure(names.map((name) => path.join(dir, name))))
}

/** What `measure` finds in each project folder; the count is the number of projects where it found anything. */
async function perProject(input: Input, measure: (project: string) => Promise<Found>): Promise<Found> {
  const results: Found[] = []
  // A bounded number of projects at a time: a machine can know hundreds.
  for (let index = 0; index < input.store.projects.length; index += 32) {
    const batch = input.store.projects.slice(index, index + 32)
    results.push(...(await Promise.all(batch.map(measure))))
  }
  return results.reduce(
    (sum, found) => ({ count: sum.count + (found.count > 0 ? 1 : 0), bytes: sum.bytes + found.bytes }),
    none,
  )
}

const scripts = ["", ".sh", ".ps1", ".cmd", ".bat"].flatMap((suffix) => [
  `setup-script${suffix}`,
  `run-script${suffix}`,
])

const modes = ["code", "architect", "ask", "debug", "orchestrator"]

/** `names` in the state folder and in v1's fallback state folder. */
function state(input: Input, names: readonly string[]) {
  return files(
    [input.paths.state, legacyState(input.paths.data)].flatMap((dir) => names.map((name) => path.join(dir, name))),
  )
}

/** `names` in the data folder. */
function data(input: Input, names: readonly string[]) {
  return files(names.map((name) => path.join(input.paths.data, name)))
}

/** `names` in the global config folder. */
function config(input: Input, names: readonly string[]) {
  return files(names.map((name) => path.join(input.paths.config, name)))
}

/**
 * The parts of a project's legacy `.kilocode` folder that v2 uses where they are: the Agent Manager files, which v2's
 * VS Code Agent Manager moves into `.kilo` (`packages/kilo-vscode/src/agent-manager/constants.ts`), with each
 * worktree's own `.kilocode/metadata.json` inside `worktrees`, and `config.json`, whose `project.id` the gateway sends
 * as the project id (`packages/kilo-gateway-core/src/project.ts`).
 */
const usedLegacy = ["agent-manager.json", "worktrees", "config.json", ...scripts.filter((name) => name.startsWith("setup"))]

/** A project's `.kilocode` folder without the parts v2 uses, measured like `shallow`. */
async function unusedLegacy(project: string): Promise<Found> {
  const dir = path.join(project, ".kilocode")
  const entries = await readdir(dir).catch(() => [])
  const rest = await shallow(entries.filter((name) => !usedLegacy.includes(name)).map((name) => path.join(dir, name)))
  const files = await shallow([".kilocoderules", ".kilocodemodes"].map((name) => path.join(project, name)))
  return { count: rest.count + files.count, bytes: rest.bytes + files.bytes }
}

/**
 * What Kilo v1 reads as config from the home folder: `~/.kilo` and `~/.kilocode` are config folders like a project's
 * `.kilo` (config files, agents, commands, modes, plugins, skills, rules, workflows, MCP servers, ignore patterns), plus
 * the old Kilo CLI's custom modes and `~/.kilocodemodes`. `~/.kilo/bin`, where Kilo v1's installer puts the CLI, is no
 * config and is left out.
 */
function legacyHome(home: string) {
  const names = [
    ...["kilo", "opencode"].flatMap((name) => [`${name}.json`, `${name}.jsonc`]),
    "config.json",
    ...["agent", "command", "mode", "plugin", "skill"].flatMap((name) => [name, `${name}s`]),
    "rules",
    "workflows",
    "mcp.json",
  ]
  return [
    ...[".kilo", ".kilocode"].flatMap((dir) => names.map((name) => path.join(home, dir, name))),
    path.join(home, ".kilocode", "cli", "global", "settings", "custom_modes.yaml"),
    path.join(home, ".kilocodemodes"),
  ]
}

export const catalog: readonly Definition[] = [
  // The session store's Kilo-only tables.
  { id: "boards", handling: "drop", find: async (input) => rows(input, ["kilo_board", "kilo_board_message"]) },
  { id: "continuation-intents", handling: "drop", find: async (input) => rows(input, ["kilo_continuation_intent"]) },
  // Copied with each moved session's organization data into its Kilo-owned record (./organizations).
  { id: "session-billing", handling: "convert", find: async (input) => rows(input, ["kilo_session_billing"]) },
  // The data folder.
  { id: "logins", handling: "convert", find: (input) => data(input, ["auth.json"]) },
  { id: "mcp-logins", handling: "drop", find: (input) => data(input, ["mcp-auth.json"]) },
  { id: "memory", handling: "drop", find: (input) => data(input, ["memory"]) },
  { id: "plans", handling: "carry", find: (input) => data(input, ["plans"]) },
  { id: "scheduled-tasks", handling: "drop", find: (input) => data(input, ["storage/wakeup", "storage/cron"]) },
  {
    id: "session-diffs",
    handling: "drop",
    find: (input) => data(input, ["storage/session_diff", "storage/session_diff_base"]),
  },
  // Copied with each moved session's billing row into its Kilo-owned record (./organizations).
  {
    id: "session-organizations",
    handling: "convert",
    find: (input) => data(input, ["storage/session-visibility", "storage/session-ingest-owner"]),
  },
  {
    id: "session-export",
    handling: "drop",
    find: (input) =>
      data(input, [
        "session-export.db",
        "session-export.db-wal",
        "session-export.db-shm",
        "session-export-workspace.json",
      ]),
  },
  { id: "managed-permissions", handling: "drop", find: (input) => data(input, ["managed-permissions-v1"]) },
  { id: "retention", handling: "drop", find: (input) => data(input, ["retention"]) },
  { id: "telemetry-id", handling: "carry", find: (input) => data(input, ["telemetry-id"]) },
  { id: "telemetry-profile", handling: "drop", find: (input) => data(input, ["telemetry-profile.json"]) },
  { id: "worktree-pool", handling: "carry", find: (input) => shallow([path.join(input.paths.data, "worktree-pool")]) },
  // The state folder.
  { id: "prompt-history", handling: "convert", find: (input) => state(input, ["prompt-history.jsonl"]) },
  { id: "prompt-stash", handling: "convert", find: (input) => state(input, ["prompt-stash.jsonl"]) },
  {
    id: "tui-state",
    handling: "carry",
    find: (input) => state(input, ["model.json", "session.json", "frecency.jsonl"]),
  },
  {
    id: "indexing",
    handling: "carry",
    find: (input) =>
      shallow([input.paths.state, legacyState(input.paths.data)].map((dir) => path.join(dir, "indexing"))),
  },
  {
    id: "runtime-state",
    handling: "drop",
    find: (input) =>
      state(input, ["plugin-meta.json", "background-process", "session-turn", "daemon.json", "claude-migration.json"]),
  },
  // Copied into v2's `<state>/sandbox` for the moved sessions (./sandbox).
  {
    id: "sandbox-settings",
    handling: "convert",
    find: (input) =>
      files([input.paths.state, legacyState(input.paths.data), ...(input.paths.desktop ?? [])].flatMap(sandboxSettings)),
  },
  // The global config folder. `tui-config` is v1's TUI config and its TUI key/value state, and `tui-config-jsonc` the
  // `tui.jsonc` v1's settings screens write when no TUI config exists; the move turns both into cli.json (./extras).
  {
    id: "tui-config",
    handling: "convert",
    find: async (input) => {
      const [tui, kv] = await Promise.all([config(input, ["tui.json"]), state(input, ["kv.json"])])
      return { count: tui.count + kv.count, bytes: tui.bytes + kv.bytes }
    },
  },
  { id: "tui-config-jsonc", handling: "convert", find: (input) => config(input, ["tui.jsonc"]) },
  {
    id: "legacy-config",
    handling: "drop",
    find: (input) =>
      config(input, ["config.json", "opencode.json", "opencode.jsonc", "config", ".bash-permission-migrated"]),
  },
  {
    id: "jetbrains-settings",
    handling: "drop",
    find: (input) => config(input, ["legacy-settings.json", "legacy-migration-status"]),
  },
  // The home folder's legacy Kilo Code folders and files.
  { id: "legacy-home", handling: "drop", find: (input) => files(legacyHome(input.home)) },
  // v1 applies this ignore file in every project; v2 reads only each project's own, so its rules stop applying.
  {
    id: "global-kilocodeignore",
    handling: "drop",
    find: (input) => files([path.join(input.home, ".kilocode", ".kilocodeignore")]),
  },
  // The project folders the store knows.
  { id: "agent-manager", handling: "carry", find: (input) => inProjects(input, [".kilo/agent-manager.json"]) },
  {
    id: "agent-manager-scripts",
    handling: "carry",
    find: (input) =>
      inProjects(
        input,
        scripts.map((name) => path.join(".kilo", name)),
      ),
  },
  { id: "worktrees", handling: "carry", find: (input) => inProjects(input, [".kilo/worktrees"], shallow) },
  {
    id: "jetbrains-agent-manager",
    handling: "drop",
    find: (input) => inProjects(input, [".kilo/jetbrains.json", ".kilo/worktree-names.json"]),
  },
  {
    id: "project-rules",
    handling: "carry",
    find: (input) => inProjects(input, [".kilo/rules", ...modes.map((mode) => `.kilo/rules-${mode}`)]),
  },
  { id: "project-workflows", handling: "carry", find: (input) => inProjects(input, [".kilo/workflows"]) },
  { id: "project-mcp", handling: "carry", find: (input) => inProjects(input, [".kilo/mcp.json"]) },
  // v2 has no project TUI config to convert into (Decision, 2026-12-13); the report names it.
  {
    id: "project-tui-config",
    handling: "drop",
    find: (input) => inProjects(input, [".kilo/tui.json", ".kilo/tui.jsonc"]),
  },
  // v2 enforces the project `.kilocodeignore` for read and edit (`packages/kilo-plugin/src/project-ignore.ts`) and uses
  // part of `.kilocode` (Decision, 2026-12-14); the rest of `.kilocode` is v1 config v2 doesn't read.
  {
    id: "legacy-project-used",
    handling: "carry",
    find: (input) =>
      inProjects(input, [".kilocodeignore", ...usedLegacy.map((name) => path.join(".kilocode", name))], shallow),
  },
  {
    id: "legacy-project",
    handling: "drop",
    find: (input) => perProject(input, unusedLegacy),
  },
  // Editor storage and stores outside the Kilo folders.
  {
    id: "vscode-storage",
    handling: "drop",
    // Old Kilo Code tasks not yet imported, its MCP servers and custom modes, workflows and skills.
    find: (input) =>
      shallow(
        ["tasks", "settings", "workflows", "skills"].map((name) =>
          path.join(vscodeStorage(input.home, input.env), name),
        ),
      ),
  },
  { id: "kilo-account", handling: "drop", find: (input) => files([accountStore(input.home, input.env)]) },
]
