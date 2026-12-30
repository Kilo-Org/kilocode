import { Duration, Effect, Schema } from "effect"
import { assertNetwork } from "@kilocode/sandbox"
import { serveAccount } from "@/kilocode/account/serve"
import { resolveKey } from "@/kilocode/provider/static-key"

export const MAX_KILO_EXA_RESULTS = 10

const ExaResult = Schema.Struct({
  title: Schema.optional(Schema.String),
  url: Schema.String,
  publishedDate: Schema.optional(Schema.String),
  author: Schema.optional(Schema.String),
  highlights: Schema.optional(Schema.Array(Schema.String)),
})

const ExaResponse = Schema.Struct({
  results: Schema.Array(ExaResult),
})

const NO_RESULTS = "No search results found. Please try a different query."

const formatResults = (data: Schema.Schema.Type<typeof ExaResponse>): string => {
  if (data.results.length === 0) return NO_RESULTS
  return data.results
    .map((r, i) => {
      const head = `[${i + 1}] ${r.title ?? r.url}\n${r.url}${r.publishedDate ? ` (${r.publishedDate})` : ""}`
      const hl = r.highlights?.length ? `\n${r.highlights.map((h) => `> ${h}`).join("\n")}` : ""
      return `${head}${hl}`
    })
    .join("\n\n")
}

export type KiloExaParams = {
  query: string
  type?: string
  numResults?: number
}

export const callKiloExa = Effect.fn("WebSearchKiloExa.call")(function* (
  params: KiloExaParams,
  abort: AbortSignal,
  required: boolean,
) {
  // Managed requests use a pinned transport. Leave restricted sessions on the sandbox-aware MCP client.
  const network = yield* Effect.result(assertNetwork("tool:websearch", "executeTool"))
  if (network._tag === "Failure") {
    if (required) return yield* Effect.fail(network.failure)
    return undefined
  }
  // Kilo search accepts only a signed-in session, never KILO_API_KEY, and a key run never spends the saved login (D17).
  if (resolveKey().kind !== "none") {
    if (required)
      return yield* Effect.die(
        new Error(
          "Kilo web search needs a signed-in Kilo account. Unset KILO_API_KEY and run kilo account login, or set KILO_WEBSEARCH_PROVIDER=exa to use MCP.",
        ),
      )
    return undefined
  }
  const body = JSON.stringify({
    query: params.query,
    type: params.type ?? "auto",
    numResults: Math.min(params.numResults ?? MAX_KILO_EXA_RESULTS, MAX_KILO_EXA_RESULTS),
    contents: { highlights: true },
  })
  const response = yield* Effect.promise((signal) => serveAccount.exa(body, AbortSignal.any([signal, abort]))).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(25),
      orElse: () => Effect.die(new Error("kilo exa request timed out")),
    }),
  )
  if (!response) {
    if (required)
      return yield* Effect.die(
        new Error(
          "KILO_WEBSEARCH_PROVIDER=kilo-exa requires Kilo search access. Set KILO_WEBSEARCH_PROVIDER=exa to use MCP.",
        ),
      )
    return undefined
  }
  const status = response.status
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    if (status === 401 || status === 403)
      return yield* Effect.die(
        new Error(`Kilo exa request unauthorized (${status}); run \`kilo account logout\` then \`kilo account login\``),
      )
    return yield* Effect.die(new Error(`Kilo exa request failed (${status})`))
  }
  const data: unknown = yield* Effect.promise(() => response.json())
  const decode = Schema.decodeUnknownEffect(ExaResponse)
  const parsed = yield* decode(data).pipe(Effect.orDie)
  return formatResults(parsed)
})
