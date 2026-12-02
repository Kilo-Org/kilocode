import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises"
import { dirname, join } from "node:path"
import { AccountError } from "./uts"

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
) => Promise<{ stdout: string }>

const execute: Run = (file, args, env) => {
  const pending = Promise.withResolvers<{ stdout: string }>()
  execFile(
    file,
    [...args],
    { windowsHide: true, env: env ? { ...process.env, ...env } : undefined },
    (error, stdout) => {
      if (error) pending.reject(new AccountError("Kilo account store is not private"))
      else pending.resolve({ stdout })
    },
  )
  return pending.promise
}

// macOS keeps ACLs beside the POSIX mode. Removing inherited entries and then requiring none keeps 0700/0600 the
// whole truth; an ACL that still names anyone fails closed.
async function macosPrivate(path: string, directory: boolean, run: Run) {
  await run("chmod", [directory ? "-RN" : "-N", path])
  const { stdout } = await run("ls", ["-lde", path])
  // `ls -le` prints one ACE per line as " 0: user:name allow read" after the mode line.
  if (/^\s+\d+:\s/m.test(stdout)) throw new AccountError("Kilo account store is not private")
}

const WINDOWS_ACL = [
  "$ErrorActionPreference='Stop'",
  "$path=$env:KILO_ACL_PATH",
  "$acl=Get-Acl -LiteralPath $path",
  "$self=(New-Object System.Security.Principal.NTAccount($acl.Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value",
  "$ids=@($acl.Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value })",
  "Write-Output $self",
  "Write-Output ($ids -join ',')",
].join("; ")

async function windowsSid(run: Run) {
  const { stdout } = await run("whoami", ["/user", "/fo", "csv", "/nh"])
  const sid = stdout.trim().split(",").at(-1)?.replaceAll('"', "").trim()
  if (!sid?.startsWith("S-")) throw new AccountError("Kilo account store is not private")
  return sid
}

async function windowsEstablish(path: string, directory: boolean, run: Run) {
  const sid = await windowsSid(run)
  await run("icacls", [path, "/inheritance:r", "/grant:r", `*${sid}:${directory ? "(OI)(CI)F" : "F"}`])
  await windowsVerify(path, run)
}

async function windowsVerify(path: string, run: Run) {
  const sid = await windowsSid(run)
  const { stdout } = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_ACL], {
    KILO_ACL_PATH: path,
  })
  const [owner, ids = ""] = stdout.trim().split(/\r?\n/)
  const entries = ids.split(",").filter(Boolean)
  // The owner must be this user, and no other principal may hold an entry (inherited or explicit).
  if (owner?.trim() !== sid || !entries.length || entries.some((entry) => entry.trim() !== sid))
    throw new AccountError("Kilo account store is not private")
}

async function establish(path: string, directory: boolean, run: Run, platform: NodeJS.Platform) {
  if (platform === "darwin") await macosPrivate(path, directory, run)
  else if (platform === "win32") await windowsEstablish(path, directory, run)
}

async function verify(path: string, run: Run, platform: NodeJS.Platform) {
  if (platform === "darwin") {
    const { stdout } = await run("ls", ["-lde", path])
    if (/^\s+\d+:\s/m.test(stdout)) throw new AccountError("Kilo account store is not private")
  } else if (platform === "win32") await windowsVerify(path, run)
}

/** `dir` exists, is a directory, is owned by the current user, and grants no one else access. */
export async function privateDirectory(
  dir: string,
  run: Run = execute,
  platform: NodeJS.Platform = process.platform,
) {
  const stat = await lstat(dir)
  if (!stat.isDirectory()) throw new AccountError("Kilo account directory is not private")
  if (
    platform !== "win32" &&
    process.getuid &&
    (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)
  ) {
    throw new AccountError("Kilo account directory is not private")
  }
  await verify(dir, run, platform)
}

export async function ensurePrivateDirectory(
  dir: string,
  run: Run = execute,
  platform: NodeJS.Platform = process.platform,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if ((platform === "darwin" || platform === "win32") && !(await lstat(dir)).isDirectory())
    throw new AccountError("Kilo account directory is not private")
  // The ACL is tightened before anything is written inside it.
  await establish(dir, true, run, platform)
  await privateDirectory(dir, run, platform)
}

function recordPath(dir: string, env: string, handle: string) {
  return { root: join(dir, env + ".secrets"), file: join(dir, env + ".secrets", handle + ".json") }
}

async function privateFile(file: string, run: Run, platform: NodeJS.Platform) {
  if (platform === "win32" && !(await lstat(file)).isFile())
    throw new AccountError("Kilo account credential is not private")
  const fd = await open(file, constants.O_RDONLY | NOFOLLOW)
  try {
    const stat = await fd.stat()
    if (
      !stat.isFile() ||
      (platform !== "win32" && process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
    ) {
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
  const { root, file } = recordPath(dir, env, handle)
  return {
    async read(signal?: AbortSignal) {
      signal?.throwIfAborted()
      try {
        return await privateFile(file, run, platform)
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
        throw error
      }
    },
    async write(value: string, signal?: AbortSignal) {
      signal?.throwIfAborted()
      await ensurePrivateDirectory(root, run, platform)
      const temporary = join(root, handle + "." + randomUUID() + ".tmp")
      const fd = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NOFOLLOW, 0o600)
      let moved = false
      try {
        try {
          await establish(temporary, false, run, platform)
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
