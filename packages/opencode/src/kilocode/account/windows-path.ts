import type * as FFI from "bun:ffi"
import { lstatSync, type Stats } from "node:fs"
import { win32 } from "node:path"
import { windowsSystem32 } from "./custody/windows"
import { AccountError } from "./uts"

const missing = new Set([2, 3]) // ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND
const DIRECTORY = 0x10
const REPARSE_POINT = 0x400
const OWNER_AND_DACL = 1 | 4 // OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
const DACL_PROTECTED = 0x1000
const FILE_ALL_ACCESS = 0x1f01ff

function unsafe(detail: string) {
  return new AccountError("Kilo Windows account store " + detail, "store_unavailable")
}

function wide(value: string) {
  return Buffer.from(value + "\0", "utf16le")
}

function load() {
  const ffi: typeof FFI = require("bun:ffi")
  const kernel = ffi.dlopen("kernel32.dll", {
    GetLastError: { args: [], returns: "u32" },
    GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
    GetFileAttributesW: { args: ["ptr"], returns: "u32" },
    CreateDirectoryW: { args: ["ptr", "ptr"], returns: "i32" },
    LocalFree: { args: ["u64"], returns: "u64" },
  })
  try {
    const advapi = ffi.dlopen(win32.join(windowsSystem32(kernel.symbols.GetSystemDirectoryW), "advapi32.dll"), {
      GetTokenInformation: { args: ["u64", "u32", "ptr", "u32", "ptr"], returns: "i32" },
      ConvertSidToStringSidW: { args: ["u64", "ptr"], returns: "i32" },
      ConvertStringSecurityDescriptorToSecurityDescriptorW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
      GetNamedSecurityInfoW: { args: ["ptr", "i32", "u32", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "u32" },
      GetSecurityDescriptorControl: { args: ["u64", "ptr", "ptr"], returns: "i32" },
      EqualSid: { args: ["u64", "u64"], returns: "i32" },
    })
    try {
      const { GetTokenInformation } = advapi.symbols
      const token = 0xffff_ffff_ffff_fffcn // GetCurrentProcessToken() pseudo-handle
      const size = new Uint32Array(1)
      GetTokenInformation(token, 1, null, 0, size) // TokenUser
      const user = Buffer.alloc(size[0] ?? 0)
      if (!GetTokenInformation(token, 1, user, user.length, size)) throw unsafe("could not identify its owner")
      // The TOKEN_USER allocation owns the pointed-to SID; retain the buffer for every check.
      return { kernel: kernel.symbols, acl: advapi.symbols, read: ffi.read, user, ptr: ffi.ptr }
    } catch (error) {
      advapi.close()
      throw error
    }
  } catch (error) {
    kernel.close()
    throw error
  }
}

let bindings: ReturnType<typeof load> | undefined

function api() {
  try {
    return (bindings ??= load())
  } catch {
    throw unsafe("could not load the Windows path and permissions APIs")
  }
}

function attributes(path: string) {
  const { kernel } = api()
  const result = kernel.GetFileAttributesW(wide(path))
  if (result === 0xffff_ffff) {
    if (missing.has(kernel.GetLastError())) return undefined
    throw unsafe("path could not be inspected")
  }
  if (result & REPARSE_POINT) throw unsafe("must not use reparse points")
  return result
}

function privateAcl(path: string, directory: boolean, allowMissing = false): boolean {
  const { kernel, acl, read, user, ptr } = api()
  const sid = BigInt(read.ptr(ptr(user)))
  const owner = new BigUint64Array(1)
  const dacl = new BigUint64Array(1)
  const descriptor = new BigUint64Array(1)
  const status = acl.GetNamedSecurityInfoW(wide(path), 1, OWNER_AND_DACL, owner, null, dacl, null, descriptor)
  if (status !== 0) {
    if (allowMissing && missing.has(status)) return false
    throw unsafe("permissions could not be inspected")
  }
  const security = descriptor[0] ?? 0n
  try {
    const subject = owner[0] ?? 0n
    const list = read.ptr(ptr(dacl))
    // ACL header (8 bytes), ACCESS_ALLOWED_ACE header and mask (8 bytes), then the SID.
    if (!subject || !acl.EqualSid(sid, subject) || !list || read.u16(list, 4) !== 1 || read.u8(list, 8) !== 0 ||
      !acl.EqualSid(sid, BigInt(list) + 16n) || read.u32(list, 12) !== FILE_ALL_ACCESS) {
      throw unsafe("must have owner-only permissions")
    }
    const flags = read.u8(list, 9)
    const control = new Uint16Array(1)
    if (directory
      ? flags !== 3 || !acl.GetSecurityDescriptorControl(security, control, new Uint32Array(1)) ||
        !((control[0] ?? 0) & DACL_PROTECTED)
      : flags !== 0 && flags !== 0x10) {
      throw unsafe("must have owner-only permissions")
    }
  } finally {
    kernel.LocalFree(security)
  }
  return true
}

function createDirectory(path: string) {
  const { kernel, acl, read, user, ptr } = api()
  const text = new BigUint64Array(1)
  if (!acl.ConvertSidToStringSidW(BigInt(read.ptr(ptr(user))), text)) throw unsafe("could not encode its owner")
  const owner = read.ptr(ptr(text))
  let sid = ""
  try {
    for (let offset = 0, ch: number; (ch = read.u16(owner, offset)) !== 0; offset += 2) {
      sid += String.fromCharCode(ch)
    }
  } finally {
    kernel.LocalFree(BigInt(owner))
  }
  const descriptor = new BigUint64Array(1)
  if (!acl.ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(`O:${sid}D:P(A;OICI;FA;;;${sid})`), 1, descriptor, null)) {
    throw unsafe("could not construct owner-only permissions")
  }
  const security = descriptor[0] ?? 0n
  try {
    // SECURITY_ATTRIBUTES on 64-bit Windows, with bInheritHandle set to FALSE.
    const options = Buffer.alloc(24)
    options.writeUInt32LE(options.length)
    options.writeBigUInt64LE(security, 8)
    if (!kernel.CreateDirectoryW(wide(path), options) && kernel.GetLastError() !== 183) { // ERROR_ALREADY_EXISTS
      throw unsafe("directory could not be created with owner-only permissions")
    }
  } finally {
    kernel.LocalFree(security)
  }
}

