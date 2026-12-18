import { dlopen, ptr, read, toArrayBuffer } from "bun:ffi"
import { win32 } from "node:path"
import { AccountError } from "./uts"

const SE_FILE_OBJECT = 1
const OWNER_SECURITY_INFORMATION = 1
const DACL_SECURITY_INFORMATION = 4
const SE_DACL_PROTECTED = 0x1000
const SECURITY_INFORMATION = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
const ACL_REVISION = 2
const FILE_ALL_ACCESS = 0x1f01ff
const OBJECT_AND_CONTAINER_INHERIT = 3
const BUILTIN_ADMIN_SID = 26 // WinBuiltinAdministratorsSid

export function windowsOwnerTrusted(
  subject: bigint,
  user: bigint,
  defaultOwner: bigint,
  equal: (left: bigint, right: bigint) => boolean,
  admin: (sid: bigint) => boolean,
): boolean {
  if (!subject) return false
  return equal(user, subject) || (defaultOwner !== 0n && equal(defaultOwner, subject)) || admin(subject)
}

function nativePath(path: string) {
  return Buffer.from(win32.toNamespacedPath(path) + "\0", "utf16le")
}

// The native statuses and reasons are diagnostics only: no path, SID, or credential value reaches the message.
function notPrivate(detail?: string): never {
  throw new AccountError(detail ? `Kilo account store is not private (${detail})` : "Kilo account store is not private")
}

