import { CredentialFacilityAbsent, type NativeBackend } from "./custody/types"
import { windowsBackend } from "./custody/windows"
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
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof CredentialFacilityAbsent) {
        throw new AccountError(error.message, "store_prerequisite_absent")
      }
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
  function credentials(env: Environment, handle: string): NativeCredentials {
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
  return Object.assign(credentials, { probe: open })
}

export function loadMacAccountBackend(signed: () => boolean, backend: () => NativeBackend) {
  if (!signed()) {
    throw new CredentialFacilityAbsent("Kilo managed sign-in requires a CLI signed with Kilo's Developer ID")
  }
  return backend()
}

async function loadSystem(): Promise<NativeBackend> {
  let backend: NativeBackend
  if (process.platform === "darwin") {
    // Only macOS loads the Security framework and its FFI bindings.
    const mac = await import("./custody/macos")
    backend = loadMacAccountBackend(mac.hasStableCliSignature, mac.macBackend)
  } else if (process.platform === "win32") {
    backend = windowsBackend()
  } else {
    throw new CredentialFacilityAbsent("Kilo managed sign-in requires a supported system credential store")
  }
  // This name is outside the account-handle namespace. The read proves facility presence without modifying it.
  backend.readRefresh(PREFIX + ".prerequisite")
  return backend
}

export const systemNative = nativeCredentials(loadSystem)

export async function probeNativeAccountStore(): Promise<void> {
  await systemNative.probe()
}
