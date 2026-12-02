import { spawn } from "node:child_process"
import { openWindowsBrowser } from "./windows-shell"

export function loginFlow(
  device: boolean,
  tty: boolean,
  platform = process.platform,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
) {
  return !device && tty && !env.SSH_CONNECTION && !env.SSH_TTY &&
    (platform !== "linux" || env.DISPLAY || env.WAYLAND_DISPLAY) ? "browser" : "device"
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
