import { homedir } from "node:os"
import { isAbsolute, join, win32 } from "node:path"
import { environment, type Environment } from "./uts"

/** Where the managed account lives and which issuer it belongs to. The controller and `account` share this. */
export function accountLocation(
  platform: NodeJS.Platform = process.platform,
  source: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): { dir: string; env: Environment } {
  const env = environment(source.KILO_CLI_UTS_ENVIRONMENT)
  if (platform === "win32") {
    const local = source.LOCALAPPDATA
    return {
      dir: win32.join(local && isAbsolute(local) ? local : join(home, "AppData", "Local"), "kilo-uts"),
      env,
    }
  }
  if (platform === "darwin") return { dir: join(home, "Library", "Application Support", "kilo-uts"), env }
  const xdg = source.XDG_DATA_HOME
  return { dir: join(xdg && isAbsolute(xdg) ? xdg : join(home, ".local", "share"), "kilo-uts"), env }
}
