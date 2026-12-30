import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createHash } from "node:crypto"
import { existsSync, unlinkSync, writeFileSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationBackup } from "../src/migration/backup"
import { MigrationHolders } from "../src/migration/holders"
import { MigrationBind } from "../src/migration/bind"
import { MigrationFailure } from "../src/migration/failure"
import { MigrationTar } from "../src/migration/tar"
import { cleanup, closeAll, closeWithWal, machine, v1Store } from "./lib/v1-machine"

afterEach(cleanup)

test("a partial or same-process lock cannot be taken by another backup", async () => {
  const box = await machine()
  const file = path.join(box.paths.data, "migration.lock")
  for (const owner of ["", String(process.pid)]) {
    await writeFile(file, owner)
    await expect(Migration.make(box.paths, shared).backup()).rejects.toMatchObject({ code: "busy" })
    expect(await readFile(file, "utf8")).toBe(owner)
  }
})

test("only one contender replaces a dead owner and only its token releases the lock", async () => {
  const box = await machine()
  const file = path.join(box.paths.data, "migration.lock")
  const child = Bun.spawn([process.execPath, "-e", "process.exit(0)"])
  await child.exited
  await writeFile(file, String(child.pid))
  const results = await Promise.allSettled([Migration.lock(box.paths.data), Migration.lock(box.paths.data)])
  const winners = results.filter((result) => result.status === "fulfilled")
  expect(winners).toHaveLength(1)
  expect(results.find((result) => result.status === "rejected")?.reason).toMatchObject({ code: "busy" })
  const release = winners[0].value
  await release()
  const next = await Migration.lock(box.paths.data)
  await release()
  await expect(Migration.lock(box.paths.data)).rejects.toMatchObject({ code: "busy" })
  await next()
  expect(existsSync(file)).toBe(false)
})

const shared = { KILO_DISABLE_CHANNEL_DB: "1" }
const sha = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex")

/** A v1 machine whose v1 apps are closed, with every kind of file the backup copies. */
async function filled(wal = false) {
  const box = await machine()
  await v1Store(box.store)
  if (wal) await closeWithWal(box.store)
  else closeAll()
  const files: Record<string, string> = {
    [path.join(box.paths.data, "auth.json")]: '{"kilo":{"type":"api","key":"secret"}}',
    [path.join(box.paths.data, "mcp-auth.json")]: "{}",
    [path.join(box.paths.data, "memory", "prj", "project.md")]: "# memory",
    [path.join(box.paths.data, "plans", "plan.md")]: "# plan",
    [path.join(box.paths.data, "storage", "session_diff", "ses.json")]: "[]",
    [path.join(box.paths.state, "prompt-history.jsonl")]: '{"input":"hello"}\n',
    // Kilo v1's fallback state folder, which it uses once the folder exists.
    [path.join(box.paths.data, "state", "prompt-stash.jsonl")]: '{"input":"stashed","timestamp":1}\n',
    [path.join(box.paths.config, "kilo.jsonc")]: "{}",
    [path.join(box.paths.config, "skills", "review", "SKILL.md")]: "# review",
    // Kilo v1's sandbox settings: beside the state folder, and beside its fallback state folder in the data folder.
    [path.join(path.dirname(box.paths.state), "kilo-sandbox-policy", "a".repeat(64), `${"b".repeat(64)}.json`)]:
      '{"enabled":true,"mode":"deny","allowedHosts":[],"writablePaths":[],"version":1}',
    [path.join(path.dirname(box.paths.state), "kilo-sandbox-preference", `${"b".repeat(64)}.json`)]: "true",
    [path.join(box.paths.data, "kilo-sandbox-preference", `${"c".repeat(64)}.json`)]: "false",
  }
  const desktop = MigrationBackup.sources(box.paths, shared, box.home).find((source) =>
    source.to.endsWith(path.join("desktop", "Kilo Desktop")),
  )!.from
  files[path.join(desktop, "kilo.jsonc")] = '{"mcp":{}}'
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  await symlink("skills/review/SKILL.md", path.join(box.paths.config, "review.md"))
  return { ...box, files, desktop }
}

