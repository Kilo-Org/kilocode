import { describe, expect, test } from "bun:test"
import { win32 } from "node:path"
import {
  windowsBackend,
  windowsBackendFrom,
  windowsSystem32,
  type WindowsBindings,
} from "../../../../src/kilocode/account/custody/windows"
import { nativeCredentials } from "../../../../src/kilocode/account/native"

const NAME = "kilo.uts.ci.key.00000000-0000-4000-8000-000000000001"
const TARGET = "kilo.uts.ci.refresh.00000000-0000-4000-8000-000000000001"
const PROVIDER = 0x100000001n
const KEY = 0x100000002n
const MUTEX = 0x100000003n
const ADDRESS = 0x1_0000_0000n
const ABSENT = 0x80090016 | 0
const DENIED = 0x80090010 | 0
const ACQUIRE = ["create mutex", "wait mutex"]
const RELEASE = ["release mutex", "close mutex"]

function bytes(arg: unknown) {
  if (!ArrayBuffer.isView(arg)) throw new Error("Expected a buffer argument")
  return Buffer.from(arg.buffer, arg.byteOffset, arg.byteLength)
}

function wide(arg: unknown) {
  const buf = bytes(arg)
  expect(buf.readUInt16LE(buf.length - 2)).toBe(0)
  return buf.toString("utf16le", 0, buf.length - 2)
}

