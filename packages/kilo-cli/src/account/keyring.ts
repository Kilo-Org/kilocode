import { dlopen, ptr, toArrayBuffer } from "bun:ffi"
import { existsSync, realpathSync } from "node:fs"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"
import { AccountError, type Environment } from "./uts"
import { windowsAcl } from "./windows-acl"

const SERVICE = "ai.kilo.cli.uts"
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
  if (!gdbus) throw new AccountError("Kilo needs gdbus to check for the system credential store")
  return { address, gdbus, secretTool: executable("secret-tool") }
}

async function probeSecretService() {
  const service = secretService()
  if (!service) return false
  const signal = AbortSignal.timeout(1_000)
  for (const method of ["ListNames", "ListActivatableNames"]) {
    const { code, out } = await command(
      ["gdbus", "call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus",
        "--method", `org.freedesktop.DBus.${method}`], signal, undefined, service,
    )
    if (code !== 0 || !/^\((?:@as )?\[(?:'[A-Za-z0-9_.:-]+'(?:, '[A-Za-z0-9_.:-]+')*)?\],\)\s*$/.test(out))
      throw new AccountError("Kilo could not determine if the system credential store is available")
    if (out.includes("'org.freedesktop.secrets'")) {
      if (!service.secretTool) throw new AccountError("Kilo needs secret-tool for the system credential store")
      pinned = service
      return true
    }
  }
  return false
}

