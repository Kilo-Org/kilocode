// The cleanup of Kilo v1 originals after a move (host composition, rung 2; Plan step 19, Decisions of
// 2026-12-16). Only one list can ever go: the moved sessions' organization files (`storage/session-visibility`,
// `storage/session-ingest-owner`) and their sandbox settings (`kilo-sandbox-policy`, `kilo-sandbox-preference`, in the
// folder Kilo v1 was using), each only when Kilo v2 holds the same bytes (the session's organization record, the file
// under `<state>/sandbox`) and the backup holds the same bytes too. Everything else the move leaves behind is kept and
// named with a reason: what v2 reads, and what a later version may remove once it is checked again (step 24).
//
// Nothing is removable unless the move is verified: the user made a backup and it passed, no item failed, no
// session was skipped and every moved session came over whole, the move ran on `kilo.db` of the data folder, every
// moved session is in `session_v2`, and no other program has the store open. That last one also fails while another
// Kilo v2 app is open, so it only waits: a later server start checks again. The check reads only (the store read-only); `remove` removes what it allowed.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md, "Cleaning up after the move (step 19)".
export * as MigrationCleanup from "./cleanup"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createHash } from "node:crypto"
import { existsSync, type Dirent } from "node:fs"
import { lstat, readdir, readFile, unlink } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../database"
import { openReadonly } from "../sqlite-readonly"
import { MigrationBackup } from "./backup"
import { MigrationBind } from "./bind"
import { MigrationHolders } from "./holders"
import { MigrationInventory } from "./inventory"
import { MigrationItems } from "./items"
import { MigrationOrganizations } from "./organizations"
import { MigrationSandbox } from "./sandbox"

export type Input = {
  readonly paths: MigrationBackup.Paths
  /** The session store of this server. */
  readonly store: string
  /** What the move is bound to; missing in a record from before the binding. */
  readonly bound?: KiloMigrationRpc.Bound
  readonly choices: KiloMigrationRpc.Choices
  readonly backup?: KiloMigrationRpc.Backup
  readonly report: KiloMigrationRpc.Report
}

/** The items whose originals the cleanup may remove. */
export const groups = ["session-organizations", "sandbox-settings"] as const
type Group = (typeof groups)[number]

/** A file verified as safe to remove, and the item it belongs to. */
export type Candidate = { readonly id: Group; readonly path: string }

export type Plan = {
  readonly remove: readonly Candidate[]
  readonly kept: readonly KiloMigrationRpc.Kept[]
  /** Another program had the store open, so nothing can go now; a later server start checks again. */
  readonly waiting: boolean
}

type Reason = KiloMigrationRpc.KeptReason

/** An original of a group: the bytes Kilo v2 holds for it, or undefined when it isn't a moved session's file. */
type Original = { readonly id: Group; readonly path: string; readonly v2?: () => Promise<Uint8Array | undefined> }

/** What may be removed now, and what stays with its reason. */
export async function plan(input: Input): Promise<Plan> {
  const verdict = await verify(input)
  const originals = await list(input, verdict.moved ?? [])
  const kept: { id: string; reason: Reason }[] = []
  const remove: Candidate[] = []
  const manifest = input.backup ? MigrationBackup.manifest(input.backup.path) : undefined
  const backed = new Map((manifest?.files ?? []).map((file) => [file.from, file]))
  // What the move itself listed: values it kept over v1's, and the files of Kilo Desktop's state folders it left.
  const conflicts = (input.report.kept ?? []).filter(
    (entry) => entry.reason === "v2_value_kept" || entry.id === "desktop-state",
  )
  const listed = conflicted(input.paths, conflicts)
  for (const original of originals) {
    const reason = verdict.reason ?? (await check(original, backed, input.backup?.path ?? ""))
    // A file whose different Kilo v2 value the move kept is already listed, as `v2_value_kept`.
    if (reason === "differs_from_v2" && listed(original)) continue
    if (reason) kept.push({ id: original.id, reason })
    else remove.push({ id: original.id, path: original.path })
  }
  return {
    remove,
    // The values the move kept a different Kilo v2 value over (./move) come first, then the cleanup's.
    kept: [...conflicts, ...items(input), ...count(kept)],
    waiting: verdict.waiting === true,
  }
}

