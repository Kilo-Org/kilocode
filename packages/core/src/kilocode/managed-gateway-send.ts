import type { HttpHandler, HttpMiddleware } from "@opencode/ai/route"
import { Effect } from "effect"
import { FetchHttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import * as Transport from "./managed-gateway-transport.js"

// Every Kilo generation path (chat, stateless text, image, decision and video) sends through this one boundary. It
// authorizes the exact destination with the exact account version, applies the privacy rewrite before the final
// account fence, sends materialized bytes, and evicts the exact minted bearer a Gateway refusal used. A Kilo request
// with no registered sender is refused; it never falls back to ordinary transport or a stored credential.
const fetchInit = { redirect: "error", verbose: false, tls: { rejectUnauthorized: true } } as const

function exchange(
  sender: Transport.Prepare,
  input: Transport.PrepareInput,
  request: Request,
  handler: HttpHandler,
): Effect.Effect<HttpClientResponse.HttpClientResponse, Error> {
  return Effect.gen(function* () {
    const outbound = yield* sender(input, request)
    const target = HttpClientRequest.fromWeb(
      new Request(outbound.request.url, { method: outbound.request.method, headers: outbound.headers }),
    )
    const sent = outbound.body === undefined
      ? target
      : HttpClientRequest.bodyUint8Array(target, outbound.body, outbound.headers.get("content-type") ?? undefined)
    const response = yield* handler(sent).pipe(Effect.provideService(FetchHttpClient.RequestInit, fetchInit))
    if (outbound.refused) yield* outbound.refused(response.status)
    return response
  })
}

/** The middleware for one Kilo generation path; undefined for every other provider. */
export function middleware(input: Transport.PrepareInput & { location: Transport.Ref }): HttpMiddleware | undefined {
  if (input.ref.providerID !== "kilo") return undefined
  return (request, handler) =>
    Effect.gen(function* () {
      const sender = Transport.lookup(input.location, input.ref.providerID)
      if (!sender) return yield* Effect.fail(new Error("The Kilo managed account sender is unavailable."))
      const web = yield* HttpClientRequest.toWeb(request)
      return yield* exchange(sender, input, web, handler)
    })
}

/** Wraps a whole effect (media submits, polls and results) in the managed middleware. */
export function boundary(input: Transport.PrepareInput & { location: Transport.Ref }): HttpMiddleware {
  return middleware(input) ?? ((request, handler) => handler(request))
}
