import { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { AccountError, DeviceKey, Grant, RefreshToken, type Environment } from "./uts"

const Record = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("enrolling"), key: DeviceKey }),
  z.strictObject({ phase: z.literal("active"), grant: Grant }),
  z.strictObject({ phase: z.literal("revoking"), refresh: RefreshToken }),
])
type Record = z.infer<typeof Record>
const Handle = z.strictObject({ handle: z.string().uuid() })
const SERVICE = "ai.kilo.cli.uts"

async function privateFile(file: string, flags: number) {
  const fd = await open(file, flags | constants.O_NOFOLLOW, 0o600)
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
      throw new AccountError("Kilo account store is not private")
    }
    return fd
  } catch (error) {
    await fd.close()
    throw error
  }
}

export async function withAccountStore<T>(
  dir: string,
  env: Environment,
  fn: (store: ReturnType<typeof credentialStore>) => Promise<T>,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const stat = await lstat(dir)
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
    throw new AccountError("Kilo account directory is not private")
  }
  const lockPath = join(dir, env + ".lock.sqlite")
  await (await privateFile(lockPath, constants.O_CREAT | constants.O_RDWR)).close()
  using lock = new Database(lockPath)
  // SQLite holds a process-owned lock, not a time-based lease. Suspending the owner cannot transfer it.
  try {
    lock.run("BEGIN IMMEDIATE")
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "SQLITE_BUSY") {
      throw new AccountError("Another Kilo account operation is running")
    }
    throw error
  }
  try {
    const file = join(dir, env + ".keyring-v1.json")
    const fd = await privateFile(file, constants.O_RDONLY).catch((error: unknown) => {
      if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") throw error
    })
    if (fd) {
      try {
        const stat = await fd.stat()
        if (stat.size > 128) throw new AccountError("Invalid Kilo account keyring handle")
        const parsed = Handle.safeParse(JSON.parse(await fd.readFile("utf8")))
        if (!parsed.success) throw new AccountError("Invalid Kilo account keyring handle")
        return await fn(credentialStore(env, parsed.data.handle))
      } finally {
        await fd.close()
      }
    }
    const handle = randomUUID()
    const pending = file + "." + handle
    const created = await privateFile(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL)
    try {
      try {
        await created.writeFile(JSON.stringify({ handle }))
        await created.sync()
      } finally {
        await created.close()
      }
      await rename(pending, file)
    } finally {
      await rm(pending, { force: true })
    }
    return await fn(credentialStore(env, handle))
  } finally {
    lock.run("ROLLBACK")
  }
}

function credentialStore(env: Environment, handle: string) {
  const id = { service: SERVICE, name: env + ":" + handle }
  const unavailable = () => new AccountError("Kilo needs an available, unlocked system credential store")
  return {
    async read() {
      const value = await Bun.secrets.get(id).catch(() => {
        throw unavailable()
      })
      if (value === null) return undefined
      const parsed = Record.safeParse(JSON.parse(value))
      if (!parsed.success) throw new AccountError("Invalid Kilo account credential record")
      return parsed.data
    },
    async write(record: Record) {
      const value = JSON.stringify(record)
      try {
        await Bun.secrets.set({ ...id, value })
        if ((await Bun.secrets.get(id)) !== value) throw unavailable()
      } catch {
        throw unavailable()
      }
    },
    async clear() {
      await Bun.secrets.delete(id).catch(() => {
        throw unavailable()
      })
    },
  }
}
