import { expect, test } from "bun:test"
import { Effect } from "effect"
import type { OtlpTracer } from "effect/unstable/observability"
import { traces } from "../../src/kilocode/otlp"
import * as Optional from "../../src/kilocode/optional-telemetry"

test("guards optional spans at creation and on each serialized OTLP request including a retry", async () => {
  const batches: OtlpTracer.TraceData[] = []
  let open = true
  let live = true
  const changed = { current: () => true, check: async () => open }
  const expired = { current: () => live, check: async () => true }
  const personal = { current: () => true, check: async () => true }
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      expect(new URL(request.url).pathname).toBe("/v1/traces")
      batches.push(await request.json())
      if (batches.length === 1) {
        open = false
        return new Response(null, { status: 429, headers: { "retry-after": "0" } })
      }
      return new Response(null, { status: 204 })
    },
  })
  const span = (name: string, permit: Optional.Permit | null) =>
    Effect.void.pipe(Effect.withSpan(name), Effect.provideService(Optional.Scope, permit))
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* span("unknown", null)
      yield* span("expired in queue", expired)
      live = false
      yield* span("expired before capture", expired)
      yield* span("allowed then restricted", changed)
      yield* span("personal", personal)
    }).pipe(
      Effect.withSpan("unscoped parent"),
      Effect.provide(
        traces({
          url: new URL("/v1/traces", server.url).href,
          resource: { serviceName: "telemetry-test" },
          exportInterval: "1 hour",
          shutdownTimeout: "2 seconds",
        }),
      ),
    ),
  )
  const sent = batches.map((batch) =>
    batch.resourceSpans.flatMap((res) => res.scopeSpans.flatMap((scope) => scope.spans)),
  )
  expect(sent.map((batch) => batch.map((span) => span.name))).toEqual([
    ["allowed then restricted", "personal"],
    ["personal"],
  ])
  expect(sent.flat().every((span) => !span.parentSpanId)).toBe(true)
})
