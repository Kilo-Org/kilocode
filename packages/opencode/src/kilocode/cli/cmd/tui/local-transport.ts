// kilocode_change - the TUI's own listener is local, so reach it directly over loopback
//
// Account mutations (authorize completion, cancel, confirm) are guarded by `isLocalAccountPeer`,
// which compares the request's `Host` header against the accepted socket's loopback local address.
// A wildcard bind (`0.0.0.0`, `::`) therefore rejects the bound URL itself: `Host: 0.0.0.0:<port>`
// never matches the `127.0.0.1:<port>` socket the client actually reached. The RPC listener reply
// carries only `url`, so derive the loopback authority from it. A concrete bind is left alone: the
// TUI connects to that address, so its `Host` already matches the socket.

export function loopbackUrl(bound: string): string {
  const url = new URL(bound)
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"
  else if (url.hostname === "[::]" || url.hostname === "::") url.hostname = "[::1]"
  return url.origin
}

type DirectRequestInit = RequestInit & { proxy?: false }

/**
 * Bun routes plain HTTP through `HTTP_PROXY`/`HTTPS_PROXY` unless `NO_PROXY` covers the host. The
 * private listener carries the worker's Basic credentials, so its traffic must never leave the
 * host: Bun's per-request `proxy: false` connects directly and ignores the proxy environment.
 */
export const directFetch: typeof fetch = Object.assign(
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const options: DirectRequestInit = { ...init, proxy: false }
    return globalThis.fetch(input, options)
  },
  {
    // A connection hint is the one fetch feature that would still consult the proxy environment.
    // The private listener is loopback, where a preconnect buys nothing, so skip it entirely.
    preconnect: () => Promise.resolve(),
  },
)