function loadWindowsAcl() {
  // Kernel32 is a KnownDLL. Locate Advapi32 without consulting PATH or the working directory.
  const kernel = dlopen("kernel32.dll", {
    GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
    LocalAlloc: { args: ["u32", "usize"], returns: "ptr" },
    LocalFree: { args: ["ptr"], returns: "ptr" },
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "i64" },
    CloseHandle: { args: ["i64"], returns: "i32" },
    GetFileInformationByHandleEx: { args: ["i64", "u32", "ptr", "u32"], returns: "i32" },
    GetFileType: { args: ["i64"], returns: "u32" },
    ReadFile: { args: ["i64", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    WriteFile: { args: ["i64", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    SetFilePointerEx: { args: ["i64", "i64", "ptr", "u32"], returns: "i32" },
    FlushFileBuffers: { args: ["i64"], returns: "i32" },
    GetLastError: { args: [], returns: "u32" },
  })
  const system = Buffer.alloc(32768 * 2)
  const length = kernel.symbols.GetSystemDirectoryW(ptr(system), system.length / 2)
  if (!length || length >= system.length / 2) notPrivate()
  const dll = (name: string) => win32.join(system.toString("utf16le", 0, length * 2), name)
  const { symbols: nt } = dlopen(dll("ntdll.dll"), {
    NtCreateFile: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "u32", "u32", "u32", "u32", "ptr", "u32"], returns: "i32" },
    NtSetInformationFile: { args: ["i64", "ptr", "ptr", "u32", "u32"], returns: "i32" },
  })
  const { symbols: api } = dlopen(dll("advapi32.dll"), {
    GetTokenInformation: { args: ["i64", "u32", "ptr", "u32", "ptr"], returns: "i32" },
    GetLengthSid: { args: ["ptr"], returns: "u32" },
    EqualSid: { args: ["ptr", "ptr"], returns: "i32" },
    IsWellKnownSid: { args: ["ptr", "u32"], returns: "i32" },
    InitializeAcl: { args: ["ptr", "u32", "u32"], returns: "i32" },
    AddAccessAllowedAceEx: { args: ["ptr", "u32", "u32", "u32", "ptr"], returns: "i32" },
    InitializeSecurityDescriptor: { args: ["ptr", "u32"], returns: "i32" },
    SetSecurityDescriptorOwner: { args: ["ptr", "ptr", "i32"], returns: "i32" },
    SetSecurityDescriptorDacl: { args: ["ptr", "i32", "ptr", "i32"], returns: "i32" },
    SetSecurityDescriptorControl: { args: ["ptr", "u16", "u16"], returns: "i32" },
    GetSecurityInfo: { args: ["i64", "u32", "u32", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "u32" },
    GetAce: { args: ["ptr", "u32", "ptr"], returns: "i32" },
    GetSecurityDescriptorControl: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    CredGetSessionTypes: { args: ["u32", "ptr"], returns: "i32" },
    CredReadW: { args: ["ptr", "u32", "u32", "ptr"], returns: "i32" },
    CredWriteW: { args: ["ptr", "u32"], returns: "i32" },
    CredDeleteW: { args: ["ptr", "u32", "u32"], returns: "i32" },
    CredFree: { args: ["ptr"], returns: "void" },
  })

  // The TOKEN_USER buffer and both absolute descriptors are native-heap allocations, never JSC Buffers: their
  // interior pointers (the SID, the DACL) stay valid across a compacting GC, which moving Buffer bytes would not.
  const USER_BYTES = 128
  function allocate(size: number) {
    const address = kernel.symbols.LocalAlloc(0x40, size) // LPTR = LMEM_FIXED | LMEM_ZEROINIT
    if (!address) notPrivate("LocalAlloc")
    return BigInt(address)
  }
  const user = allocate(USER_BYTES)
  const tokenOwner = allocate(USER_BYTES)
  const returned = Buffer.alloc(4)
  // GetCurrentProcessToken() is the pseudo-handle -4; TokenUser is 1, TokenOwner is 4.
  if (!api.GetTokenInformation(-4n, 1, user, USER_BYTES, ptr(returned))) notPrivate()
  const hasTokenOwner = api.GetTokenInformation(-4n, 4, tokenOwner, USER_BYTES, ptr(returned)) !== 0

  const descriptors = new Map<boolean, bigint>()
  function creationSecurity(directory: boolean) {
    const cached = descriptors.get(directory)
    if (cached) return cached
    const sid = read.u64(user, 0)
    if (!sid) notPrivate()
    // Win64 absolute SECURITY_DESCRIPTOR (40 bytes), ACL header (8), ACCESS_ALLOWED_ACE prefix (8), SID.
    const aclLength = 16 + api.GetLengthSid(sid)
    const address = allocate(40 + aclLength)
    const dacl = address + 40n
    if (!api.InitializeAcl(dacl, aclLength, ACL_REVISION) ||
        !api.AddAccessAllowedAceEx(dacl, ACL_REVISION, directory ? OBJECT_AND_CONTAINER_INHERIT : 0, FILE_ALL_ACCESS, sid) ||
        !api.InitializeSecurityDescriptor(address, 1) || !api.SetSecurityDescriptorOwner(address, sid, 0) ||
        !api.SetSecurityDescriptorDacl(address, 1, dacl, 0) ||
        !api.SetSecurityDescriptorControl(address, SE_DACL_PROTECTED, SE_DACL_PROTECTED)) notPrivate()
    descriptors.set(directory, address)
    return address
  }

  function verify(handle: bigint) {
    const sid = read.u64(user, 0)
    const defaultOwner = hasTokenOwner ? read.u64(tokenOwner, 0) : 0n
    const result = Buffer.alloc(32)
    const security = api.GetSecurityInfo(handle, SE_FILE_OBJECT, SECURITY_INFORMATION, ptr(result), null,
      ptr(result, 8), null, ptr(result, 16))
    if (!sid || security !== 0) notPrivate(`GetSecurityInfo=${security} sid=${sid !== 0n}`)
    const descriptor = result.readBigUInt64LE(16)
    try {
      if (!api.GetSecurityDescriptorControl(descriptor, ptr(result, 24), ptr(result, 28)) ||
          !(result.readUInt16LE(24) & SE_DACL_PROTECTED)) notPrivate("daclNotProtected")
      const owner = result.readBigUInt64LE()
      const dacl = result.readBigUInt64LE(8)
      const trusted = windowsOwnerTrusted(
        owner,
        sid,
        defaultOwner,
        (left, right) => api.EqualSid(left, right) !== 0,
        (candidate) => api.IsWellKnownSid(candidate, BUILTIN_ADMIN_SID) !== 0,
      )
      if (!trusted || !dacl) notPrivate("ownerMismatch")
      const count = read.u16(dacl, 4)
      if (!count) notPrivate("daclEmpty")
      for (let i = 0; i < count; i++) {
        if (!api.GetAce(dacl, i, ptr(result, 24))) notPrivate(`GetAce index=${i}`)
        const ace = result.readBigUInt64LE(24)
        if (!ace || read.u8(ace) > 1 || !api.EqualSid(ace + 8n, sid)) notPrivate(`aceMismatch index=${i}`)
      }
    } finally {
      kernel.symbols.LocalFree(descriptor)
    }
  }

  const k = kernel.symbols
  const FILE_READ = 0x120089
  const FILE_WRITE = 0x120116
  const DELETE = 0x10000
  const READ_CONTROL = 0x20000
  const LIMIT = 8192

  function usingFile<T>(path: string, root: bigint, directory: boolean, access: number, create: boolean, fn: (handle: bigint) => T) {
    const name = Buffer.from(path, "utf16le")
    if (!name.length || name.length > 65534) notPrivate()
    // Win64 UNICODE_STRING and OBJECT_ATTRIBUTES; OBJ_DONT_REPARSE forbids redirects in every component.
    const unicode = Buffer.alloc(16)
    unicode.writeUInt16LE(name.length)
    unicode.writeUInt16LE(name.length, 2)
    unicode.writeBigUInt64LE(BigInt(ptr(name)), 8)
    const attributes = Buffer.alloc(48)
    attributes.writeUInt32LE(attributes.length)
    attributes.writeBigInt64LE(root, 8)
    attributes.writeBigUInt64LE(BigInt(ptr(unicode)), 16)
    attributes.writeUInt32LE(0x1040, 24)
    const result = Buffer.alloc(8)
    const io = Buffer.alloc(16)
    if (create) attributes.writeBigUInt64LE(creationSecurity(directory), 32)
    const status = nt.NtCreateFile(ptr(result), access | 0x100080, ptr(attributes), ptr(io), null,
      directory ? 0x10 : 0x80, 1, create ? 2 : 1, 0x20 | (directory ? 1 : 0x40), null, 0)
    if (status === -1073741772 || status === -1073741766) {
      throw Object.assign(new AccountError("Kilo account store does not exist"), { code: "ENOENT" })
    }
    if (status === -1073741771) {
      throw Object.assign(new AccountError("Kilo account store already exists"), { code: "EEXIST" })
    }
    if (status < 0) notPrivate(`NtCreateFile status=0x${(status >>> 0).toString(16)} create=${create} dir=${directory}`)
    const handle = result.readBigInt64LE()
    try {
      const tag = Buffer.alloc(8)
      const type = k.GetFileType(handle)
      const info = k.GetFileInformationByHandleEx(handle, 9, ptr(tag), tag.length)
      if (type !== 1 || !info || (tag.readUInt32LE() & 0x400))
        notPrivate(`fileType=${type} info=${info} attr=0x${tag.readUInt32LE().toString(16)}`)
      return fn(handle)
    } finally {
      k.CloseHandle(handle)
    }
  }

  function directory<T>(path: string, establishNew: boolean, fn: (handle: bigint) => T): T {
    const absolute = win32.resolve(path)
    if (!/^[a-z]:\\./i.test(absolute) || absolute.slice(2).includes(":")) notPrivate()
    const drive = k.CreateFileW(ptr(nativePath(absolute.slice(0, 3))), 0xa0, 7, null, 3, 0x02200000, null)
    if (drive === -1n) notPrivate(`CreateFileW err=${k.GetLastError()}`)
    try {
      return usingFile(absolute.slice(3), drive, true, READ_CONTROL | 0x21, establishNew, (handle) => {
        verify(handle)
        return fn(handle)
      })
    } finally {
      k.CloseHandle(drive)
    }
  }

  function ensureDirectory(path: string, privateTarget: boolean) {
    try {
      directory(path, true, () => undefined)
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error)) throw error
      if (error.code === "EEXIST") {
        if (privateTarget) directory(path, false, () => undefined)
        return
      }
      if (error.code !== "ENOENT") throw error
      // Recursively create only missing parents. Creation itself never follows a reparse point.
      ensureDirectory(win32.dirname(win32.resolve(path)), false)
      ensureDirectory(path, privateTarget)
    }
  }

  function readFile(handle: bigint) {
    const data = Buffer.alloc(LIMIT + 1)
    const count = Buffer.alloc(4)
    if (!k.ReadFile(handle, ptr(data), data.length, ptr(count), null) || count.readUInt32LE() > LIMIT) notPrivate()
    return new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, count.readUInt32LE()))
  }

  function remove(handle: bigint) {
    const io = Buffer.alloc(16)
    if (nt.NtSetInformationFile(handle, ptr(io), ptr(Buffer.from([1])), 1, 13) < 0) notPrivate()
  }

  function readCredential(target: Buffer) {
    const result = Buffer.alloc(8)
    if (!api.CredReadW(ptr(target), 1, 0, ptr(result))) {
      if (k.GetLastError() === 1168) return undefined
      throw new AccountError("Kilo could not read Windows Credential Manager")
    }
    const credential = result.readBigUInt64LE()
    try {
      const size = read.u32(credential, 32)
      const blob = read.u64(credential, 40)
      if (!size || size > 2560 || !blob) throw new AccountError("Invalid Windows credential record")
      return new TextDecoder("utf-8", { fatal: true }).decode(toArrayBuffer(blob, 0, size))
    } finally {
      api.CredFree(credential)
    }
  }

  return {
    ensureDirectory(path: string) { ensureDirectory(path, true) },
    verify(path: string) { directory(path, false, () => undefined) },
    read(root: string, name: string) {
      return directory(root, false, (parent) => usingFile(name, parent, false, FILE_READ, false, (handle) => {
        verify(handle)
        return readFile(handle)
      }))
    },
    write(root: string, temporary: string, name: string, value: string) {
      directory(root, false, (parent) => usingFile(temporary, parent, false,
        FILE_READ | FILE_WRITE | DELETE, true, (handle) => {
          try {
            verify(handle)
            const data = Buffer.from(value)
            const written = Buffer.alloc(4)
            if (data.length > LIMIT || !k.WriteFile(handle, ptr(data), data.length, ptr(written), null) ||
                written.readUInt32LE() !== data.length || !k.FlushFileBuffers(handle)) notPrivate()
            if (!k.SetFilePointerEx(handle, 0n, null, 0) || readFile(handle) !== value)
              throw new AccountError("Kilo could not verify the saved credential")
            // FILE_RENAME_INFORMATION with a simple name stays in the actual source directory.
            const target = Buffer.from(name, "utf16le")
            const rename = Buffer.alloc(Math.max(24, 20 + target.length))
            rename[0] = 1
            rename.writeUInt32LE(target.length, 16)
            target.copy(rename, 20)
            const io = Buffer.alloc(16)
            if (nt.NtSetInformationFile(handle, ptr(io), ptr(rename), rename.length, 10) < 0) notPrivate()
          } catch (error) {
            remove(handle)
            throw error
          }
        }))
    },
    clear(root: string, name: string, matchesTemporary: (name: string) => boolean) {
      return directory(root, false, (parent) => {
        const data = Buffer.alloc(16384)
        const temporary: string[] = []
        // FILE_ID_BOTH_DIR_INFO returns variable-length entries on the pinned directory.
        while (k.GetFileInformationByHandleEx(parent, 10, ptr(data), data.length)) {
          let offset = 0
          for (;;) {
            const length = data.readUInt32LE(offset + 60)
            const entry = data.toString("utf16le", offset + 104, offset + 104 + length)
            if (matchesTemporary(entry)) temporary.push(entry)
            const next = data.readUInt32LE(offset)
            if (!next) break
            offset += next
          }
        }
        if (k.GetLastError() !== 18) notPrivate()
        function removeEntry(entry: string) {
          try {
            return usingFile(entry, parent, false, DELETE | READ_CONTROL, false, (handle) => {
              verify(handle)
              remove(handle)
              return true
            })
          } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return false
            throw error
          }
        }
        for (const entry of temporary) removeEntry(entry)
        return removeEntry(name)
      })
    },
    hasVault() {
      const types = Buffer.alloc(8)
      if (!api.CredGetSessionTypes(2, ptr(types))) {
        if (k.GetLastError() === 1312) return false // No logon session with a credential set.
        throw new AccountError("Kilo could not open Windows Credential Manager")
      }
      if (types.readUInt32LE(4) < 2) throw new AccountError("Windows Credential Manager does not allow persistent credentials")
      return true
    },
    credential(name: string) {
      const target = Buffer.from(name + "\0", "utf16le")
      return {
        async read(signal?: AbortSignal) {
          signal?.throwIfAborted()
          return readCredential(target)
        },
        async write(value: string, signal?: AbortSignal) {
          signal?.throwIfAborted()
          const blob = Buffer.from(value)
          if (blob.length > 2560) throw new AccountError("Kilo account record exceeds Windows Credential Manager capacity")
          // Win64 CREDENTIALW, generic, persisted only on this device.
          const credential = Buffer.alloc(80)
          credential.writeUInt32LE(1, 4)
          credential.writeBigUInt64LE(BigInt(ptr(target)), 8)
          credential.writeUInt32LE(blob.length, 32)
          credential.writeBigUInt64LE(BigInt(ptr(blob)), 40)
          credential.writeUInt32LE(2, 48)
          if (!api.CredWriteW(ptr(credential), 0) || readCredential(target) !== value)
            throw new AccountError("Kilo could not save the Windows credential")
        },
        async clear(signal?: AbortSignal) {
          signal?.throwIfAborted()
          if (api.CredDeleteW(ptr(target), 1, 0)) return true
          if (k.GetLastError() === 1168) return false
          throw new AccountError("Kilo could not remove the Windows credential")
        },
      }
    },
  }
}

let acl: ReturnType<typeof loadWindowsAcl> | undefined

export function windowsAcl() {
  return (acl ??= loadWindowsAcl())
}
