import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { existsSync, realpathSync } from "node:fs"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"
import { hasStableCliSignature, loginKeychain, openMacKeychain, type MacPasswords } from "./custody/macos"
import { KiloBinary } from "../binary"
import { privateRecord } from "./file-store"
import { AccountError, type Environment } from "./uts"
import { windowsAcl } from "./windows-acl"

const SERVICE = "ai.kilo.cli.v2.uts"
const TIMEOUT_MS = 5_000
const MAX_REPLY_BYTES = 8_192
const objectPath = "(?:objectpath )?'\\/[A-Za-z0-9_/]*'"
const items = "(?:@ao )?\\[(" + objectPath + "(?:, " + objectPath + ")*)?\\]"
const searchReply = new RegExp("^\\(" + items + ", " + items + "\\)\\s*$")

type SecretService = { address: string; gdbus: string; secretTool: string | undefined }
let pinned: SecretService | undefined

function secretService(): SecretService | undefined {
  const env = process.env
  const runtimeBus = env.XDG_RUNTIME_DIR && isAbsolute(env.XDG_RUNTIME_DIR) ? join(env.XDG_RUNTIME_DIR, "bus") : undefined
  const address =
    env.DBUS_SESSION_BUS_ADDRESS ||
    (runtimeBus && existsSync(runtimeBus) ? `unix:path=${encodeURIComponent(runtimeBus)}` : undefined)
  if (!address) return
  if (!address.split(";").every((transport) => /^unix:(?:path|abstract)=/.test(transport)))
    throw new AccountError("Kilo needs a local session bus for the system credential store")
  const paths = (env.PATH ?? "/usr/bin:/bin").split(delimiter).filter(isAbsolute)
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
  if (!gdbus)
    throw new AccountError(
      "Kilo needs gdbus to check for the system credential store (for a new SSH/headless sign-in, set KILO_ACCOUNT_BACKEND=file)",
    )
  return { address, gdbus, secretTool: executable("secret-tool") }
}

async function probeSecretService() {
  const service = secretService()
  if (!service) return false
  const signal = AbortSignal.timeout(1_000)
  for (const method of ["ListNames", "ListActivatableNames"]) {
    let result: { code: number; out: string }
    try {
      result = await command(
        ["gdbus", "call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus",
          "--method", `org.freedesktop.DBus.${method}`], signal, undefined, service,
      )
    } catch (error) {
      if (signal.aborted) {
        throw new AccountError(
          "Kilo could not determine if the system credential store is available (for a new SSH/headless sign-in, set KILO_ACCOUNT_BACKEND=file)",
        )
      }
      throw error
    }
    const { code, out } = result
    if (code !== 0 || !/^\((?:@as )?\[(?:'[A-Za-z0-9_.:-]+'(?:, '[A-Za-z0-9_.:-]+')*)?\],\)\s*$/.test(out))
      throw new AccountError(
        "Kilo could not determine if the system credential store is available (for a new SSH/headless sign-in, set KILO_ACCOUNT_BACKEND=file)",
      )
    if (out.includes("'org.freedesktop.secrets'")) {
      if (!service.secretTool)
        throw new AccountError(
          "Kilo needs secret-tool for the system credential store (for a new SSH/headless sign-in, set KILO_ACCOUNT_BACKEND=file)",
        )
      pinned = service
      return true
    }
  }
  return false
}

