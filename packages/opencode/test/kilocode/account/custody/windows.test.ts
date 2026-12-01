import { describe, expect, test } from "bun:test"
import { win32 } from "node:path"
import {
  windowsBackend,
  windowsBackendFrom,
  windowsSystem32,
  type WindowsBindings,
} from "../../../../src/kilocode/account/custody/windows"

const NAME = "kilo.uts.ci.key.00000000-0000-4000-8000-000000000001"
const TARGET = "kilo.uts.ci.refresh.00000000-0000-4000-8000-000000000001"
const PROVIDER = 0x100000001n
const KEY = 0x100000002n
const ADDRESS = 0x1_0000_0000n
const ABSENT = 0x80090016 | 0
const DENIED = 0x80090010 | 0

function bytes(arg: unknown) {
  if (!ArrayBuffer.isView(arg)) throw new Error("Expected a buffer argument")
  return Buffer.from(arg.buffer, arg.byteOffset, arg.byteLength)
}

function wide(arg: unknown) {
  const buf = bytes(arg)
  expect(buf.readUInt16LE(buf.length - 2)).toBe(0)
  return buf.toString("utf16le", 0, buf.length - 2)
}

function fake() {
  const state = {
    open: 0,
    finalize: 0,
    delete: 0,
    policy: 0,
    usage: 2,
    algorithm: "ECDSA_P256",
    publicMagic: 0x31534345,
    sigSize: 64,
    credError: 1168,
    writeOk: 1,
    refresh: undefined as Buffer | undefined,
    written: undefined as Buffer | undefined,
    writtenText: "",
    cleared: false,
  }
  const events: string[] = []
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
        expect([wide(name), type, flags]).toEqual([TARGET, 1, 0])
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
        expect(wide(buf.subarray(target, start))).toBe(TARGET)
        expect(start + size).toBe(buf.length)
        expect(buf.subarray(52, 80)).toEqual(Buffer.alloc(28))
        events.push("write credential")
        state.written = buf.subarray(start)
        state.writtenText = state.written.toString("utf8")
        if (state.writeOk === 0) state.credError = 5
        return state.writeOk
      },
      CredDeleteW(name, type, flags) {
        expect([wide(name), type, flags]).toEqual([TARGET, 1, 0])
        events.push("delete credential")
        return 0
      },
      CredFree(pointer) {
        expect(pointer).toBe(ADDRESS)
        state.cleared = state.refresh?.subarray(80).every((value) => value === 0) ?? false
        events.push("free credential")
        return undefined
      },
    },
    error() {
      events.push("last error")
      return state.credError
    },
    ptr: () => Number(ADDRESS),
    view(ptr, size) {
      const start = Number(ptr - ADDRESS)
      if (!state.refresh || start < 0 || start + size > state.refresh.length) throw new Error("Unexpected native read")
      events.push(start === 0 ? "read header" : "read blob")
      return state.refresh.subarray(start, start + size)
    },
  }
  return { state, events, freed, backend: windowsBackendFrom(windows) }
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
  test("uses a fully qualified System32 path without a fallback", () => {
    expect(windowsSystem32("D:\\Windows")).toBe("D:\\Windows\\System32")
    for (const root of [
      undefined,
      "",
      "Windows",
      "C:Windows",
      "\\Windows",
      "\\\\remote\\Windows",
      "C:\\X\\..\\Windows",
      "C:\\Windows:stream",
    ]) {
      expect(() => windowsSystem32(root)).toThrow("absolute SystemRoot")
    }
  })

  test.skipIf(process.platform === "win32" && process.arch === "x64")("fails closed outside Windows x64", () => {
    expect(windowsBackend).toThrow("requires the Windows x64 Bun runtime")
  })

  test("sets persisted signing-only and non-exportable policy before finalizing", () => {
    const { backend, events, freed } = fake()
    backend.generate(NAME)
    expect(events).toEqual([
      "create",
      "set Export Policy 0",
      "set Key Usage 2",
      "finalize",
      "get Export Policy",
      "get Key Usage",
      "get Algorithm Name",
    ])
    expect(freed).toEqual([KEY, PROVIDER])
  })

  test("rolls back only a key that was finalized", () => {
    const { backend, state, events, freed } = fake()
    state.finalize = 0x8009000f | 0
    expect(() => backend.generate(NAME)).toThrow("NCryptFinalizeKey failed with Windows status 0x8009000f")
    expect(events).not.toContain("delete")
    expect(freed).toEqual([KEY, PROVIDER])

    state.finalize = 0
    state.policy = 2
    expect(() => backend.generate(NAME)).toThrow("not non-exportable")
    expect(events.at(-1)).toBe("delete")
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
    expect(events).toEqual(["open"])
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
    expect(events).toEqual(["read credential", "last error", "write credential"])
    expect(state.writtenText).toBe(token)
    expect(state.written).toEqual(Buffer.alloc(8))

    state.credError = 5
    expect(() => backend.writeRefresh(TARGET, "fake")).toThrow("CredReadW failed with Windows status 0x5")
    expect(events.filter((item) => item === "write credential")).toHaveLength(1)
  })

  test("does not overwrite a credential and never decodes its blob while checking for duplicates", () => {
    const { backend, state, events } = fake()
    state.refresh = record(Buffer.from("fake existing token"))
    expect(() => backend.writeRefresh(TARGET, "fake replacement")).toThrow("already contains this refresh credential")
    expect(events).toEqual(["read credential", "free credential"])
  })

  test("wipes the write buffer after a CredWriteW failure", () => {
    const { backend, state } = fake()
    state.writeOk = 0
    expect(() => backend.writeRefresh(TARGET, "fake")).toThrow("CredWriteW failed with Windows status 0x5")
    expect(state.written).toEqual(Buffer.alloc(4))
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

  test("distinguishes missing credentials from permission errors and rejects oversized writes", () => {
    const { backend, state, events } = fake()
    expect(backend.readRefresh(TARGET)).toBeUndefined()
    expect(() => backend.deleteRefresh(TARGET)).not.toThrow()
    state.credError = 5
    expect(() => backend.readRefresh(TARGET)).toThrow("CredReadW failed with Windows status 0x5")
    expect(() => backend.deleteRefresh(TARGET)).toThrow("CredDeleteW failed with Windows status 0x5")
    expect(() => backend.writeRefresh(TARGET, "\u{1d11e}".repeat(641))).toThrow("1–2560 bytes")
    expect(events).not.toContain("write credential")
  })
})

test.if(process.platform === "win32" && process.env.KILO_NATIVE_CUSTODY_PROOF === "1")(
  "Windows Software KSP permits public export but denies a private-blob sizing query on a reopened key",
  async () => {
    // bun:ffi is not supported on every target that runs these unit tests.
    const ffi = await import("bun:ffi")
    const dir = windowsSystem32(process.env.SystemRoot)
    const kernel = ffi.dlopen(win32.join(dir, "kernel32.dll"), {
      GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
    })
    try {
      const path = Buffer.alloc(260 * 2)
      const length = kernel.symbols.GetSystemDirectoryW(path, path.length / 2)
      expect(length).toBeGreaterThan(0)
      expect(length * 2).toBeLessThan(path.length)
      expect(path.toString("utf16le", 0, length * 2).toLowerCase()).toBe(dir.toLowerCase())
    } finally {
      kernel.close()
    }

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