/** The record `start` writes when the user confirms with a backup. */
async function confirmed(data: string, backup?: KiloMigrationRpc.Backup) {
  const record: KiloMigrationRpc.InstallRecord = {
    format: 1,
    installedAt: "2026-12-12T10:00:00.000Z",
    updatedAt: "2026-12-12T10:00:00.000Z",
    installedBy: { version: "local", channel: "local" },
    updatedBy: { version: "local", channel: "local" },
    platform: { os: process.platform, arch: process.arch },
    migration: {
      state: "backing_up",
      confirmedAt: "2026-12-12T10:00:00.000Z",
      choices: { sessions: { kind: "all" }, backup: true },
      backup,
    },
  }
  await writeFile(path.join(data, KiloMigrationRpc.InstallFile), JSON.stringify(record))
}

const record = (data: string) => {
  const install = KiloDatabase.readInstall(data)
  if (install.kind !== "found") throw new Error("no install record")
  return install.record
}

test("a rejected progress publication does not poison failure recording", async () => {
  const box = await filled()
  await confirmed(box.paths.data)
  const service = Migration.make(box.paths, shared, (status) => {
    if (status.progress?.unit === "bytes") throw new Error("progress unavailable")
  })
  await expect(service.backup()).rejects.toThrow("progress unavailable")
  expect(record(box.paths.data).migration).toMatchObject({
    state: "failed",
    error: { during: "backing_up", message: "progress unavailable", resumable: true },
  })
})

test("the backup holds the store as one gzip tar and plain copies, and leaves the originals byte for byte", async () => {
  const box = await filled(true)
  await confirmed(box.paths.data)
  const originals = await Promise.all([box.store, `${box.store}-wal`, ...Object.keys(box.files)].filter(existsSync).map(sha))
  const statuses: KiloMigrationRpc.Status[] = []
  const migration = Migration.make({ ...box.paths, home: box.home }, shared, (status) => statuses.push(status))

  const backup = await migration.backup()
  const folder = path.join(box.root, "data", "kilo-legacy-v1")
  expect(backup).toMatchObject({ path: folder, state: "passed" })
  expect(backup.files).toBeGreaterThan(9)
  expect(record(box.paths.data).migration).toMatchObject({ state: "backing_up", backup: { path: folder, state: "passed" } })
  expect(statuses.map((status) => status.backup?.state)).toContain("running")
  expect(statuses.at(-1)).toMatchObject({ state: "backing_up", backup: { state: "passed" } })

  // Every original is unchanged, and the lock and the partial folder are gone.
  expect(await Promise.all([box.store, `${box.store}-wal`, ...Object.keys(box.files)].filter(existsSync).map(sha))).toEqual(originals)
  expect(existsSync(path.join(box.paths.data, "migration.lock"))).toBe(false)
  expect(existsSync(MigrationBackup.partial(folder))).toBe(false)
  if (process.platform !== "win32") expect((await stat(folder)).mode & 0o777).toBe(0o700)

  // The plain copies match their originals and keep their place.
  expect(await readFile(path.join(folder, "data", "auth.json"), "utf8")).toBe(box.files[path.join(box.paths.data, "auth.json")]!)
  expect(await readFile(path.join(folder, "data", "memory", "prj", "project.md"), "utf8")).toBe("# memory")
  expect(await readFile(path.join(folder, "state", "prompt-history.jsonl"), "utf8")).toBe('{"input":"hello"}\n')
  expect(await readFile(path.join(folder, "config", "skills", "review", "SKILL.md"), "utf8")).toBe("# review")
  expect(await readlink(path.join(folder, "config", "review.md"))).toBe(await readlink(path.join(box.paths.config, "review.md")))
  expect(await readFile(path.join(folder, "desktop", "Kilo Desktop", "kilo.jsonc"), "utf8")).toBe('{"mcp":{}}')
  expect(
    await readFile(path.join(folder, "state-parent", "kilo-sandbox-preference", `${"b".repeat(64)}.json`), "utf8"),
  ).toBe("true")
  expect(
    await readFile(
      path.join(folder, "state-parent", "kilo-sandbox-policy", "a".repeat(64), `${"b".repeat(64)}.json`),
      "utf8",
    ),
  ).toContain('"mode":"deny"')
  expect(await readFile(path.join(folder, "data", "kilo-sandbox-preference", `${"c".repeat(64)}.json`), "utf8")).toBe(
    "false",
  )
  const readme = await readFile(path.join(folder, "README.txt"), "utf8")
  expect(readme).toContain("Kilo v1's sandbox settings")
  expect(readme).toContain("kilo service stop")
  expect(readme).toContain("kilo service uninstall")
  expect(readme).toContain("kilo uninstall is not needed")
  expect(readme).toContain(`tar -xzf "${path.join(folder, "data", "kilo.db.tar.gz")}"`)
  expect(readme).toContain("https://kilo.ai/docs/getting-started/restore-v1")
  expect(MigrationBackup.complete(folder)).toMatchObject({ path: folder })

  // The archive holds the store and its WAL as they are, readable by the backup's own reader.
  const unpacked = await MigrationTar.read(path.join(folder, "data", "kilo.db.tar.gz"))
  expect(unpacked.get("kilo.db")?.sha256).toBe(await sha(box.store))
  expect(unpacked.get("kilo.db-wal")?.sha256).toBe(await sha(`${box.store}-wal`))
}, 60_000)

