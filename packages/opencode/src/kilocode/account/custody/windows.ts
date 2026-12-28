// Windows custody is scoped to the Windows user, not the application. Other processes running as
// that user can read or change the generic refresh credentials and use the non-exportable CNG key
// to sign. The named mutex coordinates cooperating Kilo mutations; it does not enforce access control.

import { createHash } from "node:crypto"
import { win32 } from "node:path"
import type * as FFI from "bun:ffi"
import { CredentialFacilityAbsent, publicJwk, type NativeBackend } from "./types"

const CNG = {
  NCryptOpenStorageProvider: { args: ["ptr", "ptr", "u32"], returns: "i32" },
  NCryptCreatePersistedKey: { args: ["u64", "ptr", "ptr", "ptr", "u32", "u32"], returns: "i32" },
  NCryptSetProperty: { args: ["u64", "ptr", "ptr", "u32", "u32"], returns: "i32" },
  NCryptGetProperty: { args: ["u64", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
  NCryptFinalizeKey: { args: ["u64", "u32"], returns: "i32" },
  NCryptOpenKey: { args: ["u64", "ptr", "ptr", "u32", "u32"], returns: "i32" },
  NCryptExportKey: { args: ["u64", "u64", "ptr", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
  NCryptSignHash: { args: ["u64", "ptr", "ptr", "u32", "ptr", "u32", "ptr", "u32"], returns: "i32" },
  NCryptDeleteKey: { args: ["u64", "u32"], returns: "i32" },
  NCryptFreeObject: { args: ["u64"], returns: "i32" },
} as const satisfies FFI.Symbols

const CRED = {
  CredReadW: { args: ["ptr", "u32", "u32", "ptr"], returns: "i32" },
  CredWriteW: { args: ["ptr", "u32"], returns: "i32" },
  CredDeleteW: { args: ["ptr", "u32", "u32"], returns: "i32" },
  CredFree: { args: ["ptr"], returns: "void" },
} as const satisfies FFI.Symbols

const MUTEX = {
  CreateMutexExW: { args: ["ptr", "ptr", "u32", "u32"], returns: "u64" },
  WaitForSingleObject: { args: ["u64", "u32"], returns: "u32" },
  ReleaseMutex: { args: ["u64"], returns: "i32" },
  CloseHandle: { args: ["u64"], returns: "i32" },
} as const satisfies FFI.Symbols

type Calls<T extends FFI.Symbols> = {
  [K in keyof T]: (...args: Parameters<FFI.Library<T>["symbols"][K]>) => ReturnType<FFI.Library<T>["symbols"][K]>
}
export type WindowsBindings = {
  cng: Calls<typeof CNG>
  cred: Calls<typeof CRED>
  mutex: Calls<typeof MUTEX>
  error: () => number
  ptr: (buf: Uint8Array) => number
  view: (ptr: bigint, size: number) => Uint8Array
}

const SILENT = 0x40 // NCRYPT_SILENT_FLAG
const PERSIST = 0x80000000 // NCRYPT_PERSIST_FLAG
const SIGNING = 0x02 // NCRYPT_ALLOW_SIGNING_FLAG
const ECC_PUBLIC_P256 = 0x31534345 // BCRYPT_ECDSA_PUBLIC_P256_MAGIC
const NOT_FOUND = 1168 // ERROR_NOT_FOUND
const GENERIC = 1 // CRED_TYPE_GENERIC
const LOCAL = 2 // CRED_PERSIST_LOCAL_MACHINE
const BLOB_LIMIT = 5 * 512 // CRED_MAX_CREDENTIAL_BLOB_SIZE
const SYNCHRONIZE = 0x00100000
const WAIT_OBJECT_0 = 0
const WAIT_ABANDONED = 0x80
const WAIT_TIMEOUT = 0x102
const WAIT_FAILED = 0xffffffff
const MUTEX_TIMEOUT_MS = 5_000
const MUTEX_DOMAIN = "ai.kilo.cli.uts.windows.custody-mutex"

// CREDENTIALW (wincred.h), 64-bit Windows layout. Unused fields and padding stay zero.
const RECORD = { size: 80, type: 4, target: 8, length: 32, blob: 40, persist: 48 }

function wide(text: string) {
  return Buffer.from(`${text}\0`, "utf16le")
}

const PROVIDER = wide("Microsoft Software Key Storage Provider")
const ALGORITHM = wide("ECDSA_P256")
const ALGORITHM_NAME = wide("Algorithm Name")
const EXPORT_POLICY = wide("Export Policy")
const KEY_USAGE = wide("Key Usage")
const PUBLIC_BLOB = wide("ECCPUBLICBLOB")
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

export function windowsSystem32(get: (out: Buffer, capacity: number) => number): string {
  const capacity = 260
  const out = Buffer.alloc(capacity * 2)
  const length = get(out, capacity)
  if (length <= 0 || length >= capacity) throw new Error("Windows native custody could not locate System32")
  const dir = out.toString("utf16le", 0, length * 2)
  if (
    !/^[A-Z]:\\/i.test(dir) ||
    /[/:*?"<>|]/.test(dir.slice(2)) ||
    dir.includes("\0") ||
    dir.split("\\").some((part) => part === "." || part === "..")
  ) {
    throw new Error("Windows native custody requires an absolute system directory")
  }
  return dir
}

function load(): WindowsBindings {
  const ffi: typeof FFI = require("bun:ffi")
  // kernel32 is already loaded in the process and is a Windows Known DLL. Resolve the other DLLs
  // from the OS-reported directory, not from the working directory or environment variables.
  const kernel = ffi.dlopen("kernel32.dll", {
    GetLastError: { args: [], returns: "u32" },
    GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
    ...MUTEX,
  })
  try {
    const dir = windowsSystem32(kernel.symbols.GetSystemDirectoryW)
    const cred = ffi.dlopen(win32.join(dir, "advapi32.dll"), CRED)
    try {
      const cng = ffi.dlopen(win32.join(dir, "ncrypt.dll"), CNG)
      return {
        cng: cng.symbols,
        cred: cred.symbols,
        mutex: kernel.symbols,
        error: kernel.symbols.GetLastError,
        ptr: ffi.ptr,
        view: (ptr, size) => new Uint8Array(ffi.toArrayBuffer(ptr, 0, size)),
      }
    } catch (err) {
      cred.close()
      throw err
    }
  } catch (err) {
    kernel.close()
    throw err
  }
}

let native: NativeBackend | undefined

export function windowsBackend(): NativeBackend {
  if (process.platform !== "win32" || (process.arch !== "x64" && process.arch !== "arm64")) {
    throw new Error("Windows native custody requires the Windows x64 or ARM64 Bun runtime")
  }
  if (native) return native
  try {
    return (native = windowsBackendFrom(load()))
  } catch {
    if (process.arch === "arm64") throw new Error("Windows native custody is not supported on this ARM64 Bun runtime")
    throw new Error("Windows native custody could not load the System32 APIs through Bun FFI")
  }
}

function failure(op: string, status: number) {
  return new Error(`${op} failed with Windows status 0x${(status >>> 0).toString(16)}`)
}

function check(op: string, status: number) {
  if (status !== 0) throw failure(op, status)
}

function missing(status: number) {
  const code = status >>> 0
  return code === 0x80090016 || code === 0x80090011 // NTE_BAD_KEYSET or NTE_NOT_FOUND
}

function handle(out: BigUint64Array) {
  const value = out.at(0) ?? 0n
  if (value === 0n) throw new Error("Windows native custody received an empty CNG handle")
  return value
}

export function windowsBackendFrom(api: WindowsBindings): NativeBackend {
  const cng = api.cng
  const cred = api.cred
  const mutex = api.mutex

  function free(key: bigint) {
    check("NCryptFreeObject", cng.NCryptFreeObject(key))
  }

  function provider<T>(fn: (id: bigint) => T): T {
    const out = new BigUint64Array(1)
    check("NCryptOpenStorageProvider", cng.NCryptOpenStorageProvider(out, PROVIDER, 0))
    const id = handle(out)
    try {
      return fn(id)
    } finally {
      free(id)
    }
  }

  function open(id: bigint, name: string, optional = false) {
    const out = new BigUint64Array(1)
    const status = cng.NCryptOpenKey(id, out, wide(name), 0, SILENT)
    if (optional && missing(status)) return 0n
    check("NCryptOpenKey", status)
    return handle(out)
  }

  function remove(key: bigint) {
    const status = cng.NCryptDeleteKey(key, 0)
    if (status === 0) return
    try {
      if (!missing(status)) throw failure("NCryptDeleteKey", status)
    } finally {
      free(key)
    }
  }

  function verify(key: bigint) {
    const length = new Uint32Array(1)
    const buf = Buffer.alloc(ALGORITHM.length)
    check("NCryptGetProperty", cng.NCryptGetProperty(key, EXPORT_POLICY, buf, 4, length, SILENT))
    if (length.at(0) !== 4 || buf.readUInt32LE() !== 0) throw new Error("Windows CNG key is not non-exportable")
    check("NCryptGetProperty", cng.NCryptGetProperty(key, KEY_USAGE, buf, 4, length, SILENT))
    if (length.at(0) !== 4 || buf.readUInt32LE() !== SIGNING) throw new Error("Windows CNG key is not signing-only")
    check("NCryptGetProperty", cng.NCryptGetProperty(key, ALGORITHM_NAME, buf, buf.length, length, SILENT))
    if (length.at(0) !== buf.length || !buf.equals(ALGORITHM)) throw new Error("Windows CNG key is not ECDSA P-256")
  }

  function use<T>(name: string, fn: (key: bigint) => T): T {
    return provider((id) => {
      const key = open(id, name)
      try {
        verify(key)
        return fn(key)
      } finally {
        free(key)
      }
    })
  }

  function credential(name: string) {
    const out = new BigUint64Array(1)
    if (cred.CredReadW(wide(name), GENERIC, 0, out) === 0) {
      const status = api.error()
      if (status === NOT_FOUND) return 0n
      // No credential set exists for this Windows logon session (e.g. a network logon).
      if (status === 1312) throw new CredentialFacilityAbsent("Credential Manager is absent for this Windows logon session")
      throw failure("CredReadW", status)
    }
    const ptr = out.at(0) ?? 0n
    if (ptr === 0n) throw new Error("Windows Credential Manager returned an empty credential pointer")
    return ptr
  }

  function mutate(name: string, run: () => void) {
    // User-persisted objects cross logon sessions. Match case-insensitive ASCII names.
    const digest = createHash("sha256").update(`${MUTEX_DOMAIN}\0`).update(name.toLowerCase()).digest("hex")
    const id = mutex.CreateMutexExW(null, wide(`Global\\${MUTEX_DOMAIN}.${digest}`), 0, SYNCHRONIZE)
    if (id === 0n) throw failure("CreateMutexExW", api.error())
    try {
      const status = mutex.WaitForSingleObject(id, MUTEX_TIMEOUT_MS)
      if (status === WAIT_FAILED) throw failure("WaitForSingleObject", api.error())
      if (status === WAIT_TIMEOUT) {
        throw new Error("Windows native custody timed out waiting for the mutation mutex")
      }
      if (status !== WAIT_OBJECT_0 && status !== WAIT_ABANDONED) throw failure("WaitForSingleObject", status)
      // An abandoned mutex grants ownership too. Creation always rechecks persisted state.
      // Keep the critical section synchronous: mutex ownership belongs to the calling thread.
      try {
        run()
      } finally {
        if (mutex.ReleaseMutex(id) === 0) throw failure("ReleaseMutex", api.error())
      }
    } finally {
      if (mutex.CloseHandle(id) === 0) throw failure("CloseHandle", api.error())
    }
  }

  return {
    generate(name) {
      mutate(name, () => {
        provider((id) => {
          const existing = open(id, name, true)
          if (existing !== 0n) {
            free(existing)
            throw new Error("Windows CNG device key already exists")
          }
          const out = new BigUint64Array(1)
          check("NCryptCreatePersistedKey", cng.NCryptCreatePersistedKey(id, out, ALGORITHM, wide(name), 0, 0))
          const key = handle(out)
          let finalized = false
          try {
            const flags = new Uint32Array(1)
            check("NCryptSetProperty", cng.NCryptSetProperty(key, EXPORT_POLICY, flags, flags.byteLength, PERSIST + SILENT))
            flags[0] = SIGNING
            check("NCryptSetProperty", cng.NCryptSetProperty(key, KEY_USAGE, flags, flags.byteLength, PERSIST + SILENT))
            check("NCryptFinalizeKey", cng.NCryptFinalizeKey(key, SILENT))
            finalized = true
            verify(key)
          } catch (err) {
            if (finalized) remove(key)
            else free(key)
            throw err
          }
          free(key)
        })
      })
    },
    publicJwk(name) {
      return use(name, (key) => {
        const blob = Buffer.alloc(72)
        const length = new Uint32Array(1)
        check("NCryptExportKey", cng.NCryptExportKey(key, 0n, PUBLIC_BLOB, null, blob, blob.length, length, SILENT))
        if (length.at(0) !== blob.length || blob.readUInt32LE() !== ECC_PUBLIC_P256 || blob.readUInt32LE(4) !== 32) {
          throw new Error("Windows CNG returned an invalid ECDSA P-256 public blob")
        }
        return publicJwk(blob.subarray(8))
      })
    },
    sign(name, message) {
      return use(name, (key) => {
        const hash = createHash("sha256").update(message).digest()
        const signature = new Uint8Array(64)
        const length = new Uint32Array(1)
        check(
          "NCryptSignHash",
          cng.NCryptSignHash(key, null, hash, hash.length, signature, signature.length, length, SILENT),
        )
        if (length.at(0) !== signature.length) throw new Error("Windows CNG returned an invalid ES256 signature length")
        return signature
      })
    },
    deleteKey(name) {
      mutate(name, () => {
        provider((id) => {
          const key = open(id, name, true)
          if (key !== 0n) remove(key)
        })
      })
    },
    readRefresh(name) {
      const ptr = credential(name)
      if (ptr === 0n) return undefined
      try {
        const buf = api.view(ptr, RECORD.size)
        const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
        const size = view.getUint32(RECORD.length, true)
        const addr = view.getBigUint64(RECORD.blob, true)
        if (
          view.getUint32(RECORD.type, true) !== GENERIC ||
          view.getUint32(RECORD.persist, true) !== LOCAL ||
          size === 0 ||
          size > BLOB_LIMIT ||
          addr < ptr + BigInt(RECORD.size)
        ) {
          throw new Error("Windows Credential Manager returned invalid refresh credential metadata")
        }
        const blob = api.view(addr, size)
        try {
          return utf8.decode(blob)
        } catch {
          throw new Error("Windows Credential Manager returned invalid UTF-8 refresh data")
        } finally {
          blob.fill(0)
        }
      } finally {
        cred.CredFree(ptr)
      }
    },
    writeRefresh(name, token) {
      const size = Buffer.byteLength(token, "utf8")
      if (size === 0 || size > BLOB_LIMIT || !token.isWellFormed()) {
        throw new Error("Windows Credential Manager requires 1–2560 bytes of UTF-8 refresh data")
      }
      mutate(name, () => {
        const existing = credential(name)
        if (existing !== 0n) {
          cred.CredFree(existing)
          throw new Error("Windows Credential Manager already contains this refresh credential")
        }
        // Embed the pointed-to buffers in the same allocation to keep them live across the FFI call.
        const start = RECORD.size + (name.length + 1) * 2
        const buf = Buffer.alloc(start + size)
        const ptr = BigInt(api.ptr(buf))
        buf.writeUInt32LE(GENERIC, RECORD.type)
        buf.writeBigUInt64LE(ptr + BigInt(RECORD.size), RECORD.target)
        buf.writeUInt32LE(size, RECORD.length)
        buf.writeBigUInt64LE(ptr + BigInt(start), RECORD.blob)
        buf.writeUInt32LE(LOCAL, RECORD.persist)
        buf.write(name, RECORD.size, "utf16le")
        try {
          buf.write(token, start, size, "utf8")
          if (cred.CredWriteW(buf, 0) === 0) throw failure("CredWriteW", api.error())
        } finally {
          buf.fill(0, start)
        }
      })
    },
    deleteRefresh(name) {
      mutate(name, () => {
        if (cred.CredDeleteW(wide(name), GENERIC, 0) !== 0) return
        const status = api.error()
        if (status !== NOT_FOUND) throw failure("CredDeleteW", status)
      })
    },
  }
}
