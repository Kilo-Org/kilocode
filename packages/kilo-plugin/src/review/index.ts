export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { Effect } from "effect"
import PROMPT from "./review.txt"
import { resolveScope } from "./scope"

export const name = "review"
export const description = "review changes [uncommitted|staged|unpushed|branch|commit|pr]"

/** The prompt of one `/review` invocation: the text typed after the command replaces `$ARGUMENTS`. */
export function template(input: string) {
  return PROMPT.replaceAll("$ARGUMENTS", () => input.trim())
}

// The command registry keeps the last definition of a name. This plugin runs after the built-in plugins and before the
// config plugins, so it replaces the built-in `review`, and a config-defined `review` still replaces it.
export const Plugin = define({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.command.transform((editor) =>
      editor.add({
        name,
        description,
        execute: (input) =>
          Effect.gen(function* () {
            const info = (yield* ctx.vcs.get()).data
            const status = (yield* ctx.vcs.status()).data
            const base = yield* ctx.vcs.base().pipe(
              Effect.map((result) => result.data),
              Effect.orElseSucceed(() => null),
            )
            const committed = base
              ? yield* ctx.vcs.diff({ mode: "committed", base: base.ref }).pipe(
                  Effect.map((result) => result.data),
                  Effect.orElseSucceed(() => undefined),
                )
              : undefined

            yield* Effect.logInfo("review scope", resolveScope({ info, status, base, committed }))

            yield* ctx.session
              .prompt({
                ...input.prompt,
                sessionID: input.sessionID,
                text: template(input.prompt.text),
                metadata: KiloPromptInjected.command(name, input.prompt.text),
                delivery: input.delivery,
              })
              .pipe(Effect.asVoid)
          }),
      }),
    )
  }),
})
