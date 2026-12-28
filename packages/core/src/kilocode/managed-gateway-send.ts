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
      try: (signal) =>
        fetch(url, {
          method,
          headers: outbound.headers,
          body: outbound.body,
          signal,
          redirect: "error",
          timeout: false,
          verbose: false,
          tls: { rejectUnauthorized: true },
        }),
      catch: (error) => (error instanceof Error ? error : new Error("Managed Gateway fetch failed")),
    })
    if (outbound.accept)
      yield* outbound.accept.pipe(
        Effect.onError(() => Effect.tryPromise(async () => response.body?.cancel()).pipe(Effect.ignore)),
      )
    const target = HttpClientRequest.fromWeb(new Request(url, { method }))
    if (response.status >= 400) {
      // A Gateway refusal invalidates the exact minted bearer before the error reaches the client; the refusal is
      // terminal and never replayed, even when the error body is rewritten to its typed Kilo message.
      const refused = response.status === 401 || response.status === 403
      if (refused && outbound.refused) yield* outbound.refused(response.status)
      const normalizeError = outbound.normalizeError
      const rewritten = normalizeError ? yield* Effect.promise(() => normalizeError(response)) : response
      const headers = new Headers(rewritten.headers)
      if (refused) headers.set("x-should-retry", "false")
      return HttpClientResponse.fromWeb(
        target,
        new Response(rewritten.body, { status: rewritten.status, statusText: rewritten.statusText, headers }),
      )
    }
    if (outbound.normalizeStream && response.headers.get("content-type")?.includes("text/event-stream")) {
      return HttpClientResponse.fromWeb(target, outbound.normalizeStream(response))
    }
    return HttpClientResponse.fromWeb(target, response)
  })
}

/**
 * The middleware for one Kilo generation path; undefined for every other provider. Callers gate this on the host's
 * `Transport.Routing` capability: a Kilo host routes and fails closed here, while a host without the capability never
 * asks for this middleware and keeps its configured transport.
 */
export function middleware(input: Transport.PrepareInput & { location: Transport.Ref }): HttpMiddleware | undefined {
  if (input.ref.providerID !== "kilo") return undefined
  return (request) => HttpClientRequest.toWeb(request).pipe(Effect.flatMap((web) => send(input, web)))
}

/**
 * A live check that a non-Kilo provider may send now. The Kilo host registers it per Location so the stateless
 * generation paths (`Generate.text`, image, decision and video) reload the account and organization policy at their
 * dispatch boundary too: those calls never pass the session `model.request` hook.
 */
export type Guard = () => Effect.Effect<void, Error>
const guards = new Map<string, { guard: Guard }>()

export function registerGuard(location: Transport.Ref, guard: Guard): () => void {
  const id = Transport.key(location)
  const registration = { guard }
  guards.set(id, registration)
  return () => {
    if (guards.get(id) === registration) guards.delete(id)
  }
}

/** Wraps a whole effect (media submits, polls and results) in the managed middleware. */
export function boundary(input: Transport.PrepareInput & { location: Transport.Ref }): HttpMiddleware {
  const managed = middleware(input)
  if (managed) return managed
  return (request, handler) =>
    Effect.gen(function* () {
      const guard = guards.get(Transport.key(input.location))?.guard
      if (guard) yield* guard()
      return yield* handler(request)
    })
}
