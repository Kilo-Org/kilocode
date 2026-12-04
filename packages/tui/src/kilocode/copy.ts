import { dict } from "@kilocode/kilo-i18n/en"

export type KiloCopyKey = keyof typeof dict

/** One Kilo TUI string from `@kilocode/kilo-i18n/en`, with its `{{name}}` placeholders filled. */
export function kiloCopy(key: KiloCopyKey, params: Record<string, string | number> = {}): string {
  return Object.entries(params).reduce<string>(
    // A function replacer inserts the value verbatim; a string one expands `$&`, `$'` and `$$` in it.
    (text, [name, value]) => text.replaceAll(`{{${name}}}`, () => String(value)),
    dict[key] ?? key,
  )
}
