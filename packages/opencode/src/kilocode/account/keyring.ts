import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { link, lstat, open, rename, unlink } from "node:fs/promises"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { systemNative, type NativeCredentials } from "./native"
import { fileCredentials, privateDirectory } from "./file"
import { AccountError, type Environment } from "./uts"

export type Keyring = NativeCredentials

const SERVICE = "ai.kilo.cli.uts"
const TIMEOUT_MS = 5_000
const MAX_REPLY_BYTES = 8_192
const objectPath = "(?:objectpath )?'\\/[A-Za-z0-9_/]*'"
const items = "(?:@ao )?\\[(" + objectPath + "(?:, " + objectPath + ")*)?\\]"
const searchReply = new RegExp("^\\(" + items + ", " + items + "\\)\\s*$")

type SecretService = { address: string; gdbus: string; secretTool: string }
let pinned: SecretService | undefined

function secretService(): SecretService | undefined {
  const env = process.env
  const address =
    env.DBUS_SESSION_BUS_ADDRESS ||
    (env.XDG_RUNTIME_DIR && isAbsolute(env.XDG_RUNTIME_DIR)
      ? `unix:path=${encodeURIComponent(join(env.XDG_RUNTIME_DIR, "bus"))}`
      : undefined)
  if (!address || !address.split(";").every((transport) => /^unix:(?:path|abstract)=/.test(transport))) return
  const paths = (env.PATH ?? "/usr/bin:/bin").split(delimiter).filter(isAbsolute)
  if (paths.length === 0) return
  const workspace = process.cwd()
  const executable = (name: string) => {
    for (const dir of paths) {
      const found = Bun.which(name, { PATH: dir })
      if (!found) continue
      const file = realpathSync(found)
      const within = relative(workspace, file)
      if (workspace === sep || within === ".." || within.startsWith(`..${sep}`)) return file
    }
  }
  const gdbus = executable("gdbus")
  const secretTool = executable("secret-tool")
  if (gdbus && secretTool) return { address, gdbus, secretTool }
}

export async function probeSecretService(): Promise<boolean> {
  try {
    const service = secretService()
    if (!service) return false
    const { code, out } = await command(
      [
        "gdbus",
        "call",
        "--session",
        "--dest",
        "org.freedesktop.secrets",
        "--object-path",
        "/org/freedesktop/secrets",
        "--method",
        "org.freedesktop.Secret.Service.ReadAlias",
        "default",
      ],
      AbortSignal.timeout(1_000),
      undefined,
      service,
    )
    if (code !== 0 || !/^\((?:objectpath )?'\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*',\)\s*$/.test(out)) return false
    pinned = service
    return true
  } catch {
    return false
  }
}

async function command(args: string[], signal?: AbortSignal, input?: string, service = pinned ?? secretService()) {
  signal?.throwIfAborted()
  if (!service) throw new AccountError("Kilo needs gdbus and secret-tool on its session bus", "store_unavailable")
  let proc: Bun.Subprocess<"ignore", "pipe", "ignore">
  try {
    proc = Bun.spawn({
      cmd: [args[0] === "gdbus" ? service.gdbus : service.secretTool, ...args.slice(1)],
      cwd: "/",
      env: { DBUS_SESSION_BUS_ADDRESS: service.address },
      stdin: input === undefined ? "ignore" : Buffer.from(input),
      stdout: "pipe",
      stderr: "ignore",
    })
  } catch {
    throw new AccountError("Kilo needs gdbus and secret-tool for the system credential store", "store_unavailable")
  }
  const abort = () => proc.kill("SIGKILL")
  const deadline = AbortSignal.timeout(TIMEOUT_MS)
  deadline.addEventListener("abort", abort, { once: true })
  signal?.addEventListener("abort", abort, { once: true })
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let bytes = 0
    let out = ""
    for await (const chunk of proc.stdout) {
      bytes += chunk.byteLength
      if (bytes > MAX_REPLY_BYTES) throw new AccountError("Invalid Kilo credential store response", "store_unavailable")
      out += decoder.decode(chunk, { stream: true })
    }
    const code = await proc.exited
    signal?.throwIfAborted()
    if (deadline.aborted)
      throw new AccountError("Kilo credential store did not answer; unlock your keyring and retry", "store_unavailable")
    return { code, out: out + decoder.decode() }
  } finally {
    // A command must stop before the caller releases the account lock, including on timeout and Ctrl-C.
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
    await proc.exited
    deadline.removeEventListener("abort", abort)
    signal?.removeEventListener("abort", abort)
  }
}