/** Whether an original is the v1 file of a value the move kept a different Kilo v2 value over. */
function conflicted(paths: MigrationBackup.Paths, conflicts: readonly KiloMigrationRpc.Kept[]) {
  const named = (id: Group) => conflicts.filter((entry) => entry.id === id && entry.reason === "v2_value_kept")
  const files = new Set(named("sandbox-settings").flatMap((entry) => entry.paths ?? []))
  const policies = new Set(named("sandbox-settings").flatMap((entry) => (entry.sessions ?? []).map(hash)))
  const organizations = new Set(
    named("session-organizations").flatMap((entry) => (entry.sessions ?? []).map((id) => `${hash(id)}.json`)),
  )
  const folders = MigrationSandbox.places(paths).map((place) => path.join(place.active, "kilo-sandbox-policy"))
  return (original: Original) => {
    if (original.id === "session-organizations") return organizations.has(path.basename(original.path))
    if (files.has(original.path)) return true
    return folders.some((policy) => {
      const relative = path.relative(policy, original.path).split(path.sep)
      return relative.length === 2 && policies.has(relative[0]!)
    })
  }
}

export type RunInput = Input & {
  /** The files an earlier run that stopped was removing. */
  readonly planned?: readonly string[]
  /** Records the files about to be removed, before the first one goes. */
  readonly start: (planned: readonly string[]) => Promise<void>
  readonly signal?: AbortSignal
}

export type Outcome = {
  readonly report: KiloMigrationRpc.Report
  readonly cleanup: NonNullable<KiloMigrationRpc.InstallRecord["migration"]["cleanup"]>
}

/**
 * Checks, removes what the check allows, and returns the report with what was removed and kept. A run that stopped
 * finishes the files it recorded: those already gone count as removed.
 */
export async function run(input: RunInput): Promise<Outcome> {
  const found = await plan(input)
  if (found.waiting) return { report: { ...input.report, kept: found.kept }, cleanup: { state: "waiting" } }
  const planned = [...new Set([...(input.planned ?? []), ...found.remove.map((candidate) => candidate.path)])].filter(
    (file) => inside(input.paths, file),
  )
  if (found.remove.length > 0) await input.start(planned)
  const failed = await remove(input.paths, found.remove, input.signal)
  // A run again after a finished one keeps what that one removed, and notes only what this one removed.
  const before = new Set(input.report.removed)
  const now = planned.filter((file) => !before.has(file) && !existsSync(file))
  const kept = [...found.kept, ...count(failed.map((candidate) => ({ id: candidate.id, reason: "remove_failed" as const })))]
  return {
    report: {
      ...input.report,
      removed: [...before, ...now].sort(),
      kept,
      items: noted(input.paths, input.report.items, now),
    },
    cleanup: { state: "done" },
  }
}

/** The report's items, with the number of originals removed added to the detail of each group. */
function noted(paths: MigrationBackup.Paths, items: KiloMigrationRpc.Report["items"], removed: readonly string[]) {
  return items.map((item) => {
    const count = removed.filter((file) => group(paths, file) === item.id).length
    if (count === 0) return item
    const note = `${count} Kilo v1 originals Kilo v2 holds were removed.`
    return { ...item, detail: item.detail ? `${item.detail} ${note}` : note }
  })
}

/**
 * Removes each candidate the check allowed, and returns the ones it couldn't remove. A path outside the groups' folders
 * is never removed. Stops before the next file once `signal` is aborted.
 */
export async function remove(paths: MigrationBackup.Paths, candidates: readonly Candidate[], signal?: AbortSignal) {
  const failed: Candidate[] = []
  for (const candidate of candidates) {
    signal?.throwIfAborted()
    if (!inside(paths, candidate.path)) {
      failed.push(candidate)
      continue
    }
    await unlink(candidate.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") failed.push(candidate)
    })
  }
  return failed
}

/** The group a file inside the groups' folders belongs to. */
export function group(paths: MigrationBackup.Paths, file: string): Group {
  const storage = MigrationOrganizations.storageFolders(paths.data)
  return storage.some((folder) => !path.relative(folder, file).startsWith("..")) ? "session-organizations" : "sandbox-settings"
}