test("the system tar unpacks the store archive, so a restore needs no Kilo app", async () => {
  const box = await filled(true)
  await confirmed(box.paths.data)
  const backup = await Migration.make({ ...box.paths, home: box.home }, shared).backup()
  const out = await mkdtemp(path.join(box.root, "restore-"))
  const tar = Bun.spawnSync(["tar", "-xzf", "kilo.db.tar.gz", "-C", out], { cwd: path.join(backup.path, "data") })
  expect(tar.exitCode).toBe(0)
  expect(await sha(path.join(out, "kilo.db"))).toBe(await sha(box.store))
  expect(await sha(path.join(out, "kilo.db-wal"))).toBe(await sha(`${box.store}-wal`))
}, 60_000)

test("the README's restore commands bring v1's files back byte for byte after the move", async () => {
  if (process.platform === "win32") return
  const box = await filled()
  // A project the store knows, with an Agent Manager file.
  const work = path.join(box.root, "work ' \" $HOME `pwd` $(pwd) \\end")
  const agentManager = path.join(work, ".kilo", "agent-manager.json")
  await mkdir(path.dirname(agentManager), { recursive: true })
  await writeFile(agentManager, JSON.stringify({ version: 1, worktrees: {}, sessions: { ses_recent: { worktreeId: null } } }))
  const db = new Database(box.store)
  db.run("INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('prj_work', ?, 1, 2, '[]')", [
    work,
  ])
  db.close()
  // A Kilo Desktop state folder with its own sandbox settings beside it.
  const desktopState = MigrationBind.desktopCandidates({}, box.home)[0]!
  const desktopPolicy = path.join(path.dirname(desktopState), "kilo-sandbox-policy", "a".repeat(64), `${"d".repeat(64)}.json`)
  await mkdir(path.dirname(desktopPolicy), { recursive: true })
  await writeFile(desktopPolicy, '{"enabled":true,"mode":"desktop","allowedHosts":[],"writablePaths":[],"version":1}')
  await confirmed(box.paths.data)
  const kept = [box.store, `${box.store}-wal`, agentManager, desktopPolicy, ...Object.keys(box.files)].filter((file) =>
    existsSync(file),
  )
  const originals = await Promise.all(kept.map(sha))
  const backup = await Migration.make({ ...box.paths, home: box.home }, shared).backup()
  // The move rewrites the store and the files v1 shared with v2.
  await writeFile(box.store, "converted by v2")
  await writeFile(`${box.store}-wal`, "")
  await writeFile(path.join(box.paths.data, "auth.json"), "{}")
  await writeFile(path.join(box.paths.state, "prompt-history.jsonl"), '{"text":"v2"}\n')
  await writeFile(path.join(box.paths.data, "state", "prompt-stash.jsonl"), '{"prompt":{"text":"v2"}}\n')
  await writeFile(path.join(box.desktop, "kilo.jsonc"), "{}")
  // v2's Agent Manager drops the sessions it doesn't have from the shared file.
  await writeFile(agentManager, JSON.stringify({ version: 1, worktrees: {}, sessions: {} }))
  // The sandbox settings are gone.
  await rm(path.join(path.dirname(box.paths.state), "kilo-sandbox-policy"), { recursive: true })
  await rm(path.join(path.dirname(box.paths.state), "kilo-sandbox-preference"), { recursive: true })
  await rm(path.join(box.paths.data, "kilo-sandbox-preference"), { recursive: true })
  await rm(path.join(path.dirname(desktopState), "kilo-sandbox-policy"), { recursive: true })

  const readme = await readFile(path.join(backup.path, "README.txt"), "utf8")
  expect(readme).toContain("   kilo service stop")
  expect(readme).toContain("   kilo service uninstall")
  expect(readme).toContain(`cp -Rp "${path.join(backup.path, "desktop-state", "1")}/." "${path.dirname(desktopState)}"`)
  expect(readme).toContain(`cp -p "${path.join(backup.path, "projects", "1", ".kilo", "agent-manager.json")}"`)
  // Steps 2 onward are the file-restore commands; step 1 stops the background service before moving files aside.
  const commands = readme
    .slice(readme.indexOf("\n2. "))
    .split("\n")
    .filter((line) => line.startsWith("   "))
    .map((line) => line.trim())
    .join("\n")
  const shell = Bun.spawnSync(["sh", "-e", "-c", commands], { stderr: "pipe" })
  expect(shell.stderr.toString()).toBe("")
  expect(shell.exitCode).toBe(0)
  expect(await Promise.all(kept.map(sha))).toEqual(originals)
  // v1 apps start again: the install record is aside, not deleted.
  expect(existsSync(path.join(box.paths.data, KiloMigrationRpc.InstallFile))).toBe(false)
}, 60_000)

