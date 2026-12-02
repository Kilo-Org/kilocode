import type { HttpMiddleware } from "@opencode/ai/route"
import { Effect } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
import * as Transport from "./managed-gateway-transport.js"

export function send(
  input: Transport.PrepareInput & { location: Transport.Ref },
  request: Request,
): Effect.Effect<HttpClientResponse.HttpClientResponse, Error> {
  return Effect.gen(function* () {
    const sender = Transport.lookup(input.location, input.ref.providerID)
    if (!sender) return yield* Effect.fail(new Error("The Kilo managed account sender is unavailable."))
    const outbound = yield* sender(input, request)
    const { url, method } = outbound.request
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(url, {
        method, headers: outbound.headers, body: outbound.body, signal,
        redirect: "error", timeout: false, verbose: false, tls: { rejectUnauthorized: true },
      }),
      catch: (error) => error instanceof Error ? error : new Error("Managed Gateway fetch failed"),
    })
    const target = HttpClientRequest.fromWeb(new Request(url, { method }))
    if (response.status !== 401 && response.status !== 403) return HttpClientResponse.fromWeb(target, response)
    if (outbound.refused) yield* outbound.refused(response.status)
    const headers = new Headers(response.headers)
    headers.set("x-should-retry", "false")
    return HttpClientResponse.fromWeb(target, new Response(response.body, { status: response.status, headers }))
  })
}

/** The middleware for one Kilo generation path; undefined for every other provider. */
export function middleware(input: Transport.PrepareInput & { location: Transport.Ref }): HttpMiddleware | undefined {
  if (input.ref.providerID !== "kilo") return undefined
  return (request) => HttpClientRequest.toWeb(request).pipe(Effect.flatMap((web) => send(input, web)))
}

/** Wraps a whole effect (media submits, polls and results) in the managed middleware. */
export function boundary(input: Transport.PrepareInput & { location: Transport.Ref }): HttpMiddleware {
  return middleware(input) ?? ((request, handler) => handler(request))
}
