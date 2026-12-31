// What the move is bound to (host composition, rung 2; Plan step 25 (c), Decision of 2026-12-16): the session store it
// converts, and every folder it works on. At confirmation `v2-install.json` records them (`migration.bound`), and every
// step uses the recorded folders, never the running server's own: Kilo Desktop gives its server its own state folder
// while it shares the data folder, the store and the config folder with the TUI (kilo-desktop KiloServerManager.ts,
// storage.ts), so a move confirmed in one app is carried by the other on the same folders. Only a server on the
// recorded store runs a step; a server on another store (`kilo-<channel>.db`, `KILO_DB`) only shows the move.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md, "Which store the server uses".
export * as MigrationBind from "./bind"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { existsSync } from "node:fs"
import path from "node:path"
import { KiloDatabase } from "../database"

export type Bound = KiloMigrationRpc.Bound

/** The folders a server was started with. */
export type Own = { readonly data: string; readonly config: string; readonly state: string; readonly home?: string }

/** Kilo Desktop's channels: each runs its Kilo server in its own Electron profile folder. */
const channels = ["Kilo Desktop", "Kilo Desktop Preview", "Kilo Desktop Dev"]

/**
 * Every Kilo state folder a Kilo Desktop server may have used, whether or not it exists: per channel, the state home
 * Desktop sets (`plugins/kilo.core/agent`) and the one of its builds before (`plugins/kilo.agent`), each with Kilo's
 * `kilo` folder inside.
 */
export function desktopCandidates(env: Record<string, string | undefined>, home: string) {
  const appData =
    process.platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : process.platform === "win32"
        ? (env.APPDATA ?? path.join(home, "AppData", "Roaming"))
        : (env.XDG_CONFIG_HOME ?? path.join(home, ".config"))
  return channels.flatMap((channel) => [
    path.join(appData, channel, "plugins", "kilo.core", "agent", "kilo"),
    path.join(appData, channel, "plugins", "kilo.agent", "kilo"),
  ])
}

/**
 * The TUI's state folder, which the move's state items work on: the server's own, unless the server is a Kilo Desktop
 * one; then the default the TUI uses without `XDG_STATE_HOME` (Desktop keeps a user-set one, so its folder is then the
 * TUI's too).
 */
export function tuiState(own: Own, env: Record<string, string | undefined>, home: string) {
  const desktop = desktopCandidates(env, home).some((folder) => same(folder, own.state))
  return desktop ? path.join(home, ".local", "state", "kilo") : own.state
}

/**
 * What a move confirmed now is bound to: `store`, the config folder, the TUI's state folder and each Kilo Desktop state
 * folder found that isn't the TUI's.
 */
export function fresh(own: Own, store: string, env: Record<string, string | undefined>, home: string): Bound {
  const state = tuiState(own, env, home)
  const desktop = desktopCandidates(env, home).filter((folder) => !same(folder, state) && existsSync(path.dirname(folder)))
  return { store, config: own.config, state, ...(desktop.length > 0 ? { desktop } : {}) }
}

/** What a record written before the binding is bound to: `kilo.db` of the data folder, and today's folders. */
export function legacy(own: Own, env: Record<string, string | undefined>, home: string): Bound {
  return fresh(own, KiloDatabase.v1Store(own.data), env, home)
}

/** The folders a step works on: the recorded ones, in the shared data folder. */
export function paths(bound: Bound, own: Own) {
  return {
    data: own.data,
    config: bound.config,
    state: bound.state,
    ...(bound.desktop ? { desktop: bound.desktop } : {}),
    ...(own.home ? { home: own.home } : {}),
  }
}

/** The files Kilo v1 keeps in a state folder, besides its sandbox settings (./items, the state folder's items). */
const stateFiles = [
  "prompt-history.jsonl",
  "prompt-stash.jsonl",
  "kv.json",
  "model.json",
  "session.json",
  "frecency.jsonl",
  "indexing",
  "plugin-meta.json",
  "background-process",
  "session-turn",
  "daemon.json",
  "claude-migration.json",
]

/**
 * The Kilo v1 files in Kilo Desktop's state folders that the move doesn't move: the report names them, and they stay
 * where they are. Kilo v2 writes some of the same names there, so this counts what is there, not whose it is.
 */
export function desktopLeftovers(desktop: readonly string[]) {
  const found = desktop.map((state) => ({ state, count: stateFiles.filter((name) => existsSync(path.join(state, name))).length }))
  const used = found.filter((entry) => entry.count > 0)
  return { count: used.reduce((sum, entry) => sum + entry.count, 0), paths: used.map((entry) => entry.state) }
}

/** Whether a server on `store` may run the steps of a move bound to `bound`. */
export function owns(bound: Bound, store: string) {
  return same(bound.store, store)
}

function same(a: string, b: string) {
  return path.resolve(a) === path.resolve(b)
}
