// The copy of the TUI's move to Kilo v2, from the Kilo dictionary (`@kilocode/kilo-i18n`), shared with `kilo migrate`
// (packages/kilo-cli/src/migrate/copy.ts formats the same keys the same way).
export * as MigrationCopy from "./copy"

import { dict } from "@kilocode/kilo-i18n/en"

export type Key = keyof typeof dict

/** One string with its `{{name}}` placeholders filled. */
export function text(key: Key, params: Record<string, string | number> = {}) {
  return Object.entries(params).reduce<string>(
    // A function replacer inserts the value verbatim; a string one expands `$&`, `$'` and `$$` in it.
    (value, [name, param]) => value.replaceAll(`{{${name}}}`, () => String(param)),
    dict[key],
  )
}

/** Where the restore steps are published; the backup's README.txt carries the same steps with this machine's paths. */
export const restoreUrl = "https://kilo.ai/docs/getting-started/restore-v1"

const units = ["B", "KB", "MB", "GB", "TB"]

/** A byte count for people: `512 B`, `1.5 MB`, `46.9 GB`. */
export function size(bytes: number) {
  const index = Math.min(units.length - 1, bytes > 0 ? Math.floor(Math.log(bytes) / Math.log(1024)) : 0)
  const value = bytes / 1024 ** index
  return `${index === 0 || value >= 100 ? Math.round(value) : Number(value.toFixed(1))} ${units[index]}`
}

/** The calendar day of an ISO time. */
export function day(time: string) {
  return time.slice(0, 10)
}
