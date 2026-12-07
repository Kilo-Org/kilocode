// kilocode_change - the TUI's own listener is local, so reach it directly over loopback
//
// Account mutations (authorize completion, cancel, confirm) are guarded by `isLocalAccountPeer`,
// which compares the request's `Host` header against the accepted socket's loopback local address.
// A wildcard bind (`0.0.0.0`, `::`) therefore rejects the bound URL itself: `Host: 0.0.0.0:<port>`
// never matches the `127.0.0.1:<port>` socket the client actually reached. The RPC listener reply
// carries only `url`, so derive the loopback authority from it. A loopback bind is left alone; a
// concrete non-loopback bind cannot reach loopback at all, so it is refused before startup.

/** A host a client can reach over loopback. */
export function isLoopbackHost(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "::1" || hostname === "[::1]") return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)
}

/** Whether the account server this client talks to is the local process. */
export function isLoopbackUrl(url: string): boolean {
  try {
    return isLoopbackHost(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * Account mutations are loopback-only: `isLocalAccountPeer` requires a loopback socket address and
 * a matching `Host`. A wildcard bind (and reconnecting over its loopback authority) and a loopback
 * bind both reach loopback. Any other concrete address never does, so managed sign-in cannot cancel
 * or confirm there and must refuse to start.
 */
export function loopbackCapableBind(hostname: string): boolean {
  if (hostname === "0.0.0.0" || hostname === "::" || hostname === "[::]") return true
  return isLoopbackHost(hostname)
}

export function loopbackUrl(bound: string): string {
  const url = new URL(bound)
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"
  else if (url.hostname === "[::]" || url.hostname === "::") url.hostname = "[::1]"
  return url.origin
}

type DirectRequestInit = RequestInit & { proxy?: false; timeout?: false; duplex?: "half" }

/**
 * Bun routes plain HTTP through `HTTP_PROXY`/`HTTPS_PROXY` unless `NO_PROXY` covers the host. The
 * private listener carries the worker's Basic credentials, so its traffic must never leave the
 * host: Bun's per-request `proxy: false` connects directly and ignores the proxy environment.
 *
 * A custom fetch replaces the SDK's stock wrapper, so it must repeat that wrapper's transport
 * options: `timeout: false` keeps a pending device enrollment alive past Bun's 5-minute idle
 * timeout, and `duplex: "half"` keeps streamed request bodies working.
 */
export const directFetch: typeof fetch = Object.assign(
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const options: DirectRequestInit = { ...init, duplex: "half", timeout: false, proxy: false }
    return globalThis.fetch(input, options)
  },
  {
    // A connection hint is the one fetch feature that would still consult the proxy environment.
    // The private listener is loopback, where a preconnect buys nothing, so skip it entirely.
    preconnect: () => Promise.resolve(),
  },
)
