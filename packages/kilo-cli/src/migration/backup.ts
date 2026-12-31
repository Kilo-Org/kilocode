// The backup the user can ask for before the move (Plan step 8; Decisions, 2026-12-11). Into
// `<XDG data home>/kilo-legacy-v1` it writes the v1 session store with its WAL as one gzip tar (event journal included),
// and plain copies of v1's credentials, memory, plans, storage, the TUI prompt history and stash, the global config
// folder and Kilo Desktop's config folders. It only reads the originals. The copy is built in `<folder>.partial` and
// renamed into place only after the archive was unpacked and matched the store, so a folder under the final name is
// always complete; a stopped backup leaves the partial folder, which the next run deletes and redoes.
export * as MigrationBackup from "./backup"

import { createHash } from "node:crypto"
import { constants, createReadStream, existsSync, lstatSync, readFileSync, statSync } from "node:fs"
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { KiloApp } from "../app"
import { KiloDatabase } from "../database"
import { MigrationFailure } from "./failure"
import { mapFiles } from "./files"
import { MigrationHolders } from "./holders"
import { MigrationInventory } from "./inventory"
import { MigrationTar } from "./tar"
import { openReadonly } from "../sqlite-readonly"

export type Paths = {
  readonly data: string
  readonly config: string
  readonly state: string
  /** Kilo Desktop's own state folders the move works on too (./bind): their sandbox settings. */
  readonly desktop?: readonly string[]
}

/** A file or folder the backup copies as it is, and where it goes inside the backup folder. */
export type Source = { readonly from: string; readonly to: string }

/** Kilo Desktop's channels; each keeps its app-owned Kilo config in its own Electron profile folder. */
const desktopChannels = ["Kilo Desktop", "Kilo Desktop Preview", "Kilo Desktop Dev"]

/** Headroom kept free on top of the estimate, so the disk isn't filled to the last byte. */
const HEADROOM = 1024 ** 3

/** The name of the folder the backup is built in before it is complete. */
export const partial = (target: string) => `${target}.partial`

/**
 * The backup folder for a new move: `<XDG data home>/kilo-legacy-v1`, or `kilo-legacy-v1-2`, `-3`, ... when an earlier
 * move left one. A new move never reuses a folder, so an old backup is never taken for this move's.
 */
export function target(data: string) {
  const base = path.join(path.dirname(data), "kilo-legacy-v1")
  for (let index = 1; ; index++) {
    const candidate = index === 1 ? base : `${base}-${index}`
    if (!existsSync(candidate)) return candidate
  }
}

/** The store files the archive holds: the store and, when there is one, its WAL. */
export function storeFiles(store: string) {
  return [store, `${store}-wal`].filter((file) => statSync(file, { throwIfNoEntry: false }) !== undefined)
}

/**
 * The plain copies, wherever they exist on this machine. `projects` are the project folders the store knows: each one's
 * Agent Manager file goes to `projects/<n>/.kilo/agent-manager.json`, numbered in that order, because v2's Agent
 * Manager drops the sessions that weren't moved from it after the move (Decision, 2026-12-14).
 */
export function sources(
  paths: Paths,
  env: Record<string, string | undefined> = process.env,
  home: string = os.homedir(),
  projects: readonly string[] = [],
) {
  const plain: Source[] = [
    ...["auth.json", "mcp-auth.json", "memory", "plans", "storage"].map((name) => ({
      from: path.join(paths.data, name),
      to: path.join("data", name),
    })),
    ...["prompt-history.jsonl", "prompt-stash.jsonl"].flatMap((name) => [
      { from: path.join(paths.state, name), to: path.join("state", name) },
      // Kilo v1's fallback state folder, which it uses once it exists.
      { from: path.join(paths.data, "state", name), to: path.join("data", "state", name) },
    ]),
    // Kilo v1's sandbox settings, beside its state folder and beside its fallback state folder in the data folder.
    ...sandboxFolders.flatMap((name) => [
      { from: path.join(path.dirname(paths.state), name), to: path.join(sandboxArea, name) },
      { from: path.join(paths.data, name), to: path.join("data", name) },
    ]),
    // Kilo Desktop's own state folders: their Kilo v1 sandbox settings, one numbered folder each (./bind).
    ...(paths.desktop ?? []).flatMap((state, index) =>
      sandboxFolders.map((name) => ({ from: path.join(path.dirname(state), name), to: path.join(desktopState, String(index + 1), name) })),
    ),
    { from: paths.config, to: "config" },
    ...desktopChannels.map((name) => ({ from: desktopConfig(name, env, home), to: path.join("desktop", name) })),
    ...projects
      .map((project) => path.join(project, ".kilo", "agent-manager.json"))
      .filter((file) => lstatSync(file, { throwIfNoEntry: false }) !== undefined)
      .map((file, index) => ({ from: file, to: path.join(projectsFolder, String(index + 1), ".kilo", "agent-manager.json") })),
  ]
  return plain
}

