import { kiloCopy, type KiloCopyKey } from "./copy"

export type BrowserCopyKey = KiloCopyKey

/** One Kilo browser string, with its `{{name}}` placeholders filled. */
export function browserCopy(key: BrowserCopyKey, params: Record<string, string | number> = {}) {
  return kiloCopy(key, params)
}
