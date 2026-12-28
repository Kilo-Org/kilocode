import { isKiloAuthKey } from "@opencode-ai/core/kilocode/account-key"

// kilocode_change - routes whose account state belongs to the local CLI.
//
// The sign-in lifecycle, session status, profile, organization selection,
// model/usage lookups and the Kilo Gateway destinations fenced with a typed
// `not_available_in_this_mode` refusal all read or govern the OS credential
// store owned by this process. Forwarding one of them to a remote workspace
// would let a remote server act on its own account instead of the local
// managed account. Workspace routing therefore checks this matcher before
// opaque hosted attachment precedence and before resolving or forwarding an
// explicit workspace selector.
//
// Callers that already have the router match should pass it: the matched
// pattern and decoded params identify the route exactly, so a percent-encoded
// dynamic provider id cannot disagree with the handler that will run.
export interface MatchedRoute {
  readonly path: string
  readonly params: Readonly<Record<string, string | undefined>>
}

export function isLocalAccountRoute(method: string, pathname: string, matched?: MatchedRoute): boolean {
  const raw = matched?.path ?? pathname
  const path = raw.length > 1 && raw.endsWith("/") ? raw.replace(/\/+$/, "") : raw
  // The router aliases HEAD to the matching GET route.
  const normalizedMethod = method.toUpperCase()
  const verb = normalizedMethod === "HEAD" ? "GET" : normalizedMethod

  // authorize and callback start/finish enrollment; the bare route is cancel.
  // The registered cancel route is literal `/provider/kilo/oauth`, while the
  // enrollment routes carry `:providerID`, so matched input must accept both.
  const oauth = matched
    ? /^\/provider\/(?::providerID|([^/]+))\/oauth(?:\/(authorize|callback|confirm))?$/.exec(path)
    : /^\/provider\/([^/]+)\/oauth(?:\/(authorize|callback|confirm))?$/.exec(path)
  if (oauth) {
    const provider = matched ? (oauth[1] ?? matched.params.providerID) : oauth[1]
    if (isKiloAuthKey(provider ?? "")) {
      // The bare route is the cancel call; the confirm route exists only in managed mode but its 404 stays local.
      if (!oauth[2]) return verb === "DELETE"
      return verb === "POST"
    }
  }

  // The local management key cannot be written or revoked through a remote.
  const authProvider = matched
    ? path === "/auth/:providerID"
      ? matched.params.providerID
      : undefined
    : path.startsWith("/auth/")
      ? path.slice("/auth/".length)
      : undefined
  if ((verb === "PUT" || verb === "DELETE") && isKiloAuthKey(authProvider ?? "")) return true

  if (
    verb === "GET" &&
    (path === "/kilo/auth-status" ||
      path === "/kilo/profile" ||
      path === "/kilo/modes" ||
      path === "/kilo/notifications" ||
      path === "/kilo/models/images" ||
      path === "/kilo/models/transcriptions" ||
      path === "/indexing/models" ||
      path === "/kilocode/provider-usage")
  )
    return true
  if (
    verb === "POST" &&
    (path === "/kilo/organization" ||
      path === "/kilo/organization/start" ||
      path === "/kilo/organization/complete" ||
      path === "/kilo/audio/transcriptions" ||
      path === "/kilocode/provider-usage/refresh")
  )
    return true

  if (verb === "DELETE" && path === "/kilo/organization") return true

  // Kilo Gateway destinations whose managed handler answers a typed
  // `not_available_in_this_mode` refusal instead of legacy remote data.
  if (
    verb === "GET" &&
    (path === "/kilo/cloud-sessions" ||
      (matched ? path === "/kilo/cloud/session/:id" : /^\/kilo\/cloud\/session\/[^/]+$/.test(path)))
  )
    return true
  if (verb === "POST" && path === "/kilo/cloud/session/import") return true
  return false
}
