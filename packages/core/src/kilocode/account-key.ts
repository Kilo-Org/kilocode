/** The one Kilo account row this client never reads, stores or sends outside UTS. */
export function isKiloAuthKey(key: string) {
  return key.replace(/\/+$/, "") === "kilo"
}
