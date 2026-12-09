import type * as FFI from "bun:ffi"
import { win32 } from "node:path"
import { windowsSystem32 } from "./custody/windows"
import { accountBrowserURL } from "./browser-url"
import { AccountError } from "./uts"

const SHELL = {
  ShellExecuteW: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "i32"], returns: "u64" },
} as const satisfies FFI.Symbols
const OLE = {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
  CoUninitialize: { args: [], returns: "void" },
} as const satisfies FFI.Symbols

function withShell<T>(run: (shell: FFI.Library<typeof SHELL>["symbols"], ole: FFI.Library<typeof OLE>["symbols"]) => T) {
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
        return run(shell.symbols, ole.symbols)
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

type BrowserShell = {
  initialize: (flags: number) => number
  execute: (url: Buffer) => bigint
  uninitialize: () => void
}

export function openWindowsBrowser(url: string, api?: BrowserShell) {
  const href = accountBrowserURL(url)
  function open(shell: BrowserShell) {
    const failure = "Could not open the browser; run account login --device instead"
    if (shell.initialize(2 | 4) < 0) throw new AccountError(failure) // STA | DISABLE_OLE1DDE
    try {
      if (shell.execute(Buffer.from(href + "\0", "utf16le")) <= 32n) throw new AccountError(failure)
    } finally {
      shell.uninitialize()
    }
  }
  if (api) return open(api)
  return withShell((shell, ole) => open({
    initialize: (flags) => ole.CoInitializeEx(null, flags),
    execute: (url) => shell.ShellExecuteW(null, Buffer.from("open\0", "utf16le"), url, null, null, 1),
    uninitialize: ole.CoUninitialize,
  }))
}