/** The files of the groups, wherever they exist, refusing anything outside their folders. */
export function roots(paths: MigrationBackup.Paths) {
  const folders = MigrationSandbox.places(paths).flatMap((place) => [place.active, ...(place.unused ? [place.unused] : [])])
  return [
    ...MigrationOrganizations.storageFolders(paths.data),
    ...["kilo-sandbox-policy", "kilo-sandbox-preference"].flatMap((name) => folders.map((folder) => path.join(folder, name))),
  ]
}

/** Whether `file` is inside one of the groups' folders. */
export function inside(paths: MigrationBackup.Paths, file: string) {
  return roots(paths).some((root) => {
    const relative = path.relative(root, file)
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  })
}

type Verdict = { readonly reason?: Reason; readonly waiting?: boolean; readonly moved?: readonly string[] }

/** Whether the move is verified; when it is, the moved sessions. */
async function verify(input: Input): Promise<Verdict> {
  if (!input.choices.backup || input.backup?.declined) return { reason: "no_backup" }
  if (input.backup?.state !== "passed" || !MigrationBackup.manifest(input.backup.path)) return { reason: "not_verified" }
  if (input.report.items.some((item) => item.result === "failed")) return { reason: "not_verified" }
  if (input.report.sessions.skipped.length > 0) return { reason: "not_verified" }
  if ((input.report.sessions.incomplete ?? []).length > 0) return { reason: "not_verified" }
  if (input.store !== KiloDatabase.v1Store(input.paths.data)) return { reason: "not_verified" }
  if (input.bound && !MigrationBind.owns(input.bound, input.store)) return { reason: "not_verified" }
  const store = await MigrationInventory.scan(input.store)
  const moved = [...MigrationInventory.chosen(store.sessions, input.choices.sessions)]
  if (!converted(input.store, moved)) return { reason: "not_verified" }
  const holders = await MigrationHolders.find(MigrationBackup.storeFiles(input.store))
  if (holders.length > 0) return { reason: "not_verified", waiting: true }
  return { moved }
}

/** Whether every one of `sessions` is in the store's `session_v2` table. */
function converted(store: string, sessions: readonly string[]) {
  const db = openReadonly(store).db
  try {
    db.run("PRAGMA busy_timeout = 5000")
    const found = new Set(
      db
        .query<{ id: string }, []>("SELECT id FROM session_v2")
        .all()
        .map((row) => row.id),
    )
    return sessions.every((id) => found.has(id))
  } finally {
    db.close()
  }
}

/** Why `original` must stay, or undefined when Kilo v2 and the backup both hold its exact bytes. */
async function check(original: Original, backed: ReadonlyMap<string, MigrationBackup.Manifest["files"][number]>, backup: string) {
  if (!original.v2) return "later_version" as const
  if (!(await lstat(original.path).catch(() => undefined))?.isFile()) return "later_version" as const
  const bytes = await readFile(original.path).catch(() => undefined)
  if (!bytes) return "later_version" as const
  const copy = await original.v2()
  if (!copy || !Buffer.from(copy).equals(bytes)) return "differs_from_v2" as const
  const entry = backed.get(original.path)
  if (!entry || entry.sha256 !== hash(bytes)) return "not_in_backup" as const
  const saved = await MigrationBackup.copyPath(backup, entry.path).then(MigrationBackup.sha256).catch(() => undefined)
  if (saved !== entry.sha256) return "not_in_backup" as const
  return undefined
}

/** Every original of the groups. A file of a session that wasn't moved, or of an unknown kind, has no `v2`. */
async function list(input: Input, moved: readonly string[]): Promise<Original[]> {
  return [...(await organizationFiles(input, moved)), ...(await sandboxFiles(input, moved))]
}

async function organizationFiles(input: Input, moved: readonly string[]): Promise<Original[]> {
  const ids = new Map(moved.map((id) => [`${hash(id)}.json`, id]))
  const records = moved.length
    ? await MigrationOrganizations.records({ data: input.paths.data, store: input.store, sessions: moved })
    : new Map<string, MigrationOrganizations.SessionRecord>()
  const fields = { visibility: "visibility", ingestOwner: "ingestOwner" } as const
  const found = await Promise.all(
    (Object.keys(fields) as (keyof typeof fields)[]).map(async (field) => {
      const folder = MigrationOrganizations.folder(input.paths.data, field)
      return (await walk(folder)).map((file): Original => {
        const id = ids.get(path.basename(file))
        const text = id ? records.get(id)?.[fields[field]] : undefined
        return {
          id: "session-organizations",
          path: file,
          ...(id && path.dirname(file) === folder ? { v2: async () => (text === undefined ? undefined : Buffer.from(text, "utf8")) } : {}),
        }
      })
    }),
  )
  return found.flat()
}