/** The folder of the backup that holds the projects' Agent Manager files. */
const projectsFolder = "projects"

/** Kilo v1's sandbox setting folders, and the folder of the backup that holds the ones beside its state folder. */
const sandboxFolders = ["kilo-sandbox-policy", "kilo-sandbox-preference"]
const sandboxArea = "state-parent"
/** The folder of the backup that holds the sandbox settings beside each Kilo Desktop state folder. */
const desktopState = "desktop-state"

/** Where a Kilo Desktop channel keeps its app-owned Kilo config: Electron's app data folder for the channel. */
function desktopConfig(channel: string, env: Record<string, string | undefined>, home: string) {
  const appData =
    process.platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : process.platform === "win32"
        ? (env.APPDATA ?? path.join(home, "AppData", "Roaming"))
        : (env.XDG_CONFIG_HOME ?? path.join(home, ".config"))
  return path.join(appData, channel, "plugins", "kilo.core", "agent", "runtime", "config", "kilo")
}

/**
 * Bytes the backup needs free: half the store (gzip shrinks a v1 store far more; about 3.7 to 1 on one machine), the
 * plain copies at full size, and the headroom. A disk that fills anyway stops the backup with `insufficient_space`.
 */
export function required(storeBytes: number, plainBytes: number) {
  return Math.ceil(storeBytes / 2) + plainBytes + HEADROOM
}

export type Input = {
  readonly paths: Paths
  /** Free bytes next to the backup folder; the disk's own figure unless a test sets it. */
  readonly free?: (folder: string) => Promise<number>
  readonly store: string
  readonly target: string
  readonly env?: Record<string, string | undefined>
  readonly home?: string
  /** The project folders the store knows, whose Agent Manager files the backup copies. */
  readonly projects?: readonly string[]
  /** Bytes done and total, as the copy and the check advance. */
  readonly progress?: (done: number, total: number) => void
}

export type Result = { readonly path: string; readonly files: number; readonly bytes: number }

/**
 * Makes the backup into `input.target`. A complete backup already there is this move's (a new move picks a folder that
 * doesn't exist, `target`), finished by a run that stopped before it recorded the result, so it is returned as it is.
 */
export async function run(input: Input): Promise<Result> {
  const done = complete(input.target)
  if (done) return done
  if (existsSync(input.target))
    throw new MigrationFailure(
      "backup_folder_exists",
      `${input.target} already exists and is not a complete Kilo backup. Move it away, then try again.`,
    )
  await refuseHolders(input.store)
  const plan = await measure(input)
  await ensureSpace(input, plan.storeBytes, plan.plainBytes)
  const work = partial(input.target)
  await rm(work, { recursive: true, force: true })
  try {
    return await build(input, plan, work)
  } catch (error) {
    await rm(work, { recursive: true, force: true }).catch(() => {})
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw await noSpace(input.target, plan)
    throw error
  }
}

/**
 * What `start` checks before it confirms a move with a backup: no other program has the store open, and the backup
 * fits on the disk. The backup checks both again when it runs.
 */
export async function precheck(input: Input) {
  await refuseHolders(input.store)
  const plan = await measure(input)
  await ensureSpace(input, plan.storeBytes, plan.plainBytes)
}

/** Refuses with `v1_running` while another process has the store or its WAL open. */
export async function refuseHolders(store: string) {
  const holders = await MigrationHolders.find(storeFiles(store))
  if (holders.length === 0) return
  const names = holders.map((holder) => `${holder.command || "unknown"} (${holder.pid})`)
  throw new MigrationFailure(
    "v1_running",
    `Other programs have ${store} open: ${names.join(", ")}. Quit every other Kilo app, then try again.`,
    names,
  )
}

