import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { NativeCredentials } from "./native"
import { AccountError } from "./uts"
import { windowsAccountDirectory, windowsAccountFile } from "./windows-path"

const MAX_VALUE_BYTES = 8 * 1024

function unavailable(detail: string) {
  return new AccountError("Kilo account credential file is " + detail, "store_unavailable")
}

/**
 * Owner-only file custody for a client without a usable OS keyring (containers, SSH sessions, unsigned or ad-hoc
 * builds). Records live beside the account metadata in a directory the account store already restricts to the owner.
 * Windows uses the same owner-only ACL checks as the account metadata instead of a POSIX mode.
 */
export function fileCredentials(dir: string): (env: string, handle: string) => NativeCredentials {
  return (env, handle) => {
    const file = join(dir, env + "." + handle + ".cred")

    async function privateFile(path: string) {
      if (process.platform === "win32") return windowsAccountFile(path)
      let stat
      try {
        stat = await lstat(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
        throw error
      }
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
      )
        throw unavailable("not private")
      return true
    }

    async function read(signal?: AbortSignal) {
      signal?.throwIfAborted()
      if (!(await privateFile(file))) return undefined
      if (process.platform === "win32") {
        const value = await readFile(file, "utf8")
        if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) throw unavailable("too large")
        return value
      }
      const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = await fd.stat()
        if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)))
          throw unavailable("not private")
        const value = await fd.readFile("utf8")
        if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) throw unavailable("too large")
        return value
      } finally {
        await fd.close()
      }
    }

    return {
      read,
      async write(value, signal) {
        signal?.throwIfAborted()
        if (!value.isWellFormed() || Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES)
          throw unavailable("too large")
        const temporary = join(dir, "." + env + "." + handle + "." + randomUUID() + ".tmp")
        if (process.platform === "win32") {
          if (!windowsAccountDirectory(dir, false)) throw unavailable("directory is missing")
          await writeFile(temporary, value, { flag: "wx", mode: 0o600 })
        } else {
          const fd = await open(
            temporary,
            constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
            0o600,
          )
          try {
            await fd.writeFile(value, "utf8")
            await fd.sync()
          } finally {
            await fd.close()
          }
        }
        try {
          if (!(await privateFile(temporary))) throw unavailable("not private")
          await rename(temporary, file)
        } catch (error) {
          await unlink(temporary).catch(() => undefined)
          throw error
        }
        if ((await read(signal)) !== value) throw unavailable("not verified after write")
      },
      async clear(signal) {
        signal?.throwIfAborted()
        if (!(await privateFile(file))) return false
        await unlink(file)
        if (await privateFile(file).catch(() => false)) throw unavailable("could not be removed")
        return true
      },
    }
  }
}
