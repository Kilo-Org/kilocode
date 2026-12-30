// Kilo v1's sandbox settings, converted into v2's sandbox folder at the end of the conversion (host composition, rung 2;
// Plan step 21). v1 keeps them beside its state folder, `kilo-sandbox-policy/<sha256 of session id>/<sha256 of
// directory>.json` (a session's confinement in one directory) and `kilo-sandbox-preference/<sha256 of directory>.json`
// (the last choice made in a directory). v2's sandbox plugin reads the same files, in the same format and under the same
// names, from `<state>/sandbox/policy` and `<state>/sandbox/preference` (packages/kilo-plugin/src/sandbox/store.ts and
// preference.ts), and the move keeps session ids and directories, so each file is copied as it is.
//
// Left out, and named in the report: the policies of sessions that weren't moved, files in the folder v1 wasn't using,
// and anything that isn't a setting file. A file v2 already has under the same name is kept: an identical one is this
// conversion's own copy from an earlier run, so running it again changes nothing.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md, "Kilo-specific v1 files and assets".
export * as MigrationSandbox from "./sandbox"

import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import type { MigrationExtras } from "./extras"
import { MigrationItems } from "./items"

type Paths = MigrationExtras.Paths

/** v1's setting folders, beside its state folder. */
const names = { policy: "kilo-sandbox-policy", preference: "kilo-sandbox-preference" } as const

const hashed = /^[0-9a-f]{64}$/
const settingFile = /^[0-9a-f]{64}\.json$/

/**
 * The folder v1 kept its sandbox settings in: beside its fallback state folder `<data>/state` once that exists (v1
 * uses it from then on), otherwise beside the XDG state folder. The other place is what v1 wasn't reading.
 */
export function v1Roots(paths: Paths) {
  const fallback = path.dirname(MigrationItems.legacyState(paths.data))
  const preferred = path.dirname(paths.state)
  const active = existsSync(MigrationItems.legacyState(paths.data)) ? fallback : preferred
  return { active, unused: active === fallback ? preferred : fallback }
}

/** v2's sandbox folder (packages/kilo-plugin/src/sandbox/root.ts). */
export function v2Root(paths: Paths) {
  return path.join(paths.state, "sandbox")
}

type Tally = {
  converted: number
  /** The kept settings: the sessions of policies, the v1 files of preferences. */
  kept: { count: number; sessions: string[]; paths: string[] }
  notMoved: number
  other: number
}

/**
 * Where Kilo v1 kept sandbox settings and where Kilo v2 reads them: the TUI's state folder, with the folder v1 wasn't
 * using, then each Kilo Desktop state folder (Plan step 25 (c)). v1 used its fallback state folder for every app once it
 * existed, so a Desktop folder whose active place is the TUI's, or one already listed, is handled once.
 */
export function places(paths: Paths) {
  const tui = v1Roots(paths)
  const first: Place = { active: tui.active, unused: tui.unused, v2: v2Root(paths) }
  return (paths.desktop ?? []).reduce<Place[]>(
    (found, state) => {
      const active = v1Roots({ ...paths, state }).active
      if (found.some((place) => place.active === active)) return found
      return [...found, { active, v2: v2Root({ ...paths, state }), desktop: state }]
    },
    [first],
  )
}

type Place = { readonly active: string; readonly unused?: string; readonly v2: string; readonly desktop?: string }

/**
 * Copies v1's sandbox policies of `sessions` (the moved session ids) and its preferences into v2's sandbox folder, for
 * the TUI and for each Kilo Desktop state folder; the detail names each Desktop folder with what it copied.
 */
export async function convert(paths: Paths, sessions: readonly string[]): Promise<MigrationExtras.Result | undefined> {
  const found = await Promise.all(places(paths).map(async (place) => ({ place, result: await convertPlace(place, sessions) })))
  const done = found.filter((entry): entry is { place: Place; result: MigrationExtras.Result } => entry.result !== undefined)
  if (done.length === 0) return undefined
  const tui = done.find((entry) => entry.place.desktop === undefined)?.result
  const desktop = done.filter((entry) => entry.place.desktop !== undefined)
  if (desktop.length === 0) return tui
  const parts = [
    ...(tui?.detail ? [tui.detail] : []),
    ...desktop.map(
      (entry) =>
        `Kilo Desktop (${entry.place.desktop}): ${entry.result.count} copied${entry.result.detail ? `; ${entry.result.detail}` : "."}`,
    ),
  ]
  const kept = done.flatMap((entry) => (entry.result.kept ? [entry.result.kept] : []))
  const sessionsKept = [...new Set(kept.flatMap((entry) => entry.sessions ?? []))].sort()
  const pathsKept = kept.flatMap((entry) => entry.paths ?? []).sort()
  return {
    count: done.reduce((sum, entry) => sum + entry.result.count, 0),
    detail: parts.join(" "),
    ...(kept.length > 0
      ? {
          kept: {
            count: kept.reduce((sum, entry) => sum + entry.count, 0),
            ...(sessionsKept.length ? { sessions: sessionsKept } : {}),
            ...(pathsKept.length ? { paths: pathsKept } : {}),
          },
        }
      : {}),
  }
}

