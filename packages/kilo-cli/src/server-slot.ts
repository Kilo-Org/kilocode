import { Database } from "bun:sqlite"

// One empty SQLite file per concurrent server, reused across boots. The OS holds the
// writer lock even during sleep or a stalled event loop and releases it on process death.
// Never unlink a slot: contenders must always lock the same inode.
export function lock(file: string, slot: number) {
  const handle = new Database(`${file}.owner-${slot}`)
  try {
    handle.run("PRAGMA busy_timeout = 0")
    handle.run("BEGIN IMMEDIATE")
    return handle
  } catch (error) {
    handle.close()
    if (error instanceof Error && "code" in error && error.code === "SQLITE_BUSY") return undefined
    throw error
  }
}

export function allocate(file: string) {
  for (let slot = 0; ; slot++) {
    const handle = lock(file, slot)
    if (handle) return { slot, handle }
  }
}