async function measure(input: Input) {
  const store = storeFiles(input.store)
  const storeSizes = await Promise.all(store.map(MigrationInventory.size))
  const plain = sources(input.paths, input.env, input.home, input.projects)
  const plainSizes = await Promise.all(plain.map((source) => MigrationInventory.size(source.from)))
  return {
    store,
    plain,
    storeBytes: storeSizes.reduce((sum, size) => sum + size.bytes, 0),
    plainBytes: plainSizes.reduce((sum, size) => sum + size.bytes, 0),
  }
}

type Plan = Awaited<ReturnType<typeof measure>>

async function ensureSpace(input: Input, storeBytes: number, plainBytes: number) {
  const target = input.target
  const available = await (input.free ?? MigrationInventory.free)(path.dirname(target))
  const need = required(storeBytes, plainBytes)
  if (available >= need) return
  throw new MigrationFailure(
    "insufficient_space",
    `The backup needs about ${need} bytes free next to ${target}, and ${available} are free. Free some space, then try again.`,
    { required: need, available },
  )
}

async function noSpace(target: string, plan: Plan) {
  const available = await MigrationInventory.free(path.dirname(target)).catch(() => 0)
  return new MigrationFailure("insufficient_space", `The disk filled up while the backup was written to ${target}.`, {
    required: required(plan.storeBytes, plan.plainBytes),
    available,
  })
}

