import { homedir } from "node:os"
import { posix, win32 } from "node:path"
import { environment, type Environment } from "./uts"

/** Where the managed account lives and which issuer it belongs to. The controller and `account` share this. */
export function accountLocation(
  platform: NodeJS.Platform = process.platform,
  source: Readonly<Record<string, string | undefined>> = process.env,
): { dir: string; env: Environment } {
  const env = environment(source.KILO_CLI_UTS_ENVIRONMENT)
  if (platform === "win32") {
    const local = source.LOCALAPPDATA
    if (local && win32.isAbsolute(local)) return { dir: win32.join(local, "kilo2-uts"), env }
    const profile = source.USERPROFILE
    const home = profile && win32.isAbsolute(profile) ? profile : homedir()
    return { dir: win32.join(home, "AppData", "Local", "kilo2-uts"), env }
  }
  const home = source.HOME && posix.isAbsolute(source.HOME) ? source.HOME : homedir()
  if (platform === "darwin") return { dir: posix.join(home, "Library", "Application Support", "kilo2-uts"), env }
  const xdg = source.XDG_DATA_HOME
  return { dir: posix.join(xdg && posix.isAbsolute(xdg) ? xdg : posix.join(home, ".local", "share"), "kilo2-uts"), env }
}