async function command(args: string[], signal?: AbortSignal, input?: string, service = pinned ?? secretService()) {
  signal?.throwIfAborted()
  const executable = args[0] === "gdbus" ? service?.gdbus : service?.secretTool
  if (!service || !executable)
    throw new AccountError(
      `Kilo needs gdbus and secret-tool on its session bus; unlock or restore your keyring (to switch to file custody over SSH, run \`${KiloBinary} account logout\` from a session with the keyring available, then sign in with KILO_ACCOUNT_BACKEND=file)`,
    )
  let proc: Bun.Subprocess<"ignore", "pipe", "ignore">
  try {
    proc = Bun.spawn({
      cmd: [executable, ...args.slice(1)],
      cwd: "/",
      env: { DBUS_SESSION_BUS_ADDRESS: service.address },
      stdin: input === undefined ? "ignore" : Buffer.from(input),
      stdout: "pipe",
      stderr: "ignore",
    })
  } catch {
    throw new AccountError("Kilo needs gdbus and secret-tool for the system credential store")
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
      if (bytes > MAX_REPLY_BYTES) throw new AccountError("Invalid Kilo credential store response")
      out += decoder.decode(chunk, { stream: true })
    }
    const code = await proc.exited
    signal?.throwIfAborted()
    if (deadline.aborted)
      throw new AccountError(
        `Kilo credential store did not answer; unlock your keyring and retry (to switch to file custody over SSH, run \`${KiloBinary} account logout\` once the keyring is unlocked, then sign in with KILO_ACCOUNT_BACKEND=file)`,
      )
    return { code, out: out + decoder.decode() }
  } finally {
    // A command must stop before the caller releases the account lock, including on timeout and Ctrl-C.
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
    await proc.exited
    deadline.removeEventListener("abort", abort)
    signal?.removeEventListener("abort", abort)
  }
}

export function keyring(env: Environment, handle: string) {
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
        `Kilo needs an available system credential store; unlock your keyring and retry (to switch to file custody over SSH, run \`${KiloBinary} account logout\` once the keyring is available, then sign in with KILO_ACCOUNT_BACKEND=file)`,
      )
    const [, unlocked, locked] = match
    if (locked)
      throw new AccountError(
        `Kilo credential store is locked; unlock your keyring and retry (to switch to file custody over SSH, run \`${KiloBinary} account logout\` once the keyring is unlocked, then sign in with KILO_ACCOUNT_BACKEND=file)`,
      )
    if (unlocked?.includes(",")) throw new AccountError("Kilo credential store has multiple matching entries")
    return unlocked !== undefined
  }
  async function read(signal?: AbortSignal) {
    if (!(await search(signal))) return undefined
    const { code, out } = await command(["secret-tool", "lookup", ...attributes], signal)
    if (code === 0 && out) return out
    if (!(await search(signal))) return undefined
    throw new AccountError("Kilo could not read the credential; unlock your keyring and retry")
  }
  return {
    read,
    async write(value: string, signal?: AbortSignal) {
      await search(signal)
      const { code } = await command(["secret-tool", "store", "--label=Kilo CLI account", ...attributes], signal, value)
      if (code !== 0 || (await read(signal)) !== value) {
        throw new AccountError("Kilo could not save the credential; unlock your keyring and retry")
      }
    },
    async clear(signal?: AbortSignal) {
      if (!(await search(signal))) return false
      await command(["secret-tool", "clear", ...attributes], signal)
      if (await search(signal))
        throw new AccountError("Kilo could not remove the credential; unlock your keyring and retry")
      return true
    },
  }
}

export type Secret = {
  read(signal?: AbortSignal): Promise<string | undefined>
  write(value: string, signal?: AbortSignal): Promise<void>
  clear(signal?: AbortSignal): Promise<boolean>
}
/** A native store that keeps one small secret per account name. */
export type Secrets = (account: string) => Secret
export type Vault = (dir: string, env: Environment, handle: string) => Secret

const IV_BYTES = 12
const TAG_BYTES = 16

/**
 * Keeps one AES-256-GCM key per environment in the native store and every record as ciphertext in
 * `<dir>/vault/<env>-<handle>.enc`. Handles rotate on every account write, so storing records natively would add an
 * item (and, on macOS, a Keychain ACL decision) per write; this layer touches exactly one native item per environment.
 * Callers hold the account store lock, which serializes the first key creation across processes. `legacy` reads and
 * deletes the per-handle items of releases before the vault; it defaults to `secrets`.
 */