function keyringLinux(env: Environment, handle: string): Keyring {
  const name = env + ":" + handle
  const attributes = ["service", SERVICE, "account", name]
  async function search(signal?: AbortSignal) {
    const { code, out } = await command(
      [
        "gdbus",
        "call",
        "--session",
        "--dest",
        "org.freedesktop.secrets",
        "--object-path",
        "/org/freedesktop/secrets",
        "--method",
        "org.freedesktop.Secret.Service.SearchItems",
        "{'service': '" + SERVICE + "', 'account': '" + name + "'}",
      ],
      signal,
    )
    const match = code === 0 ? searchReply.exec(out) : null
    if (!match)
      throw new AccountError(
        "Kilo needs an available system credential store; unlock your keyring and retry",
        "store_unavailable",
      )
    const [, unlocked, locked] = match
    if (locked)
      throw new AccountError("Kilo credential store is locked; unlock your keyring and retry", "store_unavailable")
    if (unlocked?.includes(","))
      throw new AccountError("Kilo credential store has multiple matching entries", "store_unavailable")
    return unlocked !== undefined
  }
  async function read(signal?: AbortSignal) {
    if (!(await search(signal))) return undefined
    const { code, out } = await command(["secret-tool", "lookup", ...attributes], signal)
    if (code === 0 && out) return out
    if (!(await search(signal))) return undefined
    throw new AccountError("Kilo could not read the credential; unlock your keyring and retry", "store_unavailable")
  }
  return {
    read,
    async write(value: string, signal?: AbortSignal) {
      await search(signal)
      const { code } = await command(["secret-tool", "store", "--label=Kilo CLI account", ...attributes], signal, value)
      if (code !== 0 || (await read(signal)) !== value) {
        throw new AccountError("Kilo could not save the credential; unlock your keyring and retry", "store_unavailable")
      }
    },
    async clear(signal?: AbortSignal) {
      if (!(await search(signal))) return false
      await command(["secret-tool", "clear", ...attributes], signal)
      if (await search(signal))
        throw new AccountError(
          "Kilo could not remove the credential; unlock your keyring and retry",
          "store_unavailable",
        )
      return true
    },
  }
}

export type KeyringFactory = (env: Environment, handle: string) => Keyring
export type AccountBackend = "native" | "file"

// Linux keeps Secret Service; macOS and Windows keep the same record in their native key custody primitive.
export function keyring(env: Environment, handle: string): Keyring {
  return process.platform === "linux" ? keyringLinux(env, handle) : systemNative(env, handle)
}

function nativeFactory(): KeyringFactory {
  return process.platform === "linux" ? keyringLinux : systemNative
}

const VAULT_KEY = "vault-key"
const SEALED = "v1."
// Records are under 2.5 KB; the sealed file adds its IV, tag, and base64url framing.
const MAX_SEALED_BYTES = 8 * 1024
// One key per native store and environment, kept for the process so active sessions make no repeat native calls.
const vaultKeys = new WeakMap<KeyringFactory, Map<Environment, Buffer>>()
// Lookups in flight per native store, so concurrent callers in one process share one native read and one lock.
const loadingKeys = new WeakMap<KeyringFactory, Map<string, Promise<Buffer | undefined>>>()
// A key write takes well under a second; a lock older than this was left by a process that stopped.
const STALE_LOCK_MS = 30_000
const LOCK_WAIT_MS = 10_000

// A record no key can open is as unusable as a missing one, so logout recovers the account instead of failing.
function vaultError() {
  return new AccountError(
    "The saved Kilo credential cannot be opened; run account logout to recover the account, then sign in again",
    "store_inconsistent",
  )
}

