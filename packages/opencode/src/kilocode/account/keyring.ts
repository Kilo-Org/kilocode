import { systemNative, type NativeCredentials } from "./native"
import { AccountError, type Environment } from "./uts"

export type Keyring = NativeCredentials

const SERVICE = "ai.kilo.cli.uts"
const TIMEOUT_MS = 5_000
const MAX_REPLY_BYTES = 8_192
const objectPath = "(?:objectpath )?'\\/[A-Za-z0-9_/]*'"
const items = "(?:@ao )?\\[(" + objectPath + "(?:, " + objectPath + ")*)?\\]"
const searchReply = new RegExp("^\\(" + items + ", " + items + "\\)\\s*$")

async function command(args: string[], signal?: AbortSignal, input?: string) {
  signal?.throwIfAborted()
  let proc: ReturnType<typeof Bun.spawn<"ignore", "pipe", "ignore">>
  try {
    proc = Bun.spawn({
      cmd: args,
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
      throw new AccountError("Kilo needs an available system credential store; unlock your keyring and retry", "store_unavailable")
    const [, unlocked, locked] = match
    if (locked) throw new AccountError("Kilo credential store is locked; unlock your keyring and retry", "store_unavailable")
    if (unlocked?.includes(",")) throw new AccountError("Kilo credential store has multiple matching entries", "store_unavailable")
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
        throw new AccountError("Kilo could not remove the credential; unlock your keyring and retry", "store_unavailable")
      return true
    },
  }
}

// Linux keeps Secret Service; macOS and Windows keep the same record in their native key custody primitive.
export function keyring(env: Environment, handle: string): Keyring {
  return process.platform === "linux" ? keyringLinux(env, handle) : systemNative(env, handle)
}
