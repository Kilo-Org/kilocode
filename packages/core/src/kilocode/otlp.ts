import { Effect, Layer, Option, Tracer } from "effect"
import { FetchHttpClient } from "effect/unstable/http"
import { OtlpSerialization, OtlpTracer } from "effect/unstable/observability"
import * as Optional from "./optional-telemetry"

export const traces = (options: Parameters<typeof OtlpTracer.make>[0]) =>
  Layer.effect(
    Tracer.Tracer,
    Effect.gen(function* () {
      const entries = new Map<string, Optional.Permit>()
      const spans = new WeakMap<Tracer.AnySpan, Optional.Permit>()
      const transport = async (url: RequestInfo | URL, init?: RequestInit) => {
        if (!(init?.body instanceof Uint8Array)) return new Response(null, { status: 204 })
        const payload = JSON.parse(new TextDecoder().decode(init.body)) as OtlpTracer.TraceData
        const permits = new Map<Optional.Permit, Promise<boolean>>()
        function allowed(permit?: Optional.Permit) {
          if (!permit?.current() || init?.signal?.aborted) return false
          const check =
            permits.get(permit) ??
            Promise.resolve()
              .then(() => permit.check(init?.signal ?? undefined))
              .catch(() => false)
          permits.set(permit, check)
          return check
        }
        const accepted = new Set<string>()
        for (const resource of payload.resourceSpans) {
          await Promise.all(
            resource.scopeSpans.flatMap((scope) =>
              scope.spans.map(async (span) => {
                const key = span.traceId + span.spanId
                if (await allowed(entries.get(key))) accepted.add(key)
              }),
            ),
          )
        }
        const sent: string[] = []
        const resourceSpans = payload.resourceSpans.map((resource) => ({
          ...resource,
          scopeSpans: resource.scopeSpans.map((scope) => ({
            ...scope,
            spans: scope.spans.filter((span) => {
              const key = span.traceId + span.spanId
              if (!accepted.has(key) || !entries.get(key)?.current()) {
                entries.delete(key)
                return false
              }
              sent.push(key)
              return true
            }),
          })),
        }))
        if (sent.length === 0) return new Response(null, { status: 204 })
        // This fetch runs per retry, after buffering and serialization.
        const response = await fetch(url, { ...init, body: JSON.stringify({ resourceSpans }), redirect: "error" })
        if (response.ok) for (const key of sent) entries.delete(key)
        return response
      }
      const tracer = yield* OtlpTracer.make(options).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provide(OtlpSerialization.layerJson),
        Effect.provideService(FetchHttpClient.Fetch, Object.assign(transport, { preconnect: fetch.preconnect })),
      )
      return Tracer.make({
        span(options) {
          const permit = Optional.current()
          if (!options.sampled || !permit?.current()) return new Tracer.NativeSpan(options)
          const parent = Option.filter(options.parent, (span) => spans.get(span) === permit)
          const links = options.links.filter((link) => spans.get(link.span) === permit)
          const span = tracer.span({ ...options, parent, links })
          spans.set(span, permit)
          const end = span.end.bind(span)
          span.end = (time, exit) => {
            if (!permit.current()) return
            if (entries.size >= 8_192) {
              const oldest = entries.keys().next()
              if (!oldest.done) entries.delete(oldest.value)
            }
            entries.set(span.traceId + span.spanId, permit)
            end(time, exit)
          }
          return span
        },
      })
    }),
  )