test("a stopped backup leaves only a partial folder, which the next run deletes and redoes", async () => {
  const box = await filled()
  const folder = MigrationBackup.target(box.paths.data)
  await mkdir(path.join(MigrationBackup.partial(folder), "data"), { recursive: true })
  await writeFile(path.join(MigrationBackup.partial(folder), "data", "half.tar.gz"), "half")
  await confirmed(box.paths.data, { path: folder, state: "running" })

  const backup = await Migration.make({ ...box.paths, home: box.home }, shared).backup()
  expect(backup).toMatchObject({ path: folder, state: "passed" })
  expect(existsSync(MigrationBackup.partial(folder))).toBe(false)
  expect(existsSync(path.join(folder, "data", "half.tar.gz"))).toBe(false)
}, 60_000)

test("a backup that finished before its result was recorded is taken as it is", async () => {
  const box = await filled()
  const folder = MigrationBackup.target(box.paths.data)
  await MigrationBackup.run({ paths: box.paths, store: box.store, target: folder, env: shared, home: box.home })
  const manifest = await stat(path.join(folder, MigrationBackup.manifestFile))
  await confirmed(box.paths.data, { path: folder, state: "running" })

  expect(await Migration.make({ ...box.paths, home: box.home }, shared).backup()).toMatchObject({ path: folder, state: "passed" })
  expect((await stat(path.join(folder, MigrationBackup.manifestFile))).mtimeMs).toBe(manifest.mtimeMs)
}, 60_000)

test("a new move never reuses the backup folder of an earlier one", async () => {
  const box = await filled()
  const first = MigrationBackup.target(box.paths.data)
  await MigrationBackup.run({ paths: box.paths, store: box.store, target: first, env: shared, home: box.home })
  expect(MigrationBackup.target(box.paths.data)).toBe(`${first}-2`)
}, 60_000)

test("a folder in the way fails the backup, and the move stays resumable with the store untouched", async () => {
  const box = await filled()
  const folder = path.join(box.root, "data", "kilo-legacy-v1")
  await mkdir(folder)
  await writeFile(path.join(folder, "mine.txt"), "the user's file")
  await confirmed(box.paths.data, { path: folder, state: "running" })
  const before = await sha(box.store)

  await expect(Migration.make({ ...box.paths, home: box.home }, shared).backup()).rejects.toMatchObject({ code: "backup_folder_exists" })
  expect(record(box.paths.data).migration).toMatchObject({
    state: "failed",
    backup: { path: folder, state: "failed" },
    error: { code: "backup_folder_exists", during: "backing_up", resumable: true },
  })
  expect(await readFile(path.join(folder, "mine.txt"), "utf8")).toBe("the user's file")
  expect(await sha(box.store)).toBe(before)
  // The store gate keeps the store closed after a failure during the backup.
  expect(await KiloDatabase.select({ KILO_DISABLE_CHANNEL_DB: "1" }, { data: box.paths.data, channel: "local" })).toBe(":memory:")
}, 60_000)

test("too little free space refuses before anything is copied", async () => {
  const box = await filled()
  const folder = MigrationBackup.target(box.paths.data)
  const error = await MigrationBackup.run({
    paths: box.paths,
    store: box.store,
    target: folder,
    env: shared,
    home: box.home,
    free: async () => 1_000,
  }).catch((error) => error)
  expect(error).toBeInstanceOf(MigrationFailure)
  expect(error).toMatchObject({ code: "insufficient_space", data: { available: 1_000 } })
  expect(error.data.required).toBeGreaterThan(1024 ** 3)
  expect(existsSync(folder) || existsSync(MigrationBackup.partial(folder))).toBe(false)
})