const same = (a: { dev: number; ino: number }, b: { dev: number; ino: number }) => a.dev === b.dev && a.ino === b.ino

/**
 * Moves a lock left by a stopped process aside. A rename moves exactly one file, so if another process replaced the
 * stale lock with a live one in between, that live lock is linked back (link never overwrites) before removal.
 */
async function breakStaleLock(path: string, stale: { dev: number; ino: number }) {
  const aside = path + ".stale." + randomUUID()
  if (!(await rename(path, aside).then(() => true, () => false))) return
  const moved = await lstat(aside).catch(() => undefined)
  if (moved && !same(moved, stale)) await link(aside, path).catch(() => undefined)
  await unlink(aside).catch(() => undefined)
}

/** Holds `<vault>/.key.lock` so only one process creates the vault key; native writes may overwrite each other. */
async function keyLock(vault: string) {
  await privateDirectory(vault)
  const path = join(vault, ".key.lock")
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    if (Date.now() > deadline)
      throw new AccountError("Another Kilo process is creating the account vault key", "account_busy")
    try {
      // "wx" is O_CREAT | O_EXCL, which never follows a symlink at the lock path.
      const fd = await open(path, "wx", 0o600)
      const owned = await fd.stat().finally(() => fd.close())
      return {
        async owned() {
          const current = await lstat(path).catch(() => undefined)
          return Boolean(current && same(current, owned))
        },
        // Only this process's own lock file is removed, never one another process created after it.
        async release() {
          const current = await lstat(path).catch(() => undefined)
          if (current && same(current, owned)) await unlink(path).catch(() => undefined)
        },
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
      const held = await lstat(path).catch(() => undefined)
      if (held && Date.now() - held.mtimeMs > STALE_LOCK_MS) await breakStaleLock(path, held)
      else await sleep(50)
    }
  }
}

function seal(value: string, key: Buffer, aad: Buffer) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(aad)
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
  return SEALED + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")
}

function unseal(sealed: string, key: Buffer, aad: Buffer) {
  if (!sealed.startsWith(SEALED)) throw vaultError()
  const bytes = Buffer.from(sealed.slice(SEALED.length), "base64url")
  if (bytes.length < 28) throw vaultError()
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12)).setAAD(aad)
    decipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8")
  } catch {
    throw vaultError()
  }
}

/**
 * Envelope custody over a native credential store. One fixed AES-256-GCM key per environment rests in the native
 * store under the `vault-key` handle and is never replaced; each record rests sealed in `<dir>/vault/<env>-<handle>.enc`.
 * Handle rotation, sign-in, and organization changes then write only owner-only files, so the OS approves one item
 * once. A record written before the vault existed is read from its native item once and sealed beside it; clearing
 * a handle removes both.
 */
