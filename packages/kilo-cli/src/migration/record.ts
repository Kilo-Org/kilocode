// Writes `v2-install.json`, the durable state of the move once the user confirmed it. Kilo v1 apps stop when the file
// exists, and the store gate reads it at every start, so it is replaced atomically and only ever holds a whole record.
export * as MigrationRecord from "./record"

import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { chmod, rename, rm, writeFile } from "node:fs/promises"
import { Schema } from "effect"
import { KiloApp } from "../app"
import { KiloDatabase } from "../database"

const encode = Schema.encodeSync(KiloMigrationRpc.InstallRecord)

/** Replaces the record in `data` with `record`: owner-only, written beside it first, then renamed into place. */
export async function write(data: string, record: KiloMigrationRpc.InstallRecord) {
  const file = KiloDatabase.readInstall(data).file
  const temp = `${file}.${process.pid}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(encode(record), null, 2)}\n`, { mode: 0o600 })
    if (process.platform !== "win32") await chmod(temp, 0o600)
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

/**
 * Applies `change` to the migration part of the current record and writes it. The record must exist: only a move the
 * user confirmed has one, and nothing here creates it.
 */
export async function update(
  data: string,
  change: (migration: KiloMigrationRpc.InstallRecord["migration"]) => KiloMigrationRpc.InstallRecord["migration"],
) {
  const install = KiloDatabase.readInstall(data)
  if (install.kind !== "found") throw new Error(`${install.file} is missing or not valid, so the move cannot record its progress.`)
  const next = {
    ...install.record,
    updatedAt: new Date().toISOString(),
    updatedBy: { version: KiloApp.version, channel: KiloDatabase.channel },
    migration: change(install.record.migration),
  }
  await write(data, next)
  return next
}
