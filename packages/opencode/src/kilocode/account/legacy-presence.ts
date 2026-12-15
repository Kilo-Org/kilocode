import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Global } from "@opencode-ai/core/global"

function read(file: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"))
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function authFile() {
  return join(Global.Path.data, "auth.json")
}

/**
 * Presence only: a canonical or suffixed Kilo auth row, or a token in the pre-managed CLI config. No value is
 * decoded, exposed, or sent. The host uses this to tell legacy-only users why they must sign in with the new flow.
 */
export function legacyKiloPresent(): boolean {
  const auth = read(authFile())
  if (auth && (Object.hasOwn(auth, "kilo") || Object.hasOwn(auth, "kilo/"))) return true
  const old = read(join(homedir(), ".kilocode", "cli", "config.json"))
  const providers = old?.providers
  return (
    Array.isArray(providers) &&
    providers.some(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "kilocodeToken" in item &&
        typeof item.kilocodeToken === "string" &&
        item.kilocodeToken.length > 0,
    )
  )
}

/**
 * Remove only the exact persisted auth rows after a verified managed publish; injected content is untouched. The two
 * sources are independent: a missing or unwritable auth file must not keep the old CLI config token alive. Returns
 * whether every attempted removal was written, so a caller that already committed the grant can report and retry the
 * cleanup separately instead of failing the signing operation.
 */
export function removeLegacyKiloAuth(): boolean {
  let complete = true
  try {
    const auth = read(authFile())
    if (auth) {
      let changed = false
      for (const key of ["kilo", "kilo/"]) {
        if (!Object.hasOwn(auth, key)) continue
        delete auth[key]
        changed = true
      }
      if (changed) writeFileSync(authFile(), JSON.stringify(auth), { mode: 0o600 })
    }
  } catch {
    complete = false
  }
  try {
    const oldFile = join(homedir(), ".kilocode", "cli", "config.json")
    const old = read(oldFile)
    const providers = old?.providers
    if (old && Array.isArray(providers)) {
      let retired = false
      for (const item of providers) {
        if (typeof item !== "object" || item === null || !("kilocodeToken" in item)) continue
        delete item.kilocodeToken
        retired = true
      }
      if (retired) writeFileSync(oldFile, JSON.stringify(old), { mode: 0o600 })
    }
  } catch {
    complete = false
  }
  return complete
}
