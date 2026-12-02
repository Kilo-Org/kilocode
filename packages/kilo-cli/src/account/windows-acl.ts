import { dlopen, ptr, read } from "bun:ffi"
import { win32 } from "node:path"
import { AccountError } from "./uts"

const SE_FILE_OBJECT = 1
const OWNER_SECURITY_INFORMATION = 1
const DACL_SECURITY_INFORMATION = 4
const PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000
const SECURITY_INFORMATION = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
const ACL_REVISION = 2
const FILE_ALL_ACCESS = 0x1f01ff
const OBJECT_AND_CONTAINER_INHERIT = 3

interface WindowsAcl {
  establish(path: string, directory: boolean): void
  verify(path: string): void
}

function notPrivate(): never {
  throw new AccountError("Kilo account store is not private")
}

function loadWindowsAcl(): WindowsAcl {
  // Kernel32 is a KnownDLL. Locate Advapi32 without consulting PATH or the working directory.
  const kernel = dlopen("kernel32.dll", {
    GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
    LocalFree: { args: ["ptr"], returns: "ptr" },
  })
  const system = Buffer.alloc(32768 * 2)
  const length = kernel.symbols.GetSystemDirectoryW(ptr(system), system.length / 2)
  if (!length || length >= system.length / 2) notPrivate()
  const { symbols: api } = dlopen(win32.join(system.toString("utf16le", 0, length * 2), "advapi32.dll"), {
    GetTokenInformation: { args: ["i64", "u32", "ptr", "u32", "ptr"], returns: "i32" },
    GetLengthSid: { args: ["ptr"], returns: "u32" },
    EqualSid: { args: ["ptr", "ptr"], returns: "i32" },
    InitializeAcl: { args: ["ptr", "u32", "u32"], returns: "i32" },
    AddAccessAllowedAceEx: { args: ["ptr", "u32", "u32", "u32", "ptr"], returns: "i32" },
    SetNamedSecurityInfoW: { args: ["ptr", "u32", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "u32" },
    GetNamedSecurityInfoW: { args: ["ptr", "u32", "u32", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "u32" },
    GetAce: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  })

  const user = Buffer.alloc(128)
  const returned = Buffer.alloc(4)
  // GetCurrentProcessToken() is the pseudo-handle -4; TokenUser is information class 1.
  if (!api.GetTokenInformation(-4n, 1, ptr(user), user.length, ptr(returned))) notPrivate()

  return {
    establish(path: string, directory: boolean) {
      // Retain the TOKEN_USER buffer: its first field points to the SID inside it.
      const sid = user.readBigUInt64LE()
      if (!sid) notPrivate()
      // ACL header (8 bytes), ACCESS_ALLOWED_ACE prefix (8 bytes), then the SID.
      const acl = Buffer.alloc(16 + api.GetLengthSid(sid))
      const dacl = ptr(acl)
      const name = Buffer.from(win32.toNamespacedPath(path) + "\0", "utf16le")
      if (
        !api.InitializeAcl(dacl, acl.length, ACL_REVISION) ||
        !api.AddAccessAllowedAceEx(dacl, ACL_REVISION, directory ? OBJECT_AND_CONTAINER_INHERIT : 0, FILE_ALL_ACCESS, sid) ||
        api.SetNamedSecurityInfoW(
          ptr(name),
          SE_FILE_OBJECT,
          SECURITY_INFORMATION + PROTECTED_DACL_SECURITY_INFORMATION,
          sid,
          null,
          dacl,
          null,
        ) !== 0
      ) {
        notPrivate()
      }
    },
    verify(path: string) {
      const sid = user.readBigUInt64LE()
      const name = Buffer.from(win32.toNamespacedPath(path) + "\0", "utf16le")
      const result = Buffer.alloc(32)
      const address = ptr(result)
      if (
        !sid ||
        api.GetNamedSecurityInfoW(
          ptr(name),
          SE_FILE_OBJECT,
          SECURITY_INFORMATION,
          address,
          null,
          ptr(result, 8),
          null,
          ptr(result, 16),
        ) !== 0
      ) {
        notPrivate()
      }
      const descriptor = result.readBigUInt64LE(16)
      try {
        const owner = result.readBigUInt64LE()
        const dacl = result.readBigUInt64LE(8)
        if (!owner || !dacl || !api.EqualSid(owner, sid)) notPrivate()
        const count = read.u16(dacl, 4)
        if (!count) notPrivate()
        for (let i = 0; i < count; i++) {
          if (!api.GetAce(dacl, i, ptr(result, 24))) notPrivate()
          const ace = result.readBigUInt64LE(24)
          if (!ace || read.u8(ace) > 1 || !api.EqualSid(ace + 8n, sid)) notPrivate()
        }
      } finally {
        kernel.symbols.LocalFree(descriptor)
      }
    },
  }
}

let acl: WindowsAcl | undefined

export function windowsAcl() {
  return (acl ??= loadWindowsAcl())
}
