import type { Plugin } from "@opencode/plugin/effect"
import { Cause, Effect, type Schema } from "effect"

type Entry = { readonly key: string; readonly value: Schema.Json }

/** Pages through a storage prefix. A failed or defective scan keeps the entries already read and reports why. */
export function scan(ctx: Plugin.Context, from: string) {
  const entries: Entry[] = []
  return Effect.gen(function* () {
    let after: string | undefined
    do {
      const page = yield* ctx.storage.scan({ prefix: from, after })
      entries.push(...page.entries)
      after = page.next
    } while (after !== undefined)
    return { entries, error: undefined as string | undefined }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed({ entries, error: Cause.pretty(cause) }),
    ),
  )
}