export function envelope(secrets: Secrets, legacy: Secrets = secrets): Vault {
  const keys = new Map<Environment, Buffer>()

  async function load(env: Environment, signal?: AbortSignal) {
    const cached = keys.get(env)
    if (cached) return cached
    const stored = await secrets(env + ":vault-key").read(signal)
    if (stored === undefined) return undefined
    const key = Buffer.from(stored, "base64url")
    if (key.length !== 32) throw new AccountError("Invalid Kilo account vault key")
    keys.set(env, key)
    return key
  }

  async function ensure(env: Environment, signal?: AbortSignal) {
    const existing = await load(env, signal)
    if (existing) return existing
    await secrets(env + ":vault-key").write(randomBytes(32).toString("base64url"), signal)
    const created = await load(env, signal)
    if (!created) throw new AccountError("Kilo could not save its account vault key; unlock your keychain and retry")
    return created
  }

  return (dir, env, handle) => {
    const record = privateRecord(join(dir, "vault"), env + "-" + handle, ".enc")
    const old = legacy(env + ":" + handle)
    const aad = Buffer.from(`kilo:v2:vault:${env}:${handle}`)

    async function write(value: string, signal?: AbortSignal) {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv("aes-256-gcm", await ensure(env, signal), iv).setAAD(aad)
      const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
      await record.write(Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url"), signal)
    }

    async function unseal(sealed: Buffer, signal?: AbortSignal) {
      const key = await load(env, signal)
      // Without its key the record is unrecoverable, the same as a missing record.
      if (!key) return undefined
      const plain = decrypt(key, sealed, aad)
      if (plain !== undefined) return plain
      // Another process can only have replaced a deleted vault key; reload it once before giving up.
      keys.delete(env)
      const fresh = await load(env, signal)
      const retried = fresh && !fresh.equals(key) ? decrypt(fresh, sealed, aad) : undefined
      if (retried === undefined) throw new AccountError("Kilo could not decrypt the account credential")
      return retried
    }

    return {
      async read(signal) {
        const sealed = await record.read(signal)
        if (sealed !== undefined) return unseal(Buffer.from(sealed, "base64url"), signal)
        // Records saved before the vault live in one native item per handle. Move one into the vault on first read and
        // delete the item once the sealed copy exists. A failed move keeps the item, so the next read repeats it, and
        // clearing the handle deletes it either way.
        const value = await old.read(signal)
        if (value !== undefined)
          await write(value, signal)
            .then(() => old.clear(signal))
            .catch(() => undefined)
        return value
      },
      write,
      async clear(signal) {
        const removed = await record.clear(signal)
        return (await old.clear(signal)) || removed
      },
    }
  }
}

function decrypt(key: Buffer, sealed: Buffer, aad: Buffer) {
  if (sealed.length < IV_BYTES + TAG_BYTES) return undefined
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, IV_BYTES))
    .setAAD(aad)
    .setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
  try {
    const plain = Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()])
    return new TextDecoder("utf-8", { fatal: true }).decode(plain)
  } catch {
    // GCM authentication failed: wrong key, another handle's record, or tampered bytes.
    return undefined
  }
}

let mac: MacPasswords | undefined
let stable: boolean | undefined
const vaults = new Map<"mac-keychain" | "windows-credential-manager", Vault>()

// Ad-hoc and unsigned builds get a new designated requirement per build, so no Keychain ACL survives an update.
function stableSignature() {
  if (stable !== undefined) return stable
  try {
    stable = hasStableCliSignature()
  } catch {
    // An unreadable code signature is not the Kilo Developer ID.
    stable = false
  }
  return stable
}

/**
 * Whether new records may stay in an established native custody. An unsigned macOS build cannot read Keychain without a
 * prompt after its next update, so its writes move to the file store; every other established custody is kept, so an
 * unavailable store never downgrades silently.
 */
export function retainsCustody(backend: "keyring" | "mac-keychain" | "windows-credential-manager") {
  return backend !== "mac-keychain" || process.platform !== "darwin" || stableSignature()
}

function macSecrets(): Secrets {
  const passwords = (mac ??= openMacKeychain(loginKeychain()).passwords(SERVICE))
  function guard<T>(run: () => T) {
    try {
      return run()
    } catch (cause) {
      throw new AccountError("Kilo could not use macOS Keychain without a prompt; unlock your keychain and retry", {
        cause,
      })
    }
  }
  return (account) => ({
    async read(signal) {
      signal?.throwIfAborted()
      return guard(() => passwords.read(account, 1, MAX_REPLY_BYTES))
    },
    async write(value, signal) {
      signal?.throwIfAborted()
      guard(() => passwords.add(account, value))
    },
    async clear(signal) {
      signal?.throwIfAborted()
      return guard(() => passwords.delete(account))
    },
  })
}

