// The global config directory the spawned server uses, for the case where `api.config.get` has no global directory
// entry because the directory does not exist yet. Mirrors `packages/util/src/global.ts` and the dev entry:
// `OPENCODE_CONFIG_DIR` wins (`KILO_CONFIG_DIR` only adds a config directory); in dev (`KILO_V2_PROFILE`) the server config home is
// `<profile>/config`; otherwise `<XDG_CONFIG_HOME or ~/.config>/<app>`.
import { existsSync } from "node:fs"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { cleanEnvPath, cleanHome } from "./util/env-paths"

/**
 * The profile that holds the server config. A bundled server inherits the host environment and uses XDG paths; the
 * dev entry sets `KILO_V2_PROFILE` and there is no bundled binary. Every host module uses this one rule.
 */
export function resolveKiloProfile(
  context: { extensionPath: string; globalStorageUri: { fsPath: string } },
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const bundled = existsSync(path.join(context.extensionPath, "bin", platform === "win32" ? "kilo.exe" : "kilo"))
  if (bundled) return ""
  return env.KILO_V2_PROFILE ?? path.join(context.globalStorageUri.fsPath, "profile")
}

export function resolveGlobalConfigDir(env: NodeJS.ProcessEnv, profile: string): string {
  // The server runs `packages/kilo-cli/src/env.ts` first: `KILO_CONFIG_DIR` adds a config directory after the global
  // and project ones and leaves the global one in place, and the app directory is fixed to `kilo` regardless of the
  // environment, so the host must match both.
  const configured = cleanEnvPath(env.OPENCODE_CONFIG_DIR)
  if (configured) return configured
  const base = profile
    ? path.join(profile, "config")
    : (cleanEnvPath(env.XDG_CONFIG_HOME) ?? path.join(cleanHome(env), ".config"))
  return path.join(base, "kilo")
}

/**
 * The data directory the spawned server writes, for files the host inspects outside the server: with the dev entry
 * it is `<profile>/data/kilo`, and a bundled server uses `<XDG_DATA_HOME or ~/.local/share>/kilo`.
 */
export function resolveDataDir(env: NodeJS.ProcessEnv, profile: string): string {
  const base = profile
    ? path.join(profile, "data")
    : (cleanEnvPath(env.XDG_DATA_HOME) ?? path.join(cleanHome(env), ".local", "share"))
  return path.join(base, "kilo")
}

/**
 * The state directory the spawned server writes, for the files that describe live processes: with the dev entry it is
 * `<profile>/state/kilo`, and a bundled server uses `<XDG_STATE_HOME or ~/.local/state>/kilo`. Mirrors
 * `packages/util/src/global-roots.ts` and the app directory `packages/kilo-cli/src/env.ts` fixes; the browser hub
 * registry lives under it (`packages/kilo-cli/src/browser/paths.ts`).
 */
export function resolveStateDir(env: NodeJS.ProcessEnv, profile: string): string {
  const base = profile
    ? path.join(profile, "state")
    : (cleanEnvPath(env.XDG_STATE_HOME) ?? path.join(cleanHome(env), ".local", "state"))
  return path.join(base, "kilo")
}

/**
 * The real path of a file, or of its parent when the file does not exist yet. The server and host can use different
 * spellings for the same path, so both sides must be canonical before they are compared.
 */
export async function canonicalPath(file: string): Promise<string> {
  try {
    return await realpath(file)
  } catch {
    try {
      return path.join(await realpath(path.dirname(file)), path.basename(file))
    } catch {
      return file
    }
  }
}

/** Match canonical candidates while preserving the server's document path. */
export async function matchConfigDocument(candidates: string[], documents: ReadonlyMap<string, string>) {
  for (const candidate of candidates) {
    const document = documents.get(await canonicalPath(candidate))
    if (document) return document
  }
  return undefined
}
