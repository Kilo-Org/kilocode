import { AccountError } from "./uts"

/**
 * The one URL shape an OS browser launcher may open for sign-in: HTTPS anywhere, or plain HTTP only on the
 * loopback the development issuer lives on. Control characters, surrounding whitespace and embedded credentials
 * never reach a shell, `open` arguments, or `ShellExecuteW`. Returns the canonical href to execute.
 */
export function accountBrowserURL(url: string): string {
  const failure = "Kilo refused to open an unexpected sign-in URL; run account login --device instead"
  if (url !== url.trim() || /[\x00-\x1f\x7f]/.test(url)) throw new AccountError(failure)
  const parsed = URL.parse(url)
  if (parsed === null || parsed.username || parsed.password) throw new AccountError(failure)
  if (parsed.protocol === "https:") return parsed.href
  if (parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) return parsed.href
  throw new AccountError(failure)
}
