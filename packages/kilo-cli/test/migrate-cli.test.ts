// The real `kilo migrate` on a throwaway machine (./lib/v1-machine): it starts its own server (`--standalone`), which
// runs the move, starts again on `kilo.db` during it, and answers the command through the migration RPC.
import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { MigrateCopy } from "@kilocode/kilo-i18n/migration"
import { MigrationBackup } from "../src/migration/backup"
import { machineEnv } from "./lib/serve"
import { cleanup, closeAll, conversationIDs, machine, v1Conversations } from "./lib/v1-machine"

afterEach(cleanup)

type Box = Awaited<ReturnType<typeof machine>>

async function v1Machine() {
  const box = await machine()
  await v1Conversations(box.store, path.join(box.root, "work"))
  closeAll()
  const settle = new SQLite(box.store)
  settle.run("PRAGMA wal_checkpoint(TRUNCATE)")
  settle.close()
  await writeFile(path.join(box.paths.data, "auth.json"), JSON.stringify({ anthropic: { type: "api", key: "k" } }))
  return box
}

/** Runs `kilo migrate <args> --standalone` on `box` without a terminal, and returns its exit code and output. */
async function migrate(box: Box, ...args: string[]) {
  const { env, backend } = await machineEnv(box)
  try {
    const work = path.join(box.root, "work")
    await mkdir(work, { recursive: true })
    const child = Bun.spawn(
      [process.execPath, path.join(import.meta.dir, "../src/index.ts"), "migrate", ...args, "--standalone"],
      { cwd: work, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { code, stdout, stderr }
  } finally {
    backend[Symbol.dispose]()
  }
}

const sha = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex")

const state = (data: string) => {
  const install = KiloDatabase.readInstall(data)
  return install.kind === "found" ? install.record.migration.state : install.kind
}

test("with flags and --yes it moves every session through the server and prints the report", async () => {
  const box = await v1Machine()
  const run = await migrate(box, "--sessions", "all", "--no-backup", "--yes")
  expect(run.stderr).not.toContain("Error")
  expect(run.code).toBe(0)
  expect(run.stdout).toContain(MigrateCopy.text("cli.migrate.started"))
  expect(run.stdout).toContain(MigrateCopy.text("migration.warning.clients"))
  expect(run.stdout).toContain(MigrateCopy.text("migration.done"))
  expect(run.stdout).toContain(MigrateCopy.text("migration.report.sessions", { moved: 6, left: 0, skipped: 0 }))
  expect(run.stdout).toContain(MigrateCopy.text("migration.report.noBackup"))
  expect(state(box.paths.data)).toBe("done")
  const db = new SQLite(box.store, { readonly: true })
  const ids = db
    .query<{ id: string }, []>("SELECT id FROM session_v2 ORDER BY id")
    .all()
    .map((row) => row.id)
  db.close()
  expect(ids).toEqual([...conversationIDs].sort())
  // Run again: the move is done, so it prints the report and changes nothing.
  const again = await migrate(box)
  expect(again.code).toBe(0)
  expect(again.stdout).toContain(MigrateCopy.text("migration.done"))
}, 180_000)

test("without a terminal or --yes it asks for --yes, and the v1 files stay byte for byte", async () => {
  const box = await v1Machine()
  const before = { store: await sha(box.store), auth: await sha(path.join(box.paths.data, "auth.json")) }
  const run = await migrate(box, "--sessions", "all", "--backup")
  expect(run.code).toBe(1)
  expect(run.stderr).toContain(MigrateCopy.text("cli.migrate.needsTerminal", { command: "kilo migrate" }))
  expect(state(box.paths.data)).toBe("missing")
  expect({ store: await sha(box.store), auth: await sha(path.join(box.paths.data, "auth.json")) }).toEqual(before)
  const invalid = await migrate(box, "--sessions", "soon", "--backup", "--yes")
  expect(invalid.code).toBe(1)
  expect(invalid.stderr).toContain(MigrateCopy.text("cli.migrate.invalidPeriod", { value: "soon" }))
}, 120_000)

test("a failed backup stops the move with the restore steps; kilo migrate --yes resumes it to the end", async () => {
  const box = await v1Machine()
  // A data home Kilo can't write fails the backup in the background, after the move was confirmed: the backup folder
  // goes beside the Kilo data folder.
  const folder = MigrationBackup.target(box.paths.data)
  const home = path.dirname(box.paths.data)
  // Windows chmod does not control directory creation. Deny only adding subdirectories to this fixture parent.
  if (process.platform === "win32") execFileSync("icacls.exe", [home, "/deny", "*S-1-1-0:(AD)"])
  else await chmod(home, 0o555)
  const failed = await migrate(box, "--sessions", "all", "--backup", "--yes").finally(async () => {
    if (process.platform === "win32") execFileSync("icacls.exe", [home, "/remove:d", "*S-1-1-0"])
    else await chmod(home, 0o755)
  })
  expect(failed.code).toBe(1)
  expect(failed.stderr).toContain(
    MigrateCopy.text("migration.failed", { step: MigrateCopy.text("migration.step.backing_up"), message: "" }).split(
      ":",
    )[0],
  )
  expect(failed.stdout).toContain(MigrateCopy.text("migration.restore.web", { url: MigrateCopy.restoreUrl }))
  expect(state(box.paths.data)).toBe("failed")

  const resumed = await migrate(box, "--yes")
  expect(resumed.code).toBe(0)
  expect(resumed.stdout).toContain(MigrateCopy.text("cli.migrate.resuming"))
  expect(resumed.stdout).toContain(MigrateCopy.text("migration.report.sessions", { moved: 6, left: 0, skipped: 0 }))
  expect(resumed.stdout).toContain(
    MigrateCopy.text("migration.restore.backup", {
      readme: path.join(folder, "README.txt"),
      url: MigrateCopy.restoreUrl,
    }),
  )
  expect(state(box.paths.data)).toBe("done")
}, 240_000)

test("a machine without v1 data has nothing to move", async () => {
  const box = await machine()
  const run = await migrate(box, "--yes")
  expect(run.code).toBe(0)
  expect(run.stdout).toContain(MigrateCopy.text("cli.migrate.noData"))
}, 120_000)
