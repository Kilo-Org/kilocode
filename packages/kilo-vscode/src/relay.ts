// Host side of the webview fetch bridge (relay) (see webview/transport.ts). It adds the server credentials, sends the request
// to the server and streams the response back to the webview.
import type { Request, ToHost, ToWebview } from "./protocol"

export type Target = { url: string; authorization: string }

const WEB = ["http:", "https:"]
const KILO_CONNECT = "/api/integration/kilo/connect/oauth"
const CONNECT_TIMEOUT = 15_000

function guidedReconnect(message: Request, path: string) {
  if (path !== KILO_CONNECT || message.method !== "POST" || message.body === undefined) return false
  try {
    const body: unknown = JSON.parse(message.body)
    return typeof body === "object" && body !== null && "reconnect" in body && body.reconnect === true
  } catch {
    return false
  }
}

export function bridge(input: {
  target: () => Promise<Target>
  post: (message: ToWebview) => void
  open?: (url: string, external: boolean) => void
  fetch?: typeof globalThis.fetch
  route?: (target: Target, url: URL) => Promise<Target>
  response?: (url: URL, response: Response) => Promise<Response>
  releaseProfileReconnect?: boolean
}) {
  const requests = new Map<number, AbortController>()
  const run = input.fetch ?? globalThis.fetch
  let reconnect: Target | undefined
  let disposed = false

  const release = (attempt: Target) => {
    // The panel's requests are about to be aborted. This exact DELETE belongs to the host instead.
    void run(attempt.url, {
      method: "DELETE",
      headers: { authorization: attempt.authorization },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    }).then((response) => response.body?.cancel()).catch(() => undefined)
  }

  const trackReconnect = (
    method: string,
    request: URL,
    response: Response,
    authorization: string,
    connectOwner: AbortSignal | undefined,
  ) => {
    if (!response.ok) return
    if (connectOwner) {
      return response
        .clone()
        .json()
        .catch(() => undefined)
        .then((body: { data?: { attemptID?: unknown } } | undefined) => {
          const id = body?.data?.attemptID
          if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) return
          const exact = new URL(request)
          exact.pathname += `/${id}`
          const owned = { url: exact.href, authorization }
          if (connectOwner.aborted) release(owned)
          else reconnect = owned
        })
    }
    if (!reconnect) return
    if (method === "DELETE" && request.href === reconnect.url) reconnect = undefined
    else if (method === "POST" && request.pathname.endsWith("/confirm")) {
      const exact = new URL(reconnect.url)
      exact.pathname += "/confirm"
      if (request.href === exact.href) reconnect = undefined
    }
  }

  const send = async (message: Request) => {
    const abort = new AbortController()
    requests.set(message.id, abort)
    const result = await (async () => {
      const target = await input.target()
      const url = new URL(message.path, target.url)
      // The credential only goes to the server: the path comes from the webview and must stay on its origin.
      if (!message.path.startsWith("/") || url.origin !== new URL(target.url).origin)
        throw new Error(`Refused request outside the Kilo server: ${message.path}`)
      const routed = (await input.route?.(target, url)) ?? target
      const request = new URL(routed.url)
      request.pathname = url.pathname
      request.search = url.search
      const headers = new Headers(message.headers)
      headers.set("authorization", routed.authorization)
      if (abort.signal.aborted) return
      const ownedConnect = input.releaseProfileReconnect === true && guidedReconnect(message, request.pathname)
      const result = await run(request.href, {
        method: message.method,
        headers,
        body: message.body,
        // Only this connect may outlive the panel, so the host can still learn the exact ID to release.
        signal: ownedConnect ? AbortSignal.timeout(CONNECT_TIMEOUT) : abort.signal,
      })
      const tracking =
        input.releaseProfileReconnect &&
        trackReconnect(message.method, request, result, routed.authorization, ownedConnect ? abort.signal : undefined)
      if (tracking) await tracking
      if (abort.signal.aborted) {
        if (ownedConnect) await result.body?.cancel()
        return
      }
      const response = (await input.response?.(url, result)) ?? result
      if (abort.signal.aborted) return
      input.post({
        type: "response",
        id: message.id,
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers.entries()],
      })
      if (!response.body) return
      for await (const data of response.body) {
        if (abort.signal.aborted) break
        input.post({ type: "chunk", id: message.id, data })
      }
    })().then(
      () => undefined,
      (error: unknown) => error,
    )
    requests.delete(message.id)
    if (abort.signal.aborted) return
    if (result === undefined) return input.post({ type: "end", id: message.id })
    input.post({ type: "error", id: message.id, message: result instanceof Error ? result.message : String(result) })
  }

  return {
    receive(message: ToHost) {
      if (disposed) return
      if (message.type === "fetch") return void send(message)
      if (message.type === "abort") return requests.get(message.id)?.abort()
      // Tool metadata and external form fields come from the model or a server: open web links only, as main does.
      if (message.type === "open" && URL.canParse(message.url) && WEB.includes(new URL(message.url).protocol))
        input.open?.(message.url, message.external === true)
    },
    dispose() {
      disposed = true
      if (reconnect) release(reconnect)
      reconnect = undefined
      requests.forEach((abort) => abort.abort())
      requests.clear()
    },
  }
}