/**
 * A Keychain item read and deleted by the system `security` tool in a child process. The item's ACL trusts the build
 * that wrote it, so macOS can ask once per item; the prompt belongs to the child, and the server keeps answering while
 * it is open. Nothing new is written to Keychain this way.
 */
function securityTool(account: string): Secret {
  return {
    async read(signal) {
      const { code, out } = await security(["find-generic-password", "-s", SERVICE, "-a", account, "-w"], signal)
      if (code === ITEM_NOT_FOUND) return undefined
      if (code !== 0 || !out.endsWith("\n"))
        throw new AccountError("Kilo could not read its earlier macOS Keychain credential; allow access and retry")
      return out.slice(0, -1)
    },
    async write() {
      throw new AccountError("This Kilo build stores new credentials in its private file store")
    },
    async clear(signal) {
      const { code } = await security(["delete-generic-password", "-s", SERVICE, "-a", account], signal)
      if (code === ITEM_NOT_FOUND) return false
      if (code !== 0)
        throw new AccountError("Kilo could not remove its earlier macOS Keychain credential; allow access and retry")
      return true
    },
  }
}

// `security` exits with this status when no item matches.
const ITEM_NOT_FOUND = 44
// A person may need time to answer the Keychain prompt the child shows.
const PROMPT_MS = 120_000

async function security(args: string[], signal?: AbortSignal) {
  signal?.throwIfAborted()
  const proc = Bun.spawn({
    cmd: ["/usr/bin/security", ...args],
    cwd: "/",
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: PROMPT_MS,
    killSignal: "SIGKILL",
    ...(signal ? { signal } : {}),
  })
  const out = await new Response(proc.stdout).text()
  const code = await proc.exited
  signal?.throwIfAborted()
  if (out.length > MAX_REPLY_BYTES) throw new AccountError("Invalid Kilo credential store response")
  return { code, out }
}

export async function selectCustody(env: Environment) {
  if (process.platform === "darwin") return (await macUsable(env)) ? "mac-keychain" : "file"
  if (process.platform === "win32") return windowsAcl().hasVault() ? "windows-credential-manager" : "file"
  if (process.env.KILO_ACCOUNT_BACKEND === "file") return "file"
  return (await probeSecretService()) ? "keyring" : "file"
}

// Ad-hoc and unsigned builds cannot keep a Keychain ACL across updates, and a locked or untrusted Keychain would need a
// prompt. Both use the private file store instead of blocking the server on a modal.
async function macUsable(env: Environment) {
  if (!stableSignature()) return false
  // Async, so a Keychain that cannot even be opened also rejects into the file store.
  const probe = async () => macSecrets()(env + ":vault-key").read()
  return probe()
    .then(() => true)
    .catch(() => false)
}

export function nativeKeyring(
  backend: "mac-keychain" | "windows-credential-manager", dir: string, env: Environment, handle: string,
) {
  if (backend === "mac-keychain" && process.platform === "darwin") {
    // Pre-vault items were written by unsigned builds, whose Keychain ACL a signed build fails without a prompt, so
    // they are drained through `security`. An unsigned build reads the vault key that way too; it never writes to
    // Keychain, because `retainsCustody` sends its new records to the file store.
    const vault = vaults.get(backend) ?? envelope(stableSignature() ? macSecrets() : securityTool, securityTool)
    vaults.set(backend, vault)
    return vault(dir, env, handle)
  }
  if (backend === "windows-credential-manager" && process.platform === "win32") {
    const vault = vaults.get(backend) ?? envelope((account) => windowsAcl().credential(SERVICE + ":" + account))
    vaults.set(backend, vault)
    return vault(dir, env, handle)
  }
  throw new AccountError("The native credential store for this Kilo account is unavailable on this platform")
}