async function command(args: string[], signal?: AbortSignal, input?: string, service = pinned ?? secretService()) {
  signal?.throwIfAborted()
  const executable = args[0] === "gdbus" ? service?.gdbus : service?.secretTool
  if (!service || !executable) throw new AccountError("Kilo needs gdbus and secret-tool on its session bus")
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
    if (deadline.aborted) throw new AccountError("Kilo credential store did not answer; unlock your keyring and retry")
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
    if (!match) throw new AccountError("Kilo needs an available system credential store; unlock your keyring and retry")
    const [, unlocked, locked] = match
    if (locked) throw new AccountError("Kilo credential store is locked; unlock your keyring and retry")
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

const ITEM_NOT_FOUND = -25300
const INVALID_ITEM_REFERENCE = -25304
const KEYCHAIN_UNLOCKED = 1
type MacReference = {
  get(): Uint8Array | null | undefined
  set(reference: Uint8Array | null): void
}

type MacKeychain = {
  withDefault<T>(fn: (chain: bigint) => T): T | undefined
  credential(name: string, location: MacReference): {
    read(signal?: AbortSignal): Promise<string | undefined>
    write(value: string, signal?: AbortSignal): Promise<void>
    clear(signal?: AbortSignal, issuerRevoked?: boolean): Promise<boolean>
  }
}
let mac: MacKeychain | undefined

function macKeychain(): MacKeychain {
  if (mac) return mac
  const { symbols: api } = dlopen("/System/Library/Frameworks/Security.framework/Versions/A/Security", {
    SecKeychainCopyDefault: { args: ["ptr"], returns: "i32" },
    SecKeychainFindGenericPassword: { args: ["ptr", "u32", "ptr", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    SecKeychainAddGenericPassword: { args: ["ptr", "u32", "ptr", "u32", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    SecKeychainItemCreatePersistentReference: { args: ["ptr", "ptr"], returns: "i32" },
    SecKeychainItemCopyFromPersistentReference: { args: ["ptr", "ptr"], returns: "i32" },
    SecKeychainItemCopyContent: { args: ["ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    SecKeychainItemCopyKeychain: { args: ["ptr", "ptr"], returns: "i32" },
    SecKeychainGetStatus: { args: ["ptr", "ptr"], returns: "i32" },
    SecKeychainItemFreeContent: { args: ["ptr", "ptr"], returns: "i32" },
    SecKeychainItemDelete: { args: ["ptr"], returns: "i32" },
  })
  const { symbols: cf } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation", {
    CFDataCreate: { args: ["ptr", "ptr", "i64"], returns: "ptr" },
    CFDataGetLength: { args: ["ptr"], returns: "i64" },
    CFDataGetBytePtr: { args: ["ptr"], returns: "ptr" },
    CFRelease: { args: ["ptr"], returns: "void" },
  })
  const service = Buffer.from(SERVICE)
  const unavailable = () => new AccountError("Kilo could not access macOS Keychain; unlock your keychain and retry")

  function withDefault<T>(fn: (chain: bigint) => T) {
    const result = Buffer.alloc(8)
    const status = api.SecKeychainCopyDefault(ptr(result))
    if (status === -25307) return undefined // errSecNoDefaultKeychain
    if (status !== 0) throw unavailable()
    const chain = result.readBigUInt64LE()
    try {
      return fn(chain)
    } finally {
      cf.CFRelease(chain)
    }
  }

  function persistentReference(item: bigint) {
    const result = Buffer.alloc(8)
    if (api.SecKeychainItemCreatePersistentReference(item, ptr(result)) !== 0) throw unavailable()
    const reference = result.readBigUInt64LE()
    try {
      const size = Number(cf.CFDataGetLength(reference))
      const data = cf.CFDataGetBytePtr(reference)
      if (!data || size <= 0 || size > MAX_REPLY_BYTES) throw unavailable()
      return Uint8Array.from(new Uint8Array(toArrayBuffer(data, 0, size)))
    } finally {
      cf.CFRelease(reference)
    }
  }

  function read(item: bigint) {
    const result = Buffer.alloc(16)
    if (api.SecKeychainItemCopyContent(item, null, null, ptr(result), ptr(result, 8)) !== 0) throw unavailable()
    const data = result.readBigUInt64LE(8)
    try {
      const size = result.readUInt32LE()
      if (!size || size > MAX_REPLY_BYTES || !data) throw new AccountError("Invalid macOS Keychain record")
      return new TextDecoder("utf-8", { fatal: true }).decode(toArrayBuffer(data, 0, size))
    } finally {
      api.SecKeychainItemFreeContent(null, data)
    }
  }

  return (mac = {
    withDefault,
    credential(name, location) {
      const account = Buffer.from(name)

      function resolve(reference: Uint8Array | undefined): bigint
      function resolve(reference: Uint8Array, allowMissing: true): bigint | undefined
      function resolve(reference: Uint8Array | undefined, allowMissing?: true) {
        const result = Buffer.alloc(8)
        if (!reference) {
          // Upgrade a previously unbound handle by searching the user's Keychains, not just today's default.
          const status = api.SecKeychainFindGenericPassword(null, service.length, ptr(service), account.length,
            ptr(account), null, null, ptr(result))
          if (status === ITEM_NOT_FOUND)
            throw new AccountError("Kilo could not locate its credential; make the original macOS Keychain available and retry")
          if (status !== 0) throw unavailable()
          const item = result.readBigUInt64LE()
          try {
            location.set(persistentReference(item))
            return item
          } catch (error) {
            cf.CFRelease(item)
            throw error
          }
        }
        if (!reference.byteLength || reference.byteLength > MAX_REPLY_BYTES) throw unavailable()
        const data = cf.CFDataCreate(null, ptr(reference), reference.byteLength)
        if (!data) throw unavailable()
        try {
          const status = api.SecKeychainItemCopyFromPersistentReference(data, ptr(result))
          if (allowMissing && status === ITEM_NOT_FOUND) return undefined
          if (status !== 0) throw unavailable()
          return result.readBigUInt64LE()
        } finally {
          cf.CFRelease(data)
        }
      }

      function missingFromKeychain(item: bigint) {
        const result = Buffer.alloc(8)
        if (api.SecKeychainItemCopyKeychain(item, ptr(result)) !== 0) return false
        const chain = result.readBigUInt64LE()
        try {
          if (api.SecKeychainGetStatus(chain, ptr(result)) !== 0 || !(result.readUInt32LE() & KEYCHAIN_UNLOCKED))
            return false
          return api.SecKeychainFindGenericPassword(
            chain, service.length, ptr(service), account.length, ptr(account), null, null, null,
          ) === ITEM_NOT_FOUND
        } finally {
          cf.CFRelease(chain)
        }
      }

      return {
        async read(signal) {
          signal?.throwIfAborted()
          const reference = location.get()
          if (reference === null) return undefined
          const item = resolve(reference)
          try {
            return read(item)
          } finally {
            cf.CFRelease(item)
          }
        },
        async write(value, signal) {
          signal?.throwIfAborted()
          if (!withDefault((chain) => {
            const data = Buffer.from(value)
            const result = Buffer.alloc(8)
            if (api.SecKeychainAddGenericPassword(chain, service.length, ptr(service), account.length,
              ptr(account), data.length, ptr(data), ptr(result)) !== 0) throw unavailable()
            const item = result.readBigUInt64LE()
            let reference: Uint8Array
            try {
              reference = persistentReference(item)
              location.set(reference)
            } finally {
              cf.CFRelease(item)
            }
            const saved = resolve(reference)
            try {
              return read(saved) === value
            } finally {
              cf.CFRelease(saved)
            }
          })) throw unavailable()
        },
        async clear(signal, issuerRevoked) {
          signal?.throwIfAborted()
          const reference = location.get()
          if (reference === null) return true
          const allowMissing = issuerRevoked && reference !== undefined
          const item = allowMissing ? resolve(reference, true) : resolve(reference)
          if (item === undefined) return true
          try {
            const status = api.SecKeychainItemDelete(item)
            // Legacy Keychain can resolve a deleted item's reference but reject it when deletion looks up the row.
            if (status !== 0 && (!allowMissing ||
              (status !== ITEM_NOT_FOUND && (status !== INVALID_ITEM_REFERENCE || !missingFromKeychain(item))))) {
              throw unavailable()
            }
            location.set(null)
            return true
          } finally {
            cf.CFRelease(item)
          }
        },
      }
    },
  })
}

export async function selectCustody() {
  if (process.platform === "darwin") return macKeychain().withDefault(() => true) ? "mac-keychain" : "file"
  if (process.platform === "win32") return windowsAcl().hasVault() ? "windows-credential-manager" : "file"
  return (await probeSecretService()) ? "keyring" : "file"
}

export function nativeKeyring(
  backend: "mac-keychain" | "windows-credential-manager", env: Environment, handle: string, location: MacReference,
) {
  if (backend === "mac-keychain" && process.platform === "darwin")
    return macKeychain().credential(env + ":" + handle, location)
  if (backend === "windows-credential-manager" && process.platform === "win32")
    return windowsAcl().credential(SERVICE + ":" + env + ":" + handle)
  throw new AccountError("The native credential store for this Kilo account is unavailable on this platform")
}
