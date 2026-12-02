import type { NativeBackend } from "./custody/types"
import { AccountError, type Environment } from "./uts"

const PREFIX = "ai.kilo.cli.uts"
// Windows Credential Manager caps a generic credential at 2560 bytes. The account record is far smaller.
const MAX_VALUE_BYTES = 2_560

export type NativeCredentials = {
  read: (signal?: AbortSignal) => Promise<string | undefined>
  write: (value: string, signal?: AbortSignal) => Promise<void>
  clear: (signal?: AbortSignal) => Promise<boolean>
}

type Load = () => NativeBackend | Promise<NativeBackend>

function unavailable() {
  return new AccountError("Kilo system credential store is unavailable; unlock it and retry", "store_unavailable")
}

// Both native custody backends keep a generic credential per handle: macOS in the login Keychain and Windows in
// Credential Manager. The account store uses the same primitive as its vault, so the platform decides where bytes rest.
export function nativeCredentials(load: Load) {
  let backend: NativeBackend | undefined
  async function open(signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (backend) return backend
    try {
      backend = await load()
      return backend
    } catch {
      signal?.throwIfAborted()
      throw unavailable()
    }
  }
  function invoke<T>(signal: AbortSignal | undefined, operation: () => T): T {
    signal?.throwIfAborted()
    try {
      return operation()
    } catch (error) {
      if (error instanceof AccountError) throw error
      throw unavailable()
    } finally {
      signal?.throwIfAborted()
    }
  }
  return (env: Environment, handle: string): NativeCredentials => {
    const name = PREFIX + "." + env + ".account." + handle
    return {
      async read(signal) {
        const store = await open(signal)
        return invoke(signal, () => store.readRefresh(name))
      },
      async write(value, signal) {
        signal?.throwIfAborted()
        if (!value.isWellFormed() || Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) {
          throw new AccountError("Kilo account credential is too large for the system credential store", "store_unavailable")
        }
        const store = await open(signal)
        // A timed-out native call can still land, so success is only reported after reading the value back.
        invoke(signal, () => store.writeRefresh(name, value))
        if (invoke(signal, () => store.readRefresh(name)) !== value) {
          throw new AccountError("Kilo could not verify the saved credential", "store_unavailable")
        }
      },
      async clear(signal) {
        const store = await open(signal)
        if (invoke(signal, () => store.readRefresh(name)) === undefined) return false
        invoke(signal, () => store.deleteRefresh(name))
        if (invoke(signal, () => store.readRefresh(name)) !== undefined) {
          throw new AccountError("Kilo could not remove the credential", "store_unavailable")
        }
        return true
      },
    }
  }
}

function loadSystem(): NativeBackend | Promise<NativeBackend> {
  if (process.platform === "darwin") {
    return import("./custody/macos").then((module) => module.macBackend())
  }
  if (process.platform === "win32") {
    return import("./custody/windows").then((module) => module.windowsBackend())
  }
  throw unavailable()
}

export const systemNative = nativeCredentials(loadSystem)
