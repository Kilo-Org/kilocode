import { Effect, Schema } from "effect"
import path from "path"
import * as Tool from "@/tool/tool"
import { KiloIndexing } from "@/kilocode/indexing"
import { Instance } from "@/kilocode/instance"
import { empty, normalizePath, scope } from "./semantic-search-output"

import DESCRIPTION from "./semantic-search.txt"

const Parameters = Schema.Struct({
  query: Schema.String.annotate({
    description: "The search query, expressed in natural language.",
  }),
  path: Schema.optional(Schema.String).annotate({
    description:
      "Limit search to a subdirectory, relative to the indexed root. Leave empty to search the whole indexed root.",
  }),
})

type SearchResult = {
  filePath: string
  score: number
  startLine: number
  endLine: number
  codeChunk: string
}

type Meta = {
  results: SearchResult[]
  /** Absolute root the index covers, so a caller can tell what was actually searched. */
  root: string
  /** Index state at query time; only resolved when nothing matched. */
  state?: KiloIndexing.Status["state"]
}

const SEARCH_TIMEOUT_MS = 5 * 60 * 1000

function timeoutMessage(ms: number, root: string) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  const minutes = Math.round(seconds / 60)
  const after =
    seconds >= 60 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${seconds} second${seconds === 1 ? "" : "s"}`
  return `Codebase search stopped after ${after}: the index for ${root} is not ready. Open the concrete project folder or rebuild the index, then retry.`
}

/**
 * Bound a search so a stalled or unready index cannot hold the turn open.
 * The deadline rejects with an actionable message, and the caller's abort
 * signal and the effect's interruption both cancel the underlying request.
 */
export function search(
  query: string,
  prefix: string | undefined,
  root: string,
  abort: AbortSignal,
  ms = SEARCH_TIMEOUT_MS,
) {
  return Effect.tryPromise({
    try: (signal) => KiloIndexing.search(query, prefix, AbortSignal.any([abort, signal])),
    catch: (err) => (err instanceof Error ? err : new Error(String(err))),
  }).pipe(
    Effect.timeoutOrElse({
      duration: ms,
      orElse: () => Effect.fail(new Error(timeoutMessage(ms, root))),
    }),
  )
}

export const SemanticSearchTool = Tool.define(
  "semantic_search",
  Effect.succeed({
    description: DESCRIPTION,
    parameters: Parameters,
    execute: (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ): Effect.Effect<Tool.ExecuteResult<Meta>> =>
      Effect.gen(function* () {
        if (!params.query) {
          throw new Error("query is required")
        }

        yield* ctx.ask({
          permission: "semantic_search",
          patterns: [params.query],
          always: ["*"],
          metadata: {
            query: params.query,
            path: params.path,
          },
        })

        const prefix = normalizeSearchPath(params.path)
        const root = normalizePath(Instance.directory)
        const matches = yield* search(params.query, prefix, root, ctx.abort)

        const results = matches.flatMap<SearchResult>((item) => {
          const payload = item.payload
          if (!payload) return []
          if (
            typeof payload.filePath !== "string" ||
            typeof payload.codeChunk !== "string" ||
            typeof payload.startLine !== "number" ||
            typeof payload.endLine !== "number"
          ) {
            return []
          }

          return [
            {
              filePath: normalizePath(payload.filePath),
              score: item.score,
              startLine: payload.startLine,
              endLine: payload.endLine,
              codeChunk: payload.codeChunk,
            },
          ]
        })

        if (results.length === 0) {
          // An empty result set is ambiguous: the index may be disabled, still
          // building, or broken. Report which, so the caller does not read this
          // as proof that no matching code exists.
          const status = yield* Effect.promise(() =>
            KiloIndexing.current().then(
              (value) => value,
              () => undefined,
            ),
          )
          return {
            title: "Codebase Search",
            metadata: {
              results,
              root,
              state: status?.state,
            },
            output: empty(params.query, root, prefix, status),
          }
        }

        const output = [
          `Found ${results.length} result${results.length === 1 ? "" : "s"} for "${params.query}" in ${scope(root, prefix)}.`,
          "",
          ...results.flatMap((item, index) => {
            return [
              `${index + 1}. ${item.filePath}:${item.startLine}-${item.endLine} (score ${item.score.toFixed(4)})`,
              item.codeChunk,
              "",
            ]
          }),
        ]

        return {
          title: "Codebase Search",
          metadata: {
            results,
            root,
          },
          output: output.join("\n").trim(),
        }
      }).pipe(Effect.orDie),
  }),
)

function normalizeSearchPath(input?: string): string | undefined {
  if (!input) return undefined

  const absolute = path.resolve(Instance.directory, input)
  const relative = path.relative(Instance.directory, absolute)
  if (!relative || relative === ".") return undefined
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new Error(`path must be within the current workspace: ${input}`)
  }
  return path.normalize(relative)
}
