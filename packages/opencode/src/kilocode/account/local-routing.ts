import { isKiloAuthKey, usesManagedKiloAccount } from "./mode"

// kilocode_change - routes whose account state belongs to the local CLI.
//
// In managed Kilo account mode the sign-in lifecycle, session status, profile,
// organization selection and the Kilo Gateway destinations fenced with a typed
// `not_available_in_this_mode` refusal all read or govern the OS credential
// store owned by this process. Forwarding one of them to a remote workspace
// would let a remote server act on its own account, or answer with legacy
// data, instead of the local managed account. Workspace routing therefore
// checks this matcher before opaque hosted attachment precedence and before
// resolving or forwarding an explicit workspace selector.
//
// The matcher is inactive unless managed account mode is opted in, so the
// legacy default keeps forwarding these routes exactly as before.
export function isManagedLocalAccountRoute(method: string, pathname: string): boolean {
  if (!usesManagedKiloAccount()) return false
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.replace(/\/+$/, "") : pathname
  const verb = method.toUpperCase()

  // authorize and callback start/finish enrollment; the bare route is cancel.
  const oauth = /^\/provider\/([^/]+)\/oauth(?:\/(authorize|callback))?$/.exec(path)
  if (oauth && isKiloAuthKey(oauth[1] ?? "") && (oauth[2] ? verb === "POST" : verb === "DELETE")) return true

  // The local management key cannot be written or revoked through a remote.
  if ((verb === "PUT" || verb === "DELETE") && path.startsWith("/auth/") && isKiloAuthKey(path.slice("/auth/".length)))
    return true

  if (
    verb === "GET" &&
    (path === "/kilo/auth-status" ||
      path === "/kilo/profile" ||
      path === "/kilo/modes" ||
      path === "/kilo/notifications")
  )
    return true
  // Organization selection rebinds the local managed account.
  if (verb === "POST" && path === "/kilo/organization") return true

  // Kilo Gateway destinations whose managed handler answers a typed
  // `not_available_in_this_mode` refusal instead of legacy remote data.
  if (verb === "GET" && (path === "/kilo/cloud-sessions" || /^\/kilo\/cloud\/session\/[^/]+$/.test(path))) return true
  if (verb === "POST" && path === "/kilo/cloud/session/import") return true
  return false
}