function fake(targetName = TARGET) {
  const state = {
    open: 0,
    finalize: 0,
    delete: 0,
    policy: 0,
    usage: 2,
    algorithm: "ECDSA_P256",
    publicMagic: 0x31534345,
    sigSize: 64,
    lastError: 1168,
    mutexHandle: MUTEX,
    wait: () => 0,
    releaseOk: 1,
    closeOk: 1,
    writeOk: 1,
    refresh: undefined as Buffer | undefined,
    written: undefined as Buffer | undefined,
    writtenText: "",
    cleared: false,
  }
  const events: string[] = []
  const mutexNames: string[] = []
  const freed: (number | bigint)[] = []
  const windows: WindowsBindings = {
    cng: {
      NCryptOpenStorageProvider(out, name, flags) {
        expect(wide(name)).toBe("Microsoft Software Key Storage Provider")
        expect(flags).toBe(0)
        bytes(out).writeBigUInt64LE(PROVIDER)
        return 0
      },
      NCryptCreatePersistedKey(id, out, algorithm, name, spec, flags) {
        expect([id, wide(algorithm), wide(name), spec, flags]).toEqual([PROVIDER, "ECDSA_P256", NAME, 0, 0])
        events.push("create")
        bytes(out).writeBigUInt64LE(KEY)
        return 0
      },
      NCryptSetProperty(key, prop, value, size, flags) {
        expect([key, size, flags]).toEqual([KEY, 4, 0x80000040])
        events.push(`set ${wide(prop)} ${bytes(value).readUInt32LE()}`)
        return 0
      },
      NCryptGetProperty(key, prop, out, size, length, flags) {
        expect([key, flags]).toEqual([KEY, 0x40])
        const name = wide(prop)
        events.push(`get ${name}`)
        if (name === "Algorithm Name") {
          const buf = Buffer.from(`${state.algorithm}\0`, "utf16le")
          expect(size).toBeGreaterThanOrEqual(buf.length)
          buf.copy(bytes(out))
          bytes(length).writeUInt32LE(buf.length)
          return 0
        }
        expect(size).toBe(4)
        if (name !== "Export Policy" && name !== "Key Usage") throw new Error("Unexpected CNG property")
        bytes(out).writeUInt32LE(name === "Export Policy" ? state.policy : state.usage)
        bytes(length).writeUInt32LE(4)
        return 0
      },
      NCryptFinalizeKey(key, flags) {
        expect([key, flags]).toEqual([KEY, 0x40])
        events.push("finalize")
        return state.finalize
      },
      NCryptOpenKey(id, out, name, spec, flags) {
        expect([id, wide(name), spec, flags]).toEqual([PROVIDER, NAME, 0, 0x40])
        events.push("open")
        if (state.open === 0) bytes(out).writeBigUInt64LE(KEY)
        return state.open
      },
      NCryptExportKey(key, target, type, params, out, size, length, flags) {
        expect([key, target, wide(type), params, size, flags]).toEqual([KEY, 0n, "ECCPUBLICBLOB", null, 72, 0x40])
        const buf = bytes(out)
        buf.writeUInt32LE(state.publicMagic)
        buf.writeUInt32LE(32, 4)
        buf.fill(0x11, 8, 40)
        buf.fill(0x22, 40, 72)
        bytes(length).writeUInt32LE(72)
        events.push("public")
        return 0
      },
      NCryptSignHash(key, padding, hash, size, out, capacity, length, flags) {
        expect([key, padding, size, capacity, flags]).toEqual([KEY, null, 32, 64, 0x40])
        expect(bytes(hash).toString("hex")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        bytes(out).fill(0x44)
        bytes(length).writeUInt32LE(state.sigSize)
        events.push("sign")
        return 0
      },
      NCryptDeleteKey(key, flags) {
        expect([key, flags]).toEqual([KEY, 0])
        events.push("delete")
        return state.delete
      },
      NCryptFreeObject(id) {
        freed.push(id)
        return 0
      },
    },
    cred: {
      CredReadW(name, type, flags, out) {
        expect([wide(name), type, flags]).toEqual([targetName, 1, 0])
        events.push("read credential")
        if (!state.refresh) return 0
        bytes(out).writeBigUInt64LE(ADDRESS)
        return 1
      },
      CredWriteW(record, flags) {
        const buf = bytes(record)
        const target = Number(buf.readBigUInt64LE(8) - ADDRESS)
        const start = Number(buf.readBigUInt64LE(40) - ADDRESS)
        const size = buf.readUInt32LE(32)
        expect([flags, buf.readUInt32LE(0), buf.readUInt32LE(4), buf.readUInt32LE(48)]).toEqual([0, 0, 1, 2])
        expect(target).toBe(80)
        expect(wide(buf.subarray(target, start))).toBe(targetName)
        expect(start + size).toBe(buf.length)
        expect(buf.subarray(52, 80)).toEqual(Buffer.alloc(28))
        events.push("write credential")
        state.written = buf.subarray(start)
        state.writtenText = state.written.toString("utf8")
        if (state.writeOk === 0) state.lastError = 5
        return state.writeOk
      },
      CredDeleteW(name, type, flags) {
        expect([wide(name), type, flags]).toEqual([targetName, 1, 0])
        events.push("delete credential")
        if (!state.refresh) return 0
        state.refresh = undefined
        return 1
      },
      CredFree(pointer) {
        expect(pointer).toBe(ADDRESS)
        state.cleared = state.refresh?.subarray(80).every((value) => value === 0) ?? false
        events.push("free credential")
        return undefined
      },
    },
    mutex: {
      CreateMutexExW(attributes, name, flags, access) {
        expect([attributes, flags, access]).toEqual([null, 0, 0x00100000])
        mutexNames.push(wide(name))
        events.push("create mutex")
        return state.mutexHandle
      },
      WaitForSingleObject(handle, timeout) {
        expect([handle, timeout]).toEqual([MUTEX, 5_000])
        events.push("wait mutex")
        return state.wait()
      },
      ReleaseMutex(handle) {
        expect(handle).toBe(MUTEX)
        events.push("release mutex")
        if (state.releaseOk === 0) state.lastError = 288
        return state.releaseOk
      },
      CloseHandle(handle) {
        expect(handle).toBe(MUTEX)
        events.push("close mutex")
        if (state.closeOk === 0) state.lastError = 6
        return state.closeOk
      },
    },
    error() {
      events.push("last error")
      return state.lastError
    },
    ptr: () => Number(ADDRESS),
    view(ptr, size) {
      const start = Number(ptr - ADDRESS)
      if (!state.refresh || start < 0 || start + size > state.refresh.length) throw new Error("Unexpected native read")
      events.push(start === 0 ? "read header" : "read blob")
      return state.refresh.subarray(start, start + size)
    },
  }
  return { state, events, freed, mutexNames, backend: windowsBackendFrom(windows) }
}

function record(blob: Uint8Array) {
  const buf = Buffer.alloc(80 + blob.length)
  buf.writeUInt32LE(1, 4)
  buf.writeUInt32LE(blob.length, 32)
  buf.writeBigUInt64LE(ADDRESS + 80n, 40)
  buf.writeUInt32LE(2, 48)
  buf.set(blob, 80)
  return buf
}

describe("Windows custody bindings", () => {
  test("uses only the fully qualified system directory reported by Windows", () => {
    const returned = (dir: string) => windowsSystem32((out) => out.write(dir, "utf16le") / 2)
    expect(returned("D:\\Windows\\System32")).toBe("D:\\Windows\\System32")
    expect(() => windowsSystem32(() => 0)).toThrow("could not locate System32")
    expect(() => windowsSystem32((_, capacity) => capacity)).toThrow("could not locate System32")
    for (const dir of [
      "Windows",
      "C:Windows",
      "\\Windows",
      "\\\\remote\\Windows",
      "C:\\X\\..\\Windows",
      "C:\\Windows:stream",
    ]) {
      expect(() => returned(dir)).toThrow("absolute system directory")
    }
  })

  test.skipIf(process.platform === "win32" && (process.arch === "x64" || process.arch === "arm64"))(
    "fails closed outside supported Windows architectures",
    () => expect(windowsBackend).toThrow("requires the Windows x64 or ARM64 Bun runtime"),
  )

  test("sets persisted signing-only and non-exportable policy before finalizing", () => {
    const { backend, state, events, freed } = fake()
    state.open = ABSENT
    backend.generate(NAME)
    expect(events).toEqual([
      ...ACQUIRE,
      "open",
      "create",
      "set Export Policy 0",
      "set Key Usage 2",
      "finalize",
      "get Export Policy",
      "get Key Usage",
      "get Algorithm Name",
      ...RELEASE,
    ])
    expect(freed).toEqual([KEY, PROVIDER])
    state.open = 0
    events.length = 0
    expect(() => backend.generate(NAME)).toThrow("device key already exists")
    expect(events).toEqual([...ACQUIRE, "open", ...RELEASE])
  })

  test("rolls back only a key that was finalized", () => {
    const { backend, state, events, freed } = fake()
    state.open = ABSENT
    state.finalize = 0x8009000f | 0
    expect(() => backend.generate(NAME)).toThrow("NCryptFinalizeKey failed with Windows status 0x8009000f")
    expect(events).not.toContain("delete")
    expect(freed).toEqual([KEY, PROVIDER])

    state.finalize = 0
    state.policy = 2
    expect(() => backend.generate(NAME)).toThrow("not non-exportable")
    expect(events.slice(-3)).toEqual(["delete", ...RELEASE])
    expect(freed).toEqual([KEY, PROVIDER, PROVIDER])
  })

  test("checks reopened policy, key usage, and algorithm before export or signing", () => {
    const { backend, state, events, freed } = fake()
    state.policy = 4
    expect(() => backend.publicJwk(NAME)).toThrow("not non-exportable")
    state.policy = 0
    state.usage = 3
    expect(() => backend.sign(NAME, Buffer.from("abc"))).toThrow("not signing-only")
    state.usage = 2
    state.algorithm = "ECDH_P256"
    expect(() => backend.sign(NAME, Buffer.from("abc"))).toThrow("not ECDSA P-256")
    expect(events).not.toContain("public")
    expect(events).not.toContain("sign")
    expect(freed).toEqual([KEY, PROVIDER, KEY, PROVIDER, KEY, PROVIDER])
  })

  test("extracts X and Y from the public blob and returns a raw ES256 signature", () => {
    const { backend, state } = fake()
    expect(backend.publicJwk(NAME)).toEqual({
      kty: "EC",
      crv: "P-256",
      x: Buffer.alloc(32, 0x11).toString("base64url"),
      y: Buffer.alloc(32, 0x22).toString("base64url"),
    })
    expect(backend.sign(NAME, Buffer.from("abc"))).toEqual(new Uint8Array(64).fill(0x44))

    state.publicMagic = 0x314b4345
    expect(() => backend.publicJwk(NAME)).toThrow("invalid ECDSA P-256 public blob")
    state.sigSize = 63
    expect(() => backend.sign(NAME, Buffer.from("abc"))).toThrow("invalid ES256 signature length")
  })

  test("treats only missing CNG keys as idempotent and frees handles on delete failure", () => {
    const { backend, state, events, freed } = fake()
    state.open = ABSENT
    backend.deleteKey(NAME)
    expect(events).toEqual([...ACQUIRE, "open", ...RELEASE])
    expect(freed).toEqual([PROVIDER])
    expect(() => backend.publicJwk(NAME)).toThrow("NCryptOpenKey failed with Windows status 0x80090016")
    state.open = 0
    state.delete = DENIED
    expect(() => backend.deleteKey(NAME)).toThrow("NCryptDeleteKey failed with Windows status 0x80090010")
    expect(freed).toEqual([PROVIDER, PROVIDER, KEY, PROVIDER])
  })

  test("writes a generic local-machine credential and wipes the outgoing blob", () => {
    const { backend, state, events } = fake()
    const token = "fake\u{1d11e}"
    backend.writeRefresh(TARGET, token)
    expect(events).toEqual([...ACQUIRE, "read credential", "last error", "write credential", ...RELEASE])
    expect(state.writtenText).toBe(token)
    expect(state.written).toEqual(Buffer.alloc(8))

    events.length = 0
    state.lastError = 5
    expect(() => backend.writeRefresh(TARGET, "fake")).toThrow("CredReadW failed with Windows status 0x5")
    expect(events).toEqual([...ACQUIRE, "read credential", "last error", ...RELEASE])
  })

  test("does not overwrite a credential and never decodes its blob while checking for duplicates", () => {
    const { backend, state, events } = fake()
    state.refresh = record(Buffer.from("fake existing token"))
    expect(() => backend.writeRefresh(TARGET, "fake replacement")).toThrow("already contains this refresh credential")
    expect(events).toEqual([...ACQUIRE, "read credential", "free credential", ...RELEASE])
  })

  test("wipes the write buffer after a CredWriteW failure", () => {
    const { backend, state, events } = fake()
    state.writeOk = 0
    expect(() => backend.writeRefresh(TARGET, "fake")).toThrow("CredWriteW failed with Windows status 0x5")
    expect(state.written).toEqual(Buffer.alloc(4))
    expect(events).toEqual([...ACQUIRE, "read credential", "last error", "write credential", "last error", ...RELEASE])
  })

  test("uses one stable Global mutex for writes and deletes of a case-insensitive target", () => {
    const writer = fake()
    const sameTarget = TARGET.toUpperCase()
    const deleter = fake(sameTarget)
    const otherTarget = `${TARGET.slice(0, -1)}2`
    const other = fake(otherTarget)

    writer.backend.writeRefresh(TARGET, "fake")
    deleter.backend.deleteRefresh(sameTarget)
    other.backend.deleteRefresh(otherTarget)

    expect(writer.mutexNames).toEqual([
      "Global\\ai.kilo.cli.uts.windows.custody-mutex.1a80ebfb7e74fd63d081805e9724e4f3a7354344e6d371deeebdc6c81fe20b83",
    ])
    expect(deleter.mutexNames).toEqual(writer.mutexNames)
    expect(other.mutexNames).toEqual([
      "Global\\ai.kilo.cli.uts.windows.custody-mutex.2a3e72f91cd81b5d3dea367c787bb861297496719dae676aced43e71e4f287b8",
    ])
  })

  test("checks for a competing writer's credential after acquiring the mutex", () => {
    const { backend, state, events } = fake()
    state.wait = () => {
      state.refresh = record(Buffer.from("fake competing credential"))
      return 0
    }
    expect(() => backend.writeRefresh(TARGET, "fake replacement")).toThrow("already contains this refresh credential")
    expect(events).toEqual([...ACQUIRE, "read credential", "free credential", ...RELEASE])
  })

  test("acquires an abandoned mutex and checks the credential before any write", () => {
    const { backend, state, events } = fake()
    state.wait = () => 0x80
    state.refresh = record(Buffer.from("fake credential written before abandonment"))
    expect(() => backend.writeRefresh(TARGET, "fake replacement")).toThrow("already contains this refresh credential")
    backend.deleteRefresh(TARGET)
    backend.writeRefresh(TARGET, "fake new credential")
    expect(events).toEqual([
      ...ACQUIRE,
      "read credential",
      "free credential",
      ...RELEASE,
      ...ACQUIRE,
      "delete credential",
      ...RELEASE,
      ...ACQUIRE,
      "read credential",
      "last error",
      "write credential",
      ...RELEASE,
    ])
  })

  test("on timeout closes without releasing ownership or touching Credential Manager", () => {
    const { backend, state, events } = fake()
    state.wait = () => 0x102
    const timeout = "timed out waiting for the mutation mutex"
    expect(() => backend.writeRefresh(TARGET, "fake")).toThrow(timeout)
    expect(() => backend.deleteRefresh(TARGET)).toThrow(timeout)
    expect(events).toEqual([...ACQUIRE, "close mutex", ...ACQUIRE, "close mutex"])
  })

  test("fails closed on mutex creation or wait errors", () => {
    const { backend, state, events } = fake()
    state.lastError = 5
    state.mutexHandle = 0n
    expect(() => backend.writeRefresh(TARGET, "fake")).toThrow("CreateMutexExW failed with Windows status 0x5")
    expect(events).toEqual(["create mutex", "last error"])

    events.length = 0
    state.mutexHandle = MUTEX
    state.wait = () => 0xffffffff
    expect(() => backend.deleteRefresh(TARGET)).toThrow("WaitForSingleObject failed with Windows status 0x5")
    expect(events).toEqual([...ACQUIRE, "last error", "close mutex"])
  })

  test("attempts to close even if releasing fails and reports close errors", () => {
    const { backend, state, events } = fake()
    state.releaseOk = 0
    expect(() => backend.deleteRefresh(TARGET)).toThrow("ReleaseMutex failed with Windows status 0x120")
    expect(events).toEqual([
      ...ACQUIRE,
      "delete credential",
      "last error",
      "release mutex",
      "last error",
      "close mutex",
    ])

    events.length = 0
    state.lastError = 1168
    state.releaseOk = 1
    state.closeOk = 0
    expect(() => backend.deleteRefresh(TARGET)).toThrow("CloseHandle failed with Windows status 0x6")
    expect(events).toEqual([...ACQUIRE, "delete credential", "last error", ...RELEASE, "last error"])
  })

  test("reads length-delimited UTF-8 and wipes the native copy before freeing it", () => {
    const { backend, state, events } = fake()
    const token = "\uFEFFfake\u{1d11e}\0data"
    const blob = Buffer.from(token)
    const buf = record(blob)
    state.refresh = buf
    expect(backend.readRefresh(TARGET)).toBe(token)
    expect(state.cleared).toBe(true)
    expect(buf.subarray(80)).toEqual(Buffer.alloc(blob.length))
    expect(events).toEqual(["read credential", "read header", "read blob", "free credential"])
  })

  test("frees bad credential data without decoding unsafe metadata", () => {
    const { backend, state, events } = fake()
    const buf = record(Buffer.from("fake"))
    buf.writeUInt32LE(3, 48)
    state.refresh = buf
    expect(() => backend.readRefresh(TARGET)).toThrow("invalid refresh credential metadata")
    expect(events).toEqual(["read credential", "read header", "free credential"])

    state.refresh = record(Uint8Array.of(0xff))
    expect(() => backend.readRefresh(TARGET)).toThrow("invalid UTF-8 refresh data")
    expect(state.refresh.subarray(80)).toEqual(Buffer.alloc(1))
    expect(events.at(-1)).toBe("free credential")
  })

  test("only an absent credential set lets startup choose another issuer", async () => {
    const { backend, state } = fake()
    const native = nativeCredentials(() => {
      backend.readRefresh(TARGET)
      return backend
    })
    state.lastError = 1312 // ERROR_NO_SUCH_LOGON_SESSION
    await expect(native.probe()).rejects.toMatchObject({ reason: "store_prerequisite_absent" })
    state.lastError = 5 // ERROR_ACCESS_DENIED
    await expect(native.probe()).rejects.toMatchObject({ reason: "store_unavailable" })
  })

  test("distinguishes missing credentials from permission errors and rejects oversized writes", () => {
    const { backend, state, events } = fake()
    expect(backend.readRefresh(TARGET)).toBeUndefined()
    events.length = 0
    expect(() => backend.deleteRefresh(TARGET)).not.toThrow()
    expect(events).toEqual([...ACQUIRE, "delete credential", "last error", ...RELEASE])
    state.lastError = 5
    expect(() => backend.readRefresh(TARGET)).toThrow("CredReadW failed with Windows status 0x5")
    events.length = 0
    expect(() => backend.deleteRefresh(TARGET)).toThrow("CredDeleteW failed with Windows status 0x5")
    expect(events).toEqual([...ACQUIRE, "delete credential", "last error", ...RELEASE])
    events.length = 0
    expect(() => backend.writeRefresh(TARGET, "\u{1d11e}".repeat(641))).toThrow("1–2560 bytes")
    expect(events).toEqual([])
  })
})

test.if(process.platform === "win32" && process.env.KILO_NATIVE_CUSTODY_PROOF === "1")(
  "Windows Software KSP permits public export but denies a private-blob sizing query on a reopened key",
  async () => {
    // bun:ffi is not supported on every target that runs these unit tests.
    const ffi = await import("bun:ffi")
    const kernel = ffi.dlopen("kernel32.dll", {
      GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
    })
    const dir = (() => {
      try {
        return windowsSystem32(kernel.symbols.GetSystemDirectoryW)
      } finally {
        kernel.close()
      }
    })()

    const backend = windowsBackend()
    const dll = ffi.dlopen(win32.join(dir, "ncrypt.dll"), {
      NCryptOpenStorageProvider: { args: ["ptr", "ptr", "u32"], returns: "i32" },
      NCryptOpenKey: { args: ["u64", "ptr", "ptr", "u32", "u32"], returns: "i32" },
      NCryptGetProperty: { args: ["u64", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
      NCryptExportKey: { args: ["u64", "u64", "ptr", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
      NCryptFreeObject: { args: ["u64"], returns: "i32" },
    })
    const name = `kilo.uts.ci.key.${crypto.randomUUID()}`
    try {
      backend.generate(name)
      const out = new BigUint64Array(1)
      const provider = Buffer.from("Microsoft Software Key Storage Provider\0", "utf16le")
      expect(dll.symbols.NCryptOpenStorageProvider(out, provider, 0)).toBe(0)
      const id = out[0]
      if (id == null || id === 0n) throw new Error("CNG did not return a provider handle")
      try {
        const named = Buffer.from(`${name}\0`, "utf16le")
        out[0] = 0n
        expect(dll.symbols.NCryptOpenKey(id, out, named, 0, 0x40)).toBe(0)
        const key = out[0]
        if (key == null || key === 0n) throw new Error("CNG did not return a key handle")
        try {
          const size = new Uint32Array(1)
          const policy = new Uint32Array(1)
          const property = Buffer.from("Export Policy\0", "utf16le")
          expect(dll.symbols.NCryptGetProperty(key, property, policy, 4, size, 0x40)).toBe(0)
          expect(size[0]).toBe(4)
          expect(policy[0]).toBe(0)
          const pub = Buffer.from("ECCPUBLICBLOB\0", "utf16le")
          expect(dll.symbols.NCryptExportKey(key, 0n, pub, null, null, 0, size, 0x40)).toBe(0)
          expect(size[0]).toBe(72)
          const priv = Buffer.from("ECCPRIVATEBLOB\0", "utf16le")
          const status = dll.symbols.NCryptExportKey(key, 0n, priv, null, null, 0, size, 0x40) >>> 0
          // The Software KSP may report NTE_NOT_SUPPORTED instead of NTE_BAD_KEY_STATE or NTE_PERM.
          expect([0x8009000b, 0x80090010, 0x80090029]).toContain(status)
        } finally {
          expect(dll.symbols.NCryptFreeObject(key)).toBe(0)
        }
      } finally {
        expect(dll.symbols.NCryptFreeObject(id)).toBe(0)
      }
    } finally {
      try {
        backend.deleteKey(name)
      } finally {
        dll.close()
      }
    }
  },
)
