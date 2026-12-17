/**
 * Normalize any http/https URLs in a string so that IDN/Unicode hostnames are
 * converted to their punycode ASCII form, preventing homograph attacks in
 * permission dialogs where visually identical Unicode characters (e.g. Cyrillic
 * 'а' U+0430) could impersonate trusted domains (e.g. 'apitest.com').
 *
 * Example: "curl https://аpitest.com/status" (Cyrillic а)
 *       → "curl https://xn--pitest-2nf.com/status"
 *
 * Trailing sentence punctuation (. , ! ? ; :) that \S+ would otherwise consume
 * into the URL match is stripped before parsing and left in place afterward, so
 * plain-text prose like "see https://example.com." is returned unchanged.
 *
 * Only the hostname is replaced, not the full href, to avoid side-effects such
 * as new URL() appending a trailing slash to bare origins. Userinfo, port, path,
 * query and fragment are left exactly as written.
 */
export function normalizeUrls(text: string) {
  return text.replace(/https?:\/\/\S+/g, (match) => {
    // Strip trailing sentence punctuation that \S+ greedily consumes but that
    // is almost certainly not part of the URL (e.g. "visit https://x.com.").
    const stripped = match.replace(/[.,!?;:)"'\]>]+$/, "")
    const tail = match.slice(stripped.length)
    try {
      const parsed = new URL(stripped)
      // Locate the raw hostname inside the authority so only that slice is
      // replaced. The authority ends at the first "/", "\\", "?" or "#" (the URL
      // parser treats "\\" like "/" for http), userinfo ends at the last "@",
      // and the hostname ends at the port colon (or the closing "]" of an IPv6
      // literal). Using href would add a trailing slash to bare origins.
      const afterScheme = stripped.indexOf("//") + 2
      const end = stripped.slice(afterScheme).search(/[/\\?#]/)
      const authority = end === -1 ? stripped.slice(afterScheme) : stripped.slice(afterScheme, afterScheme + end)
      const at = authority.lastIndexOf("@") + 1
      const start = afterScheme + at
      const host = authority.slice(at)
      const stop = host.startsWith("[") ? host.indexOf("]") + 1 : host.indexOf(":")
      const rawHostname = stop <= 0 ? host : host.slice(0, stop)
      if (rawHostname === parsed.hostname) return match // plain ASCII — nothing to change
      return stripped.slice(0, start) + parsed.hostname + stripped.slice(start + rawHostname.length) + tail
    } catch {
      return match
    }
  })
}