export function envelopeKeyring(dir: string, native: KeyringFactory): KeyringFactory {
  const vault = join(dir, "vault")
  const files = fileCredentials(vault, { name: (env, handle) => `${env}-${handle}.enc`, max: MAX_SEALED_BYTES })
  const cache = vaultKeys.get(native) ?? new Map<Environment, Buffer>()
  vaultKeys.set(native, cache)
  const loading = loadingKeys.get(native) ?? new Map<string, Promise<Buffer | undefined>>()
  loadingKeys.set(native, loading)

  async function createKey(env: Environment) {
    const item = native(env, VAULT_KEY)
    const lock = await keyLock(vault)
    try {
      // Another process may have created the key while this one waited for the lock.
      const stored = await item.read()
      if (stored !== undefined) return stored
      // Verify the lock was not stolen while waiting on the native read before writing a new key.
      if (!(await lock.owned()))
        throw new AccountError("Another Kilo process is creating the account vault key", "account_busy")
      const created = randomBytes(32).toString("base64url")
      await item.write(created)
      return created
    } finally {
      await lock.release()
    }
  }

  async function loadKey(env: Environment, create: boolean) {
    const encoded = (await native(env, VAULT_KEY).read()) ?? (create ? await createKey(env) : undefined)
    if (encoded === undefined) return undefined
    const key = Buffer.from(encoded, "base64url")
    if (key.length !== 32) throw new AccountError("Kilo account vault key is invalid", "store_unavailable")
    cache.set(env, key)
    return key
  }

  async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise
    signal.throwIfAborted()
    const gate = Promise.withResolvers<T>()
    const onAbort = () => gate.reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(gate.resolve, gate.reject)
    return gate.promise.finally(() => signal.removeEventListener("abort", onAbort))
  }

  async function vaultKey(env: Environment, create: boolean, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const known = cache.get(env)
    if (known) return known
    // A read joins any in-flight create for the same env so mixed concurrent callers share one lookup.
    const createSlot = env + ":create"
    const existing = create ? loading.get(createSlot) : (loading.get(createSlot) ?? loading.get(env))
    const slot = create ? createSlot : env
    const pending = existing ?? loadKey(env, create).finally(() => loading.delete(slot))
    if (!existing) loading.set(slot, pending)
    const key = await raceAbort(pending, signal)
    signal?.throwIfAborted()
    return key
  }

  async function store(env: Environment, handle: string, value: string, aad: Buffer, signal?: AbortSignal) {
    const key = await vaultKey(env, true, signal)
    if (!key) throw vaultError()
    await privateDirectory(vault)
    await files(env, handle).write(seal(value, key, aad), signal)
  }

  return (env, handle) => {
    const aad = Buffer.from(`kilo:v1:vault:${env}:${handle}`)
    return {
      async read(signal) {
        const sealed = await files(env, handle).read(signal)
        if (sealed === undefined) {
          const legacy = await native(env, handle).read(signal)
          // Sealing only spares later native reads; if it fails, the native item keeps serving this handle.
          if (legacy !== undefined)
            await store(env, handle, legacy, aad, signal).catch((error: unknown) => {
              if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error
            })
          return legacy
        }
        // Without its key a sealed record can never be opened again, so it reads as missing.
        const key = await vaultKey(env, false, signal)
        if (!key) return undefined
        try {
          return unseal(sealed, key, aad)
        } catch (error) {
          // Another process may have replaced a lost key; read it again once before refusing the record.
          cache.delete(env)
          const fresh = await vaultKey(env, false, signal)
          if (!fresh || fresh.equals(key)) throw error
          return unseal(sealed, fresh, aad)
        }
      },
      write: (value, signal) => store(env, handle, value, aad, signal),
      async clear(signal) {
        const removed = await files(env, handle).clear(signal)
        return (await native(env, handle).clear(signal)) || removed
      },
    }
  }
}

/**
 * Resolves the custody backend with the saved handle. A persisted backend is always resolved exactly, so a
 * temporarily unavailable keyring cannot look like a missing record or a reason to clear a live native pointer.
 */
export async function keyringFor(
  dir: string,
  saved?: AccountBackend | null,
): Promise<{ name: AccountBackend; factory: KeyringFactory }> {
  const fallback = { name: "file" as const, factory: fileCredentials(dir) }
  if (saved === "file") return fallback
  const native = {
    name: "native" as const,
    factory: combined(envelopeKeyring(dir, nativeFactory()), fileCredentials(dir)),
  }
  if (saved === "native") return native
  if (process.platform === "linux") return (await probeSecretService()) ? native : fallback
  try {
    await systemNative.probe()
  } catch {
    return fallback
  }
  return native
}

function combined(primary: KeyringFactory, secondary: KeyringFactory): KeyringFactory {
  return (env, handle) => {
    let first: Keyring | undefined
    let second: Keyring | undefined
    const native = () => (first ??= primary(env, handle))
    const file = () => (second ??= secondary(env, handle))
    return {
      async read(signal) {
        const value = await native().read(signal)
        return value === undefined ? file().read(signal) : value
      },
      write: (value, signal) => native().write(value, signal),
      async clear(signal) {
        const removed = await file().clear(signal)
        try {
          return (await native().clear(signal)) || removed
        } catch (error) {
          if (removed) return true
          throw error
        }
      },
    }
  }
}