export function windowsAccountDirectory(dir: string, create: boolean): boolean {
  if (!/^[A-Z]:\\/i.test(dir)) throw unsafe("requires a local Windows drive")
  const parts = dir.slice(3).split("\\")
  let path = dir.slice(0, 3)
  for (const [index, part] of parts.entries()) {
    if (!part || /[\x00-\x1f/:*?"<>|]|[. ]$/.test(part)) throw unsafe("has an invalid path")
    path = win32.join(path, part)
    const isLeaf = index === parts.length - 1
    let kind = attributes(path)
    if (kind === undefined) {
      if (!create) return false
      if (!isLeaf) throw unsafe("parent directory does not exist")
      createDirectory(path)
      kind = attributes(path)
    }
    if (kind === undefined || !(kind & DIRECTORY)) throw unsafe("path is not a directory")
  }
  privateAcl(path, true)
  return true
}

type SqliteProbe = {
  attributes: typeof attributes
  stat: (path: string, options: { throwIfNoEntry: boolean }) => Pick<Stats, "isFile" | "nlink"> | undefined
  privateAcl: typeof privateAcl
}
const sqliteProbe: SqliteProbe = { attributes, stat: lstatSync, privateAcl }

export function windowsAccountFile(file: string, probe = sqliteProbe): boolean {
  let exists = false
  // SQLite may open these files implicitly while reading metadata or recovering a hot journal.
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const path = file + suffix
    if (probe.attributes(path) === undefined) continue
    const sidecar = suffix !== ""
    const stats = probe.stat(path, { throwIfNoEntry: !sidecar })
    if (!stats) continue
    if (!stats.isFile() || stats.nlink !== 1) throw unsafe("requires private, regular SQLite files")
    if (probe.privateAcl(path, false, sidecar) && !sidecar) exists = true
  }
  return exists
}