async function build(input: Input, plan: Plan, work: string): Promise<Result> {
  const total = plan.storeBytes * 2 + plan.plainBytes
  const counter = { done: 0 }
  const tick = (bytes: number) => {
    counter.done += bytes
    input.progress?.(counter.done, total)
  }
  await mkdir(path.join(work, "data"), { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") await chmod(work, 0o700)
  const archive = path.join("data", `${path.basename(input.store)}.tar.gz`)
  const before = await Promise.all(plan.store.map(fingerprint))
  const entries = await Promise.all(
    plan.store.map(async (file) => {
      const info = await stat(file)
      return { file, size: info.size, mtime: info.mtimeMs }
    }),
  )
  const written = await MigrationTar.write(path.join(work, archive), entries, tick)
  // Checked before the archive is read back: a store that changed size leaves it unreadable.
  await checkStore(input.store, plan.store, before, entries, written)
  const copies = await copyAll(plan.plain, work, tick)
  const unpacked = await MigrationTar.read(path.join(work, archive), tick)
  await checkStore(input.store, plan.store, before, entries, written, unpacked)
  const manifest = makeManifest(input, archive, written, copies)
  await writeFile(path.join(work, "README.txt"), readme(input, manifest), { mode: 0o600 })
  await writeFile(path.join(work, manifestFile), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  await rename(work, input.target)
  return summary(input.target, manifest)
}

/**
 * The store must still be the files it was when the copy started, every file must have been read whole, and the
 * unpacked archive, when given, must hold exactly what was read.
 */
async function checkStore(
  store: string,
  files: readonly string[],
  before: readonly string[],
  entries: readonly MigrationTar.Entry[],
  written: MigrationTar.Digests,
  unpacked?: MigrationTar.Digests,
) {
  const current = storeFiles(store)
  const after = await Promise.all(current.map(fingerprint))
  const changed = current.length !== files.length || current.some((file, i) => file !== files[i] || after[i] !== before[i])
  const short = entries.some((entry) => written.get(path.basename(entry.file))?.size !== entry.size)
  const damaged = unpacked && (written.size !== unpacked.size ||
    [...written].some(([name, digest]) => unpacked.get(name)?.sha256 !== digest.sha256))
  if (!changed && !short && !damaged) return
  throw new MigrationFailure(
    "backup_mismatch",
    changed || short
      ? `${store} changed while it was backed up, so the copy can't be trusted. Quit every other Kilo app, then try again.`
      : `The backup archive did not match the bytes read from ${store}.`,
  )
}

/** Size, change time and inode: a writer changes at least one of them. */
async function fingerprint(file: string) {
  const info = await stat(file, { bigint: true })
  return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`
}

type Copy = { readonly path: string; readonly from: string; readonly size: number; readonly sha256: string }
type Link = { readonly path: string; readonly from: string; readonly target: string }
type Copies = { files: Copy[]; links: Link[]; missing: string[] }

/** Copies every source into `work`, checking each file against its original. */
async function copyAll(plain: readonly Source[], work: string, tick: (bytes: number) => void) {
  const copies: Copies = { files: [], links: [], missing: [] }
  for (const source of plain) {
    const info = await lstat(source.from).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!info) {
      copies.missing.push(source.from)
      continue
    }
    if (!info.isDirectory()) {
      await copyOne(source.from, path.join(work, source.to), source.to, copies, tick)
      continue
    }
    await mkdir(path.join(work, source.to), { recursive: true, mode: 0o700 })
    for (const entry of await readdir(source.from, { recursive: true, withFileTypes: true })) {
      const from = path.join(entry.parentPath, entry.name)
      const relative = path.join(source.to, path.relative(source.from, from))
      if (entry.isDirectory()) await mkdir(path.join(work, relative), { recursive: true, mode: 0o700 })
      else await copyOne(from, path.join(work, relative), relative, copies, tick)
    }
  }
  return copies
}

async function copyOne(from: string, to: string, relative: string, copies: Copies, tick: (bytes: number) => void) {
  const info = await lstat(from)
  await mkdir(path.dirname(to), { recursive: true, mode: 0o700 })
  if (info.isSymbolicLink()) {
    const link = await readlink(from)
    await symlink(link, to)
    copies.links.push({ path: relative, from, target: link })
    return
  }
  // Sockets, pipes and devices hold no data to restore.
  if (!info.isFile()) return
  await copyFile(from, to, constants.COPYFILE_FICLONE)
  if (process.platform !== "win32") await chmod(to, info.mode & 0o777)
  await utimes(to, info.atime, info.mtime)
  const [source, copy] = await Promise.all([sha256(from), sha256(to)])
  if (source !== copy)
    throw new MigrationFailure("backup_mismatch", `${from} changed while it was backed up. Try again.`)
  copies.files.push({ path: relative, from, size: info.size, sha256: copy })
  tick(info.size)
}

export async function sha256(file: string) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) hash.update(chunk)
  return hash.digest("hex")
}

/** The record of a complete backup, written last, before the folder gets its final name. */
export const manifestFile = "backup.json"

const Manifest = Schema.Struct({
  format: Schema.Literal(1),
  createdAt: Schema.String,
  createdBy: Schema.Struct({ version: Schema.String, channel: Schema.String }),
  store: Schema.Struct({
    path: Schema.String,
    archive: Schema.String,
    compression: Schema.Literal("gzip"),
    files: Schema.Array(Schema.Struct({ name: Schema.String, size: Schema.Number, sha256: Schema.String })),
  }),
  files: Schema.Array(
    Schema.Struct({ path: Schema.String, from: Schema.String, size: Schema.Number, sha256: Schema.String }),
  ),
  links: Schema.Array(Schema.Struct({ path: Schema.String, from: Schema.String, target: Schema.String })),
  missing: Schema.Array(Schema.String),
})
export type Manifest = typeof Manifest.Type

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest))

function makeManifest(input: Input, archive: string, written: MigrationTar.Digests, copies: Copies): Manifest {
  return {
    format: 1,
    createdAt: new Date().toISOString(),
    createdBy: { version: KiloApp.version, channel: KiloDatabase.channel },
    store: {
      path: input.store,
      archive,
      compression: "gzip",
      files: [...written].map(([name, digest]) => ({ name, size: digest.size, sha256: digest.sha256 })),
    },
    files: copies.files,
    links: copies.links,
    missing: copies.missing,
  }
}

/** The backup in `folder` when it is complete (it has a valid manifest), else undefined. */
export function complete(folder: string): Result | undefined {
  const found = manifest(folder)
  return found ? summary(folder, found) : undefined
}

/** The manifest of the backup in `folder`, or undefined when there is no valid one. */
export function manifest(folder: string): Manifest | undefined {
  const text = (() => {
    try {
      if (!lstatSync(folder).isDirectory() || !lstatSync(path.join(folder, manifestFile)).isFile()) return undefined
      return readFileSync(path.join(folder, manifestFile), "utf8")
    } catch {
      return undefined
    }
  })()
  if (text === undefined) return undefined
  const decoded = decodeManifest(text)
  return decoded._tag === "Some" ? decoded.value : undefined
}

function summary(folder: string, manifest: Manifest): Result {
  return {
    path: folder,
    files: manifest.files.length + manifest.links.length + 3,
    bytes: manifest.files.reduce((sum, file) => sum + file.size, 0) + archiveSize(folder, manifest),
  }
}

function archiveSize(folder: string, manifest: Manifest) {
  try {
    if (manifest.store.archive !== path.join("data", `${path.basename(manifest.store.path)}.tar.gz`)) return 0
    if (!lstatSync(path.join(folder, "data")).isDirectory()) return 0
    return lstatSync(path.join(folder, manifest.store.archive)).size
  } catch {
    return 0
  }
}

/**
 * Renames a damaged backup folder aside, to `<folder>-set-aside-<YYYYMMDD-HHMMSS>` (UTC), so a new backup can take its
 * place; nothing in it is deleted. Returns the new name, or undefined when there was no folder.
 */
export async function setAside(folder: string) {
  if (!existsSync(folder)) return undefined
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)
  const base = `${folder}-set-aside-${stamp}`
  const free = [base, ...Array.from({ length: 98 }, (_, index) => `${base}-${index + 2}`)].find((name) => !existsSync(name))
  if (!free) throw new MigrationFailure("backup_folder_exists", `No free name to set ${folder} aside.`)
  await rename(folder, free)
  return free
}

export type Check =
  | { readonly case: "ok" }
  | { readonly case: "damaged"; readonly files: readonly string[] }
  | { readonly case: "outdated"; readonly updated: number; readonly backedUpAt: string }
  | { readonly case: "wrong"; readonly expected: string; readonly found: string }

/** Errors a moment later may not repeat (a file briefly locked, too many open files): the check runs once more. */
const transient = new Set(["EBUSY", "EAGAIN", "EINTR", "EMFILE", "ENFILE"])

/**
 * Checks a complete backup against its `backup.json` before the move goes on (Plan step 25, Decisions of 2026-12-16
 * and 2026-12-17): it is of this move's `store` (else `wrong`); the archive unpacks to the store files it lists, every
 * copy hashes to its entry and every link points where it did (else `damaged`, naming the files); and, unless
 * `outdated` is accepted, the store still matches the archive (else `outdated`, with the conversations updated since).
 * It reads only. A short-lived read error is tried once more after half a second.
 */
export async function check(input: { readonly target: string; readonly store: string; readonly outdated?: boolean }) {
  return inspect(input).catch(async (error: NodeJS.ErrnoException) => {
    if (!transient.has(error.code ?? "")) throw error
    await new Promise((resolve) => setTimeout(resolve, 500))
    return inspect(input)
  })
}

async function inspect(input: { readonly target: string; readonly store: string; readonly outdated?: boolean }): Promise<Check> {
  const found = manifest(input.target)
  if (!found) return { case: "damaged", files: [manifestFile] }
  if (path.resolve(found.store.path) !== path.resolve(input.store))
    return { case: "wrong", expected: input.store, found: found.store.path }
  const damaged = [
    ...(await archiveDamage(input.target, found)),
    ...(await copyDamage(input.target, found)),
  ]
  if (damaged.length > 0) return { case: "damaged", files: damaged }
  if (input.outdated) return { case: "ok" }
  const now = await Promise.all(
    storeFiles(input.store).map(async (file) => ({ name: path.basename(file), sha256: await sha256(file) })),
  )
  const same =
    now.length === found.store.files.length &&
    now.every((file) => found.store.files.some((saved) => saved.name === file.name && saved.sha256 === file.sha256))
  if (same) return { case: "ok" }
  return { case: "outdated", updated: updatedSince(input.store, found.createdAt), backedUpAt: found.createdAt }
}

/** The archive, when it is missing or doesn't unpack to the store files `backup.json` lists. */
async function archiveDamage(target: string, found: Manifest) {
  if (found.store.archive !== path.join("data", `${path.basename(found.store.path)}.tar.gz`)) return [found.store.archive]
  const unpacked = await copyPath(target, found.store.archive).then((file) => MigrationTar.read(file)).catch(
    (error: NodeJS.ErrnoException) => {
      if (transient.has(error.code ?? "")) throw error
      return undefined
    },
  )
  const whole =
    unpacked !== undefined &&
    unpacked.size === found.store.files.length &&
    found.store.files.every((file) => unpacked.get(file.name)?.sha256 === file.sha256)
  return whole ? [] : [found.store.archive]
}

/** A regular copy must survive deletion of the original. Only declared links may have a link leaf. */
export async function copyPath(root: string, relative: string, link = false) {
  const parts = relative.split(process.platform === "win32" ? /[\\/]/ : path.sep)
  if (path.isAbsolute(relative) || parts.some((part) => !part || part === "." || part === ".." || path.parse(part).root))
    throw new Error("Invalid backup path")
  const leaf = parts.pop()!
  let dir = root
  for (const part of ["", ...parts]) {
    dir = path.join(dir, part)
    if (!(await lstat(dir)).isDirectory()) throw new Error("Redirected copy directory")
  }
  const file = path.join(dir, leaf)
  const info = await lstat(file)
  if (link ? !info.isSymbolicLink() : !info.isFile() || info.nlink !== 1) throw new Error("Not an independent copy")
  return file
}

/** The copies and links that are missing or don't match `backup.json`. */
async function copyDamage(target: string, found: Manifest) {
  const files = await mapFiles(found.files, async (file) => {
      const hash = await copyPath(target, file.path).then(sha256).catch((error: NodeJS.ErrnoException) => {
        if (transient.has(error.code ?? "")) throw error
        return undefined
      })
      return hash === file.sha256 ? [] : [file.path]
    })
  const links = await mapFiles(found.links, async (link) => {
      const pointed = await copyPath(target, link.path, true).then((file) => readlink(file)).catch((error: NodeJS.ErrnoException) => {
        if (transient.has(error.code ?? "")) throw error
        return undefined
      })
      return pointed === link.target ? [] : [link.path]
    })
  return [...files.flat(), ...links.flat()]
}

/** The v1 sessions updated after `time`: the hint the user sees when the store changed since the backup. */
function updatedSince(store: string, time: string) {
  const db = openReadonly(store).db
  try {
    return db.query<{ n: number }, [number]>("SELECT count(*) AS n FROM session WHERE time_updated > ?").get(Date.parse(time))?.n ?? 0
  } catch {
    return 0
  } finally {
    db.close()
  }
}

/** Restore steps that need no Kilo app, with this machine's paths. */
function readme(input: Input, manifest: Manifest) {
  const quote = (value: string) => `"${value.replace(process.platform === "win32" ? /["$`]/g : /[\\"$`]/g, "\\$&")}"`
  const aside = path.join(path.dirname(input.paths.data), "kilo-restore-aside")
  const store = path.basename(input.store)
  const all = [...manifest.files, ...manifest.links]
  // Each project's Agent Manager file goes back to where it was, which no folder of the backup names.
  const projectLines = all
    .filter((file) => file.path.startsWith(`${projectsFolder}${path.sep}`))
    .map((file) => `   cp -p ${quote(path.join(input.target, file.path))} ${quote(file.from)}`)
  const copied = all.filter((file) => !file.path.startsWith(`${projectsFolder}${path.sep}`)).map((file) => top(file.path))
  const copyLines = copied
    .filter((item, index) => copied.indexOf(item) === index)
    .map((item) => {
      const from = path.join(input.target, item)
      const to = restoreTarget(input, item)
      // A folder that maps onto a folder of another name (config, Desktop) is copied by its content.
      return item === "config" || item.startsWith(`desktop${path.sep}`) || item.startsWith(`${desktopState}${path.sep}`)
        ? `   cp -Rp ${quote(`${from}${path.sep}.`)} ${quote(to)}`
        : `   cp -Rp ${quote(from)} ${quote(path.dirname(to) + path.sep)}`
    })
  return [
    "Kilo v1 backup",
    "",
    `Kilo v2 ${manifest.createdBy.version} made this backup on ${manifest.createdAt}, before it moved this machine's`,
    "Kilo v1 data to Kilo v2. Nothing in this folder is needed by Kilo v2.",
    "",
    "What it holds:",
    `- data/${store}.tar.gz: the Kilo v1 session store ${input.store} with its WAL, event log included.`,
    "- data/: Kilo v1 logins (auth.json, mcp-auth.json), memory, plans and storage.",
    "- state/ and data/state/: the TUI prompt history and stash (data/state is Kilo v1's fallback state folder).",
    `- ${sandboxArea}/ and data/: Kilo v1's sandbox settings (kilo-sandbox-policy, kilo-sandbox-preference), from`,
    `  ${path.dirname(input.paths.state)} and from the data folder.`,
    `- config/: the Kilo config folder ${input.paths.config}.`,
    "- desktop/: Kilo Desktop's own Kilo config, one folder per Desktop channel.",
    ...(input.paths.desktop?.length
      ? [
          `- ${desktopState}/: Kilo v1's sandbox settings beside each Kilo Desktop state folder, numbered:`,
          ...input.paths.desktop.map((state, index) => `  ${index + 1}: ${path.dirname(state)}`),
        ]
      : []),
    ...(projectLines.length > 0
      ? ["- projects/: each project's Agent Manager file (.kilo/agent-manager.json) as Kilo v1 left it, numbered."]
      : []),
    "- backup.json: every file with its size and SHA-256.",
    "Not included: snapshots, worktrees, logs and caches, which the move doesn't change.",
    "",
    "To go back to Kilo v1 (no Kilo app needed; macOS and Linux commands, Windows has the same tar command):",
    "1. Quit every Kilo app (VS Code with the Kilo extension, Kilo Desktop, JetBrains, and any kilo command)",
    "   and stop Kilo v2's background service. If the Kilo v2 CLI is still installed, run:",
    "   kilo service stop",
    "   kilo service uninstall",
    "   (kilo service stop stops any OS login unit first so launchd/systemd won't relaunch the server;",
    "   kilo service uninstall removes the login unit if you installed it with kilo service install, so Kilo v2",
    "   won't start at your next login; kilo uninstall is not needed unless you want to remove the Kilo v2 CLI.)",
    "2. Move the Kilo v2 session store and install record aside, into a new folder (nothing is deleted):",
    `   ASIDE=${quote(aside)}-$(date +%Y%m%d-%H%M%S)`,
    `   mkdir -p "$ASIDE"`,
    `   mv ${quote(input.store)}* ${quote(path.join(input.paths.data, "v2-install.json"))} "$ASIDE"/`,
    "3. Unpack the Kilo v1 session store:",
    `   tar -xzf ${quote(path.join(input.target, "data", `${store}.tar.gz`))} -C ${quote(path.dirname(input.store))}`,
    "4. Copy the other files back:",
    ...copyLines,
    ...(projectLines.length > 0
      ? ["5. Copy each project's Agent Manager file back, so its worktrees list their sessions again:", ...projectLines]
      : []),
    `${projectLines.length > 0 ? 6 : 5}. Install the Kilo v1 apps you use again, then open them and check your sessions.`,
    "",
    "More help: https://kilo.ai/docs/getting-started/restore-v1",
    "",
  ].join("\n")
}

/** The unit the restore copies back: `config`, or the first two levels (`data/memory`, `desktop/<channel>`). */
function top(relative: string) {
  const parts = relative.split(path.sep)
  return parts[0] === "config" ? "config" : parts.slice(0, 2).join(path.sep)
}

/** Where a unit of the backup goes back to. */
function restoreTarget(input: Input, top: string) {
  const [area, name] = top.split(path.sep)
  if (area === "config") return input.paths.config
  if (area === "state") return path.join(input.paths.state, name ?? "")
  if (area === sandboxArea) return path.join(path.dirname(input.paths.state), name ?? "")
  if (area === "desktop") return desktopConfig(name ?? "", input.env ?? process.env, input.home ?? os.homedir())
  if (area === desktopState) return path.dirname(input.paths.desktop?.[Number(name) - 1] ?? "")
  return path.join(input.paths.data, name ?? "")
}
