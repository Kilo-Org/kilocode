import type * as FFI from "bun:ffi"
import { spawn } from "node:child_process"
import { win32 } from "node:path"
import { windowsSystem32 } from "./custody/windows"
import { AccountError } from "./uts"

export function loginFlow(
  device: boolean,
  tty: boolean,
  platform = process.platform,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
) {
  return !device && tty && !env.SSH_CONNECTION && !env.SSH_TTY &&
    (platform !== "linux" || env.DISPLAY || env.WAYLAND_DISPLAY) ? "browser" : "device"
}

export function openWindowsBrowser(url: string, shellExecute = launch) {
  const result = shellExecute(Buffer.from(url + "\0", "utf16le"))
  if (result <= 32n) throw new AccountError("Could not open the browser; run account login --device instead")
}

function launch(url: Buffer) {
  const { dlopen }: typeof FFI = require("bun:ffi")
  const kernel = dlopen("kernel32.dll", {
    GetSystemDirectoryW: { args: ["ptr", "u32"], returns: "u32" },
  })
  try {
    const shell = dlopen(win32.join(windowsSystem32(kernel.symbols.GetSystemDirectoryW), "shell32.dll"), {
      ShellExecuteW: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "i32"], returns: "u64" },
    })
    try {
      return shell.symbols.ShellExecuteW(null, null, url, null, null, 1)
    } finally {
      shell.close()
    }
  } finally {
    kernel.close()
  }
}

export async function openAccountBrowser(url: string) {
  if (process.platform === "win32") return openWindowsBrowser(url)
  const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], {
    detached: true,
    stdio: "ignore",
  })
  child.unref()
  const launched = Promise.withResolvers<void>()
  child.once("error", launched.reject)
  child.once("exit", (code) => {
    if (code === 0) launched.resolve()
    else launched.reject(new Error("Could not open the browser"))
  })
  await launched.promise
}