/** The conversion of one place's settings. */
async function convertPlace(roots: Place, sessions: readonly string[]): Promise<MigrationExtras.Result | undefined> {
  const sources = Object.values(names).map((name) => path.join(roots.active, name))
  const unused = roots.unused ? await countFiles(Object.values(names).map((name) => path.join(roots.unused!, name))) : 0
  if (!sources.some(existsSync) && unused === 0) return undefined
  const moved = new Map(sessions.map((id) => [sha256(id), id]))
  const tally: Tally = { converted: 0, kept: { count: 0, sessions: [], paths: [] }, notMoved: 0, other: 0 }
  const target = roots.v2
  await copyFolder(path.join(roots.active, names.preference), path.join(target, "preference"), tally, (file) =>
    tally.kept.paths.push(file),
  )
  for (const entry of await list(path.join(roots.active, names.policy))) {
    const from = path.join(roots.active, names.policy, entry.name)
    if (!entry.isDirectory() || !hashed.test(entry.name)) {
      tally.other += await countFiles([from])
      continue
    }
    const session = moved.get(entry.name)
    if (!session) {
      tally.notMoved += await countFiles([from])
      continue
    }
    await copyFolder(from, path.join(target, "policy", entry.name), tally, () => {
      if (!tally.kept.sessions.includes(session)) tally.kept.sessions.push(session)
    })
  }
  const kept = tally.kept.count
  const notes = [
    tally.notMoved ? `${tally.notMoved} policies of sessions that weren't moved were left out` : undefined,
    kept ? `${kept} settings Kilo v2 already had were kept` : undefined,
    unused ? `${unused} files in ${roots.unused}, which Kilo v1 wasn't using, were left out` : undefined,
    tally.other ? `${tally.other} files that aren't sandbox settings were left out` : undefined,
  ].filter((note) => note !== undefined)
  return {
    count: tally.converted,
    ...(notes.length ? { detail: notes.join("; ") + "." } : {}),
    ...(kept
      ? {
          kept: {
            count: kept,
            ...(tally.kept.sessions.length ? { sessions: tally.kept.sessions.sort() } : {}),
            ...(tally.kept.paths.length ? { paths: tally.kept.paths.sort() } : {}),
          },
        }
      : {}),
  }
}

/**
 * Copies each setting file directly in `from` into `to`, unless `to` already has a file of that name; `keep` gets each
 * v1 file whose different v2 file was kept.
 */
async function copyFolder(from: string, to: string, tally: Tally, keep: (file: string) => void) {
  for (const entry of await list(from)) {
    const source = path.join(from, entry.name)
    if (!entry.isFile() || !settingFile.test(entry.name)) {
      tally.other += await countFiles([source])
      continue
    }
    const bytes = await readFile(source)
    const target = path.join(to, entry.name)
    const existing = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (existing === undefined) {
      await writeAtomic(target, bytes)
      tally.converted++
      continue
    }
    if ((await readFile(target)).equals(bytes)) tally.converted++
    else {
      tally.kept.count++
      keep(source)
    }
  }
}

async function list(dir: string) {
  return readdir(dir, { withFileTypes: true }).catch(() => [])
}

/** Files under each of `targets` (a file counts one), without following symbolic links. */
async function countFiles(targets: readonly string[]): Promise<number> {
  const counts = await Promise.all(
    targets.map(async (target) => {
      const stat = await lstat(target).catch(() => undefined)
      if (!stat) return 0
      if (!stat.isDirectory()) return 1
      const entries = await readdir(target, { withFileTypes: true, recursive: true }).catch(() => [])
      return entries.filter((entry) => !entry.isDirectory()).length
    }),
  )
  return counts.reduce((sum, count) => sum + count, 0)
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

/** Writes `bytes` with the modes v2's sandbox uses (folders 0700, files 0600), through a temporary file. */
async function writeAtomic(file: string, bytes: Uint8Array) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`)
  try {
    await writeFile(temp, bytes, { flag: "wx", mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}
