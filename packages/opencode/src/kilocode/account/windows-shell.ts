import type * as FFI from "bun:ffi"
import { win32 } from "node:path"
import { windowsSystem32 } from "./custody/windows"
import { AccountError } from "./uts"

const SHELL = {
  SHGetKnownFolderPath: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
  ShellExecuteW: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "i32"], returns: "u64" },
} as const satisfies FFI.Symbols
const OLE = {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
  CoUninitialize: { args: [], returns: "void" },
  CoTaskMemFree: { args: ["u64"], returns: "void" },
} as const satisfies FFI.Symbols

function withShell<T>(run: (ffi: typeof FFI, shell: FFI.Library<typeof SHELL>["symbols"], ole: FFI.Library<typeof OLE>["symbols"]) => T) {
  const ffi: typeof FFI = require("bun:ffi")
  const kernel = ffi.dlopen("kernel32.dll", {
    GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
  })
  try {
    const system = windowsSystem32(kernel.symbols.GetSystemDirectoryW)
    const shell = ffi.dlopen(win32.join(system, "shell32.dll"), SHELL)
    try {
      const ole = ffi.dlopen(win32.join(system, "ole32.dll"), OLE)
      try {
        return run(ffi, shell.symbols, ole.symbols)
      } finally {
        ole.close()
      }
    } finally {
      shell.close()
    }
  } finally {
    kernel.close()
  }
}

let localAppData: string | undefined

export function windowsLocalAppData(): string {
  return (localAppData ??= withShell(({ read, ptr }, shell, ole) => {
    // FOLDERID_LocalAppData, in the native GUID byte order.
    const id = Buffer.from("8527b3f1ba6fcf4f9d557b8e7f157091", "hex")
    const out = new BigUint64Array(1)
    // Use the user's default profile location; inspect the path ourselves before opening anything.
    const status = shell.SHGetKnownFolderPath(id, 0x4400, null, out) // DEFAULT_PATH | DONT_VERIFY
    const address = read.ptr(ptr(out))
    try {
      if (status !== 0 || !address) {
        throw new AccountError("Kilo could not locate Windows Local AppData", "store_unavailable")
      }
      let path = ""
      for (let offset = 0, value: number; (value = read.u16(address, offset)) !== 0; offset += 2) {
        path += String.fromCharCode(value)
      }
      return path
    } finally {
      if (address) ole.CoTaskMemFree(BigInt(address))
    }
  }))
}

type BrowserShell = {
  initialize: (flags: number) => number
  execute: (url: Buffer) => bigint
  uninitialize: () => void
}

export function openWindowsBrowser(url: string, api?: BrowserShell) {
  function open(shell: BrowserShell) {
    const failure = "Could not open the browser; run account login --device instead"
    if (shell.initialize(2 | 4) < 0) throw new AccountError(failure) // STA | DISABLE_OLE1DDE
    try {
      if (shell.execute(Buffer.from(url + "\0", "utf16le")) <= 32n) throw new AccountError(failure)
    } finally {
      shell.uninitialize()
    }
  }
  if (api) return open(api)
  return withShell((_, shell, ole) => open({
    initialize: (flags) => ole.CoInitializeEx(null, flags),
    execute: (url) => shell.ShellExecuteW(null, null, url, null, null, 1),
    uninitialize: ole.CoUninitialize,
  }))
}
