// kilocode_change - verify local account mutations against the original TCP request
import type { HttpServerRequest } from "effect/http"
import { IncomingMessage } from "node:http"
import { isIPv4, isIPv6 } from "node:net"

const MAPPED_LOOPBACK = /^\[::ffff:7f([0-9a-f]{2}):([0-9a-f]{1,4})\]$/

function mappedLoopback(host: string): string | undefined {
  const mapped = MAPPED_LOOPBACK.exec(host)
  if (!mapped) return undefined
  const low = Number.parseInt(mapped[2], 16)
  return `127.${Number.parseInt(mapped[1], 16)}.${low >> 8}.${low & 255}`
}

function loopbackHost(address: string | undefined): string | undefined {
  if (address === undefined) return undefined
  if (isIPv4(address)) return address.startsWith("127.") ? address : undefined
  if (!isIPv6(address) || address.includes("%")) return undefined
  const host = new URL(`http://[${address}]`).hostname
  return host === "[::1]" || MAPPED_LOOPBACK.test(host) ? host : undefined
}

export function isLocalAccountPeer(request: HttpServerRequest.HttpServerRequest): boolean {
  // The adapter may rewrite its exposed remote address; only Node's socket is authoritative.
  const source = request.source
  if (!(source instanceof IncomingMessage)) return false
  const { localAddress, localPort, remoteAddress } = source.socket
  if (!loopbackHost(remoteAddress) || localPort === undefined) return false
  const local = loopbackHost(localAddress)
  if (local === undefined) return false

  // Host can select only an authority belonging to this socket, never supply a trusted origin itself.
  const authority = source.headers.host?.toLowerCase()
  if (authority === undefined) return false
  const port = localPort === 80 ? "" : `:${localPort}`
  const host = localPort === 80 ? authority.replace(/:80$/, "") : authority
  const mapped = mappedLoopback(local)
  if (host !== `localhost${port}` && host !== `${local}${port}` && !(mapped && host === `${mapped}${port}`)) {
    return false
  }
  const origin = source.headers.origin
  return origin === undefined || origin === `http://${host}`
}

// The `kilocode.gateway` methods that mutate the local account or read account-scoped data. Catalog reads
// (`models`, `catalog.status`, `models.*`) stay open: they carry no account data and remote clients need them.
const LOCAL_ACCOUNT_RPC_METHODS: Record<string, true> = {
  authStatus: true,
  "auth.logout": true,
  "auth.retryLegacyCleanup": true,
  profile: true,
  balance: true,
  kiloPass: true,
  byok: true,
  codingPlans: true,
  codingPlanUsage: true,
  "organization.set": true,
  modes: true,
  notifications: true,
  "audio.transcriptions": true,
  "session.metadata": true,
  "routers.list": true,
  "routers.add": true,
  "routers.remove": true,
  "routers.evalPlan": true,
  "routers.evalCase": true,
  "routers.evalConfig": true,
  "routers.evalResult": true,
}

export function requiresLocalAccountPeer(rpcID: string, method: string): boolean {
  return rpcID === "kilocode.gateway" && LOCAL_ACCOUNT_RPC_METHODS[method] === true
}

/**
 * True only when the request arrived over a TCP socket that is not the local peer. A request without a Node
 * socket never crossed the network (the embedded SDK host, in-process tests): its caller is already trusted
 * local code, so fencing it would only break embedding, not close a network hole.
 */
export function deniesLocalAccountPeer(request: HttpServerRequest.HttpServerRequest): boolean {
  return request.source instanceof IncomingMessage && !isLocalAccountPeer(request)
}