/** The sandbox settings of every place (./sandbox `places`): the TUI's, then each Kilo Desktop state folder's. */
async function sandboxFiles(input: Input, moved: readonly string[]): Promise<Original[]> {
  const found = await Promise.all(MigrationSandbox.places(input.paths).map((place) => placeFiles(place, moved)))
  return found.flat()
}

async function placeFiles(
  place: ReturnType<typeof MigrationSandbox.places>[number],
  moved: readonly string[],
): Promise<Original[]> {
  const v1 = place
  const v2 = place.v2
  const policies = new Set(moved.map(hash))
  const setting = /^[0-9a-f]{64}\.json$/
  const read = (file: string) => async () => MigrationBackup.copyPath(v2, path.relative(v2, file))
    .then((copy) => readFile(copy)).catch(() => undefined)
  const active = [
    ...(await walk(path.join(v1.active, "kilo-sandbox-preference"))).map((file): Original => {
      const name = path.basename(file)
      const direct = path.dirname(file) === path.join(v1.active, "kilo-sandbox-preference") && setting.test(name)
      return { id: "sandbox-settings", path: file, ...(direct ? { v2: read(path.join(v2, "preference", name)) } : {}) }
    }),
    ...(await walk(path.join(v1.active, "kilo-sandbox-policy"))).map((file): Original => {
      const relative = path.relative(path.join(v1.active, "kilo-sandbox-policy"), file).split(path.sep)
      const own = relative.length === 2 && policies.has(relative[0]!) && setting.test(relative[1]!)
      return { id: "sandbox-settings", path: file, ...(own ? { v2: read(path.join(v2, "policy", ...relative)) } : {}) }
    }),
  ]
  const unused = await Promise.all(
    ["kilo-sandbox-policy", "kilo-sandbox-preference"].map((name) => (v1.unused ? walk(path.join(v1.unused, name)) : [])),
  )
  return [...active, ...unused.flat().map((file): Original => ({ id: "sandbox-settings", path: file }))]
}

/** The regular files under `folder`, without following symbolic links; none when `folder` is a link or missing. */
async function walk(folder: string): Promise<string[]> {
  const stat = await lstat(folder).catch(() => undefined)
  if (!stat?.isDirectory()) return []
  const entries: Dirent[] = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])
  return entries.filter((entry) => !entry.isDirectory()).map((entry) => path.join(entry.parentPath, entry.name))
}

/** The other items the report lists, with why each stays, and the v1 session tables. */
function items(input: Input): KiloMigrationRpc.Kept[] {
  const used = new Set(["logins", "tui-config", "memory"])
  const legacy = MigrationItems.legacyState(input.paths.data)
  const prompts: Record<string, string> = { "prompt-history": "prompt-history.jsonl", "prompt-stash": "prompt-stash.jsonl" }
  const rest = input.report.items
    .filter((item) => !(groups as readonly string[]).includes(item.id))
    .map((item): KiloMigrationRpc.Kept => {
      const prompt = prompts[item.id]
      if (prompt) return { id: item.id, reason: existsSync(path.join(legacy, prompt)) ? "later_version" : "used_by_v2" }
      if (used.has(item.id) || item.handling === "carry") return { id: item.id, reason: "used_by_v2" }
      return { id: item.id, reason: "later_version" }
    })
  return [{ id: "sessions", reason: "later_version" }, ...rest]
}

/** One entry per item and reason, with the number of files. */
function count(kept: readonly { id: string; reason: Reason }[]): KiloMigrationRpc.Kept[] {
  const counts = new Map<string, KiloMigrationRpc.Kept>()
  for (const entry of kept) {
    const key = `${entry.id}:${entry.reason}`
    const current = counts.get(key)
    counts.set(key, { id: entry.id, reason: entry.reason, count: (current?.count ?? 0) + 1 })
  }
  return [...counts.values()]
}

function hash(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex")
}
