import { realpathSync } from "node:fs"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"
import { systemNative, type NativeCredentials } from "./native"
import { fileCredentials } from "./file"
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
  const native = { name: "native" as const, factory: combined(nativeFactory(), fileCredentials(dir)) }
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
