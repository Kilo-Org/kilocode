import { homedir } from "node:os"

const ENV_PATH_KEYS = [
  "HOME",
  "USERPROFILE",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
] as const

/** Strip CR/LF from an environment path value so a trailing shell newline cannot make mkdir fail with EACCES. */
export function cleanEnvPath(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const cleaned = value.replace(/[\r\n]+/g, "")
  return cleaned.trim() ? cleaned : undefined
}

/** Resolved home directory with any shell newlines stripped. */
export function cleanHome(env: NodeJS.ProcessEnv = process.env, fallback: string = homedir()): string {
  const fromEnv = process.platform === "win32" ? env.USERPROFILE : env.HOME
  return cleanEnvPath(fromEnv) ?? cleanEnvPath(fallback) ?? ""
}

/** Return a copy of `env` with newline-contaminated HOME/USERPROFILE and XDG_*_HOME paths sanitized. */
export function sanitizePathEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  for (const key of ENV_PATH_KEYS) {
    const value = next[key]
    if (value === undefined) continue
    const cleaned = value.replace(/[\r\n]+/g, "")
    if (cleaned !== value) next[key] = cleaned
  }
  return next
}
