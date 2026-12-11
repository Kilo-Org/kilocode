import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { AccountError } from "./uts"
import { windowsAcl } from "./windows-acl"

// D311: without an OS keyring, UTS material rests in an owner-only file under the private account directory. POSIX
// modes alone are not enough: macOS ACLs grant access independently of 0700/0600, and a Windows DACL can name another
// principal while the directory listing looks private. Every container and record is established and verified with
// the platform's ACL API before a secret is written, and verified again when it is opened. The directory and every
// record also use no-follow opens, exclusive creation and a verified read-back.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0

export type Run = (
  file: string,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
  signal?: AbortSignal,
) => Promise<{ stdout: string }>

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

async function removeFile(file: string, signal?: AbortSignal) {
  try {
    if (!(await lstat(file)).isFile()) throw new AccountError("Kilo account credential is not a regular file")
    signal?.throwIfAborted()
    await unlink(file)
    return true
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
}

const execute: Run = async (file, args, _env, signal) => {
  signal?.throwIfAborted()
  const pending = Promise.withResolvers<{ stdout: string }>()
  execFile(
    file,
    [...args],
    { cwd: "/", env: { LC_ALL: "C" }, signal, killSignal: "SIGKILL", timeout: 5_000, maxBuffer: 64 * 1024 },
    (error, stdout) => {
      if (error) pending.reject(new AccountError("Kilo account store is not private"))
      else pending.resolve({ stdout })
    },
  )
  return pending.promise
}

async function establish(path: string, run: Run, platform: NodeJS.Platform) {
  if (platform === "darwin") await run("/bin/chmod", ["-N", resolve(path)])
}

async function verify(path: string, run: Run, platform: NodeJS.Platform, signal?: AbortSignal) {
  if (platform === "darwin") {
    const { stdout } = await run("/bin/ls", ["-ldbe", resolve(path)], undefined, signal)
    if (!/^[d-][rwxstST-]{9}[ @]/.test(stdout) || /^\s+\d+:\s/m.test(stdout))
      throw new AccountError("Kilo account store is not private")
  }
}

/** `dir` exists, is a directory, is owned by the current user, and grants no one else access. */
export async function privateDirectory(
  dir: string,
  run: Run = execute,
  platform: NodeJS.Platform = process.platform,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (platform === "win32") return windowsAcl().verify(dir)
  const stat = await lstat(dir)
  signal?.throwIfAborted()
  if (!stat.isDirectory()) throw new AccountError("Kilo account directory is not private")
  if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)) {
    throw new AccountError("Kilo account directory is not private")
  }
  await verify(dir, run, platform, signal)
}

export async function ensurePrivateDirectory(
  dir: string,
  run: Run = execute,
  platform: NodeJS.Platform = process.platform,
) {
  if (platform === "win32") return windowsAcl().ensureDirectory(dir)
  await mkdir(dirname(dir), { recursive: true, mode: 0o700 })
  try {
    await mkdir(dir, { mode: 0o700 })
    await establish(dir, run, platform)
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
  }
  await privateDirectory(dir, run, platform)
}

async function privateFile(file: string, run: Run, platform: NodeJS.Platform) {
  if (platform === "win32") return windowsAcl().read(dirname(file), basename(file))
  const fd = await open(file, constants.O_RDONLY | NOFOLLOW)
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
      throw new AccountError("Kilo account credential is not private")
    }
    await verify(file, run, platform)
    // The container is verified on every read, so a widened directory cannot expose the record.
    await privateDirectory(dirname(file), run, platform)
    return await fd.readFile("utf8")
  } finally {
    await fd.close()
  }
}

export function fileKeyring(
  dir: string,
  env: string,
  handle: string,
  run: Run = execute,
  platform: NodeJS.Platform = process.platform,
) {
  return privateRecord(join(dir, env + ".secrets"), handle, ".json", run, platform)
}

/** One owner-only record `<root>/<stem><extension>`, written through a verified temporary file. */
export function privateRecord(
  root: string,
  stem: string,
  extension: string,
  run: Run = execute,
  platform: NodeJS.Platform = process.platform,
) {
  const file = join(root, stem + extension)
  return {
    async read(signal?: AbortSignal) {
      signal?.throwIfAborted()
      try {
        return await privateFile(file, run, platform)
      } catch (error) {
        if (missing(error)) return undefined
        throw error
      }
    },
    async write(value: string, signal?: AbortSignal) {
      signal?.throwIfAborted()
      await ensurePrivateDirectory(root, run, platform)
      const temporary = join(root, stem + "." + randomUUID() + ".tmp")
      signal?.throwIfAborted()
      if (platform === "win32") return windowsAcl().write(root, basename(temporary), basename(file), value)
      const fd = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NOFOLLOW, 0o600)
      let moved = false
      try {
        try {
          await establish(temporary, run, platform)
          await verify(temporary, run, platform)
          await fd.writeFile(value, "utf8")
          await fd.sync()
        } finally {
          await fd.close()
        }
        await rename(temporary, file)
        moved = true
        signal?.throwIfAborted()
        // A write that cannot be read back is not a saved grant.
        if ((await privateFile(file, run, platform)) !== value)
          throw new AccountError("Kilo could not verify the saved credential")
      } catch (error) {
        // Every failure path removes the unpublished secret: the temp name before the rename, the record after it.
        await unlink(moved ? file : temporary).catch(() => undefined)
        throw error
      }
    },
    async clear(signal?: AbortSignal) {
      signal?.throwIfAborted()
      const prefix = stem + "."
      const suffix = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.tmp$/i
      const matchesTemporary = (name: string) => name.startsWith(prefix) && suffix.test(name.slice(prefix.length))
      if (platform === "win32") {
        try {
          return windowsAcl().clear(root, basename(file), matchesTemporary)
        } catch (error) {
          if (missing(error)) return false
          throw error
        }
      }
      let files: string[]
      try {
        await privateDirectory(root, run, platform, signal)
        signal?.throwIfAborted()
        files = await readdir(root)
      } catch (error) {
        if (missing(error)) return false
        throw error
      }
      signal?.throwIfAborted()
      for (const name of files) {
        if (matchesTemporary(name)) await removeFile(join(root, name), signal)
      }
      const removed = await removeFile(file, signal)
      signal?.throwIfAborted()
      return removed
    },
  }
}
