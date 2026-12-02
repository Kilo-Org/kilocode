import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises"
import { join } from "node:path"
import { AccountError } from "./uts"

// D311: without an OS keyring, UTS material rests in an owner-only file under the private account directory. The
// directory and every record are 0600/0700 with no-follow opens, exclusive creation and a verified read-back.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0

async function windowsPrivate(path: string) {
  if (process.platform !== "win32") return
  const pending = Promise.withResolvers<string>()
  execFile("icacls", [path], { windowsHide: true }, (error, stdout) => {
    if (error) pending.reject(new AccountError("Kilo account store is not private"))
    else pending.resolve(stdout)
  })
  const output = await pending.promise.catch(() => {
    throw new AccountError("Kilo account store is not private")
  })
  if (/\b(Everyone|BUILTIN\\Users|NT AUTHORITY\\Authenticated Users)\b/i.test(output))
    throw new AccountError("Kilo account store is not private")
}

/** `dir` exists, is a directory, and is owned by the current user with no group or other access. */
export async function privateDirectory(dir: string) {
  const stat = await lstat(dir)
  if (!stat.isDirectory()) throw new AccountError("Kilo account directory is not private")
  if (
    process.platform !== "win32" &&
    process.getuid &&
    (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)
  ) {
    throw new AccountError("Kilo account directory is not private")
  }
  await windowsPrivate(dir)
}

export async function ensurePrivateDirectory(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await privateDirectory(dir)
}

function recordPath(dir: string, env: string, handle: string) {
  return { root: join(dir, env + ".secrets"), file: join(dir, env + ".secrets", handle + ".json") }
}

async function privateFile(file: string) {
  const fd = await open(file, constants.O_RDONLY | NOFOLLOW)
  try {
    const stat = await fd.stat()
    if (
      !stat.isFile() ||
      (process.platform !== "win32" && process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
    ) {
      throw new AccountError("Kilo account credential is not private")
    }
    return await fd.readFile("utf8")
  } finally {
    await fd.close()
  }
}

export function fileKeyring(dir: string, env: string, handle: string) {
  const { root, file } = recordPath(dir, env, handle)
  return {
    async read(signal?: AbortSignal) {
      signal?.throwIfAborted()
      try {
        return await privateFile(file)
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
        throw error
      }
    },
    async write(value: string, signal?: AbortSignal) {
      signal?.throwIfAborted()
      await ensurePrivateDirectory(root)
      const temporary = join(root, handle + "." + randomUUID() + ".tmp")
      const fd = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NOFOLLOW, 0o600)
      try {
        await fd.writeFile(value, "utf8")
        await fd.sync()
      } finally {
        await fd.close()
      }
      try {
        await rename(temporary, file)
      } catch (error) {
        await unlink(temporary).catch(() => undefined)
        throw error
      }
      signal?.throwIfAborted()
      // A write that cannot be read back is not a saved grant.
      if ((await privateFile(file)) !== value) {
        await unlink(file).catch(() => undefined)
        throw new AccountError("Kilo could not verify the saved credential")
      }
    },
    async clear(signal?: AbortSignal) {
      signal?.throwIfAborted()
      let stat
      try {
        stat = await lstat(file)
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return false
        throw error
      }
      if (!stat.isFile()) throw new AccountError("Kilo account credential is not a regular file")
      await unlink(file)
      signal?.throwIfAborted()
      return true
    },
  }
}