test("a store that changes during the copy fails the check and leaves no backup", async () => {
  const box = await filled()
  const folder = MigrationBackup.target(box.paths.data)
  const touched = { done: false }
  const error = await MigrationBackup.run({
    paths: box.paths,
    store: box.store,
    target: folder,
    env: shared,
    home: box.home,
    progress: () => {
      if (touched.done) return
      touched.done = true
      // A program writes to the WAL while the backup reads the store.
      void appendFile(`${box.store}-wal`, Buffer.alloc(4096, 1))
    },
  }).catch((error) => error)
  expect(error).toMatchObject({ code: "backup_mismatch" })
  expect(existsSync(folder) || existsSync(MigrationBackup.partial(folder))).toBe(false)
}, 60_000)

test("a WAL appearing or disappearing during archive readback prevents publication", async () => {
  for (const present of [true, false]) {
    const box = await filled()
    const wal = `${box.store}-wal`
    if (!present) await rm(wal, { force: true })
    if (present) await writeFile(wal, "fixture")
    const target = MigrationBackup.target(box.paths.data)
    const archived = (await stat(box.store)).size + (present ? (await stat(wal)).size : 0)
    await expect(MigrationBackup.run({ ...box, target, env: shared, progress(done) {
      // The first plain copy follows the initial store check. Link sizes make total an estimate.
      if (done <= archived || existsSync(wal) !== present) return
      if (present) unlinkSync(wal)
      else writeFileSync(wal, "new WAL")
    } })).rejects.toMatchObject({ code: "backup_mismatch" })
    expect(existsSync(wal)).toBe(!present)
    expect(existsSync(target)).toBe(false)
  }
}, 60_000)

test("a source that cannot be inspected is not a missing optional file", async () => {
  const box = await filled()
  const target = MigrationBackup.target(box.paths.data)
  // Windows reports ENOENT for a non-directory ancestor. A malformed path fails on every platform.
  const windows = process.platform === "win32"
  const paths = { ...box.paths, config: path.join(box.store, windows ? "bad\0path" : "not-a-directory") }
  await expect(MigrationBackup.run({ ...box, paths, target, env: shared })).rejects.toMatchObject({ code: windows ? "ERR_INVALID_ARG_VALUE" : "ENOTDIR" })
  expect(existsSync(target)).toBe(false)
})

test.skipIf(process.platform === "win32")("proc sees a resolved descriptor for a symlinked data directory", async () => {
  const box = await filled()
  const proc = path.join(box.root, "proc")
  const alias = path.join(box.root, "alias")
  await symlink(box.paths.data, alias)
  await mkdir(path.join(proc, "123", "fd"), { recursive: true })
  await symlink(box.store, path.join(proc, "123", "fd", "4"))
  await writeFile(path.join(proc, "123", "comm"), "fixture\n")
  expect(await MigrationHolders.proc([path.join(alias, "kilo.db")], proc)).toEqual([{ pid: 123, command: "fixture" }])
  expect(await MigrationHolders.proc([path.join(alias, "other.db")], proc)).toEqual([])
})

test("another process holding the store is named, and the backup doesn't start", async () => {
  if (process.platform === "win32") return
  const box = await filled()
  const holder = Bun.spawn(
    ["bun", "-e", `const db = new (require("bun:sqlite").Database)(${JSON.stringify(box.store)}); db.query("SELECT 1 FROM session").get(); console.log("open"); setInterval(() => {}, 1000)`],
    { stdout: "pipe" },
  )
  try {
    const reader = holder.stdout.getReader()
    await reader.read()
    const folder = MigrationBackup.target(box.paths.data)
    const error = await MigrationBackup.run({ paths: box.paths, store: box.store, target: folder, env: shared, home: box.home }).catch(
      (error) => error,
    )
    expect(error).toMatchObject({ code: "v1_running" })
    expect((error.data as string[]).some((name) => name.endsWith(`(${holder.pid})`))).toBe(true)
    expect(existsSync(MigrationBackup.partial(folder))).toBe(false)
  } finally {
    holder.kill()
    await holder.exited
  }
}, 60_000)

test("only a move at its backup step can run the backup", async () => {
  const box = await filled()
  await expect(Migration.make({ ...box.paths, home: box.home }, shared).backup()).rejects.toMatchObject({ code: "not_backing_up" })
  expect(existsSync(path.join(box.paths.data, KiloMigrationRpc.InstallFile))).toBe(false)
})
