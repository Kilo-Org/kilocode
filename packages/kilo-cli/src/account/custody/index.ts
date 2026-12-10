import { randomUUID } from "node:crypto"
import type { NativeBackend, PublicJwk } from "./types"

export type DeviceKeyRef = { readonly kind: "native"; readonly id: string }
export type DeviceKeys = {
  reserve(): DeviceKeyRef
  generate(ref: DeviceKeyRef): void
  publicJwk(ref: DeviceKeyRef): PublicJwk
  sign(ref: DeviceKeyRef, message: Uint8Array): Uint8Array
  delete(ref: DeviceKeyRef): void
}
export type RefreshVault = {
  read(handle: string): string | undefined
  write(handle: string, token: string): void
  delete(handle: string): void
}
export type Custody = { keys: DeviceKeys; vault: RefreshVault }
type Environment = "development" | "staging" | "production"

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const refresh = /^kilo_rt_[A-Za-z0-9_-]{65}$/

export function nativeDeviceKeyId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value)
}

export function custody(env: Environment, api: NativeBackend): Custody {
  if (env !== "development" && env !== "staging" && env !== "production") throw new Error("Invalid Kilo custody environment")
  function name(kind: "device" | "refresh", id: unknown) {
    if (!nativeDeviceKeyId(id)) throw new Error("Invalid Kilo custody reference")
    return "ai.kilo.cli.v2.uts." + env + "." + kind + "." + id
  }
  function key(ref: DeviceKeyRef) {
    if (ref?.kind !== "native") throw new Error("Invalid Kilo native device key reference")
    return name("device", ref.id)
  }
  return {
    keys: {
      reserve: () => ({ kind: "native", id: randomUUID() }),
      generate: (ref) => api.generate(key(ref)),
      publicJwk: (ref) => api.publicJwk(key(ref)),
      sign: (ref, message) => api.sign(key(ref), message),
      delete: (ref) => api.deleteKey(key(ref)),
    },
    vault: {
      read(handle) {
        const token = api.readRefresh(name("refresh", handle))
        if (token !== undefined && !refresh.test(token)) throw new Error("Invalid Kilo refresh token in native vault")
        return token
      },
      write(handle, token) {
        if (!refresh.test(token)) throw new Error("Invalid Kilo refresh token for native vault")
        api.writeRefresh(name("refresh", handle), token)
      },
      delete: (handle) => api.deleteRefresh(name("refresh", handle)),
    },
  }
}

export async function nativeCustody(env: Environment): Promise<Custody> {
  const platform = process.platform
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error("Kilo native custody requires macOS Keychain or Windows Credential Manager and CNG")
  }
  if (platform === "win32") {
    // Preserve the binding's safe diagnostic, including the Windows ARM64 runtime refusal.
    const windows = await import("./windows")
    return custody(env, windows.windowsBackend())
  }
  const backend = await import("./macos").then((mac) => mac.macBackend()).catch(() => {
    throw new Error("Kilo native custody is unavailable: macOS Keychain/SecKey")
  })
  return custody(env, backend)
}
