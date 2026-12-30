// The `--sessions` value of `kilo migrate`: `all`, `none`, or a recent period, as a duration (`14d`, `2w`, `36h`) or an
// ISO date (`2026-10-27`). The contract takes the start of the period as a date; which sessions it covers (each with
// its whole tree) is the server's rule.
export * as MigrateChoice from "./choice"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"

const units = new Map([
  ["h", 3_600_000],
  ["d", 86_400_000],
  ["w", 604_800_000],
])

/** The session choice for `value`, or undefined when it is none of the accepted forms. */
export function sessions(value: string, now = Date.now()): KiloMigrationRpc.SessionChoice | undefined {
  const text = value.trim().toLowerCase()
  if (text === "all" || text === "none") return { kind: text }
  const start = since(text, now)
  return start === undefined ? undefined : { kind: "since", since: new Date(start).toISOString() }
}

/** The start of a period in epoch milliseconds, or undefined when `value` is no duration or date. */
export function since(value: string, now = Date.now()) {
  const duration = /^(\d+)([hdw])$/.exec(value)
  if (duration) {
    const size = Number(duration[1])
    const unit = units.get(duration[2])
    if (!unit || !Number.isSafeInteger(size) || size < 1) return undefined
    const start = now - size * unit
    // The RPC timestamp has a four-digit year, unlike extended ISO dates.
    const year = new Date(start).getUTCFullYear()
    return year >= 0 && year <= 9999 ? start : undefined
  }
  // A plain number is not a date for a person who types a duration by mistake, so require the ISO date shape.
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return undefined
  const date = Date.parse(value)
  return Number.isFinite(date) && date <= now ? date : undefined
}
