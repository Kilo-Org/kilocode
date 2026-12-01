// Host side of the webview fetch bridge (relay) (see webview/transport.ts). It adds the server credentials, sends the request
// to the server and streams the response back to the webview.
import type { Request, ToHost, ToWebview } from "./protocol"

export type Target = { url: string; authorization: string }

const WEB = ["http:", "https:"]

export function bridge(input: {
  target: () => Promise<Target>
  post: (message: ToWebview) => void
  open?: (url: string, external: boolean) => void
  fetch?: typeof globalThis.fetch
  route?: (target: Target, url: URL) => Promise<Target>
  response?: (url: URL, response: Response) => Promise<Response>
}) {
  const requests = new Map<number, AbortController>()
  const run = input.fetch ?? globalThis.fetch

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
      const result = await run(request.href, {
        method: message.method,
        headers,
        body: message.body,
        signal: abort.signal,
      })
      const response = (await input.response?.(url, result)) ?? result
      input.post({
        type: "response",
        id: message.id,
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers.entries()],
      })
      if (!response.body) return
      for await (const data of response.body) input.post({ type: "chunk", id: message.id, data })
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
      if (message.type === "fetch") return void send(message)
      if (message.type === "abort") return requests.get(message.id)?.abort()
      // Tool metadata and external form fields come from the model or a server: open web links only, as main does.
      if (message.type === "open" && URL.canParse(message.url) && WEB.includes(new URL(message.url).protocol))
        input.open?.(message.url, message.external === true)
    },
    dispose() {
      requests.forEach((abort) => abort.abort())
      requests.clear()
    },
  }
}
