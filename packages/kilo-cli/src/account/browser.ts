import { spawn } from "node:child_process"
import { accountBrowserURL } from "./browser-url"
import { openWindowsBrowser } from "./windows-shell"

/**
 * The browser flow needs a local browser on this host. SSH, a headless Linux session, and a VS Code Remote server
 * (`KILO_VSCODE_REMOTE=1`: the browser runs on the user's own machine) use the device flow.
 */
export function loginFlow(
  device: boolean,
  tty: boolean,
  platform = process.platform,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
) {
  return !device && tty && !env.SSH_CONNECTION && !env.SSH_TTY && env.KILO_VSCODE_REMOTE !== "1" &&
    (platform !== "linux" || env.DISPLAY || env.WAYLAND_DISPLAY) ? "browser" : "device"
}

export async function openAccountBrowser(url: string) {
  const href = accountBrowserURL(url)
  if (process.platform === "win32") return openWindowsBrowser(href)
  const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", process.platform === "darwin" ? ["--", href] : [href], {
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
