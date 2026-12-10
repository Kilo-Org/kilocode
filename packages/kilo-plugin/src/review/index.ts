export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { Bus } from "@opencode/core/bus"
import { SessionEvent } from "@opencode/schema/session-event"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Effect } from "effect"
import { help, parseArgs } from "./args"
import { initEnv } from "./env"
import { initScope } from "./scope"
import { resolvePolicySource } from "./policyText"
import { generatePrompt } from "./prompt"

export const name = "review"
export const description = "review changes; use --help for targets, effort, and guidance"

export const Plugin = define({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    const bus = yield* Bus.Service
    // Probe git remotes and gh auth once, when a review actually needs repository context.
    const env = yield* Effect.cached(initEnv(ctx, bus))

    yield* ctx.command.transform((editor) =>
      editor.add({
        name,
        description,
        execute: (input) =>
          Effect.gen(function* () {
            if (input.prompt.text.trim() === "--help") {
              const text = help()
              yield* bus.publish(SessionEvent.Synthetic, { sessionID: input.sessionID, text, description: text })
              return
            }
            const refs = yield* ctx.vcs.branch.list().pipe(
              Effect.map((result) => new Set(result.data)),
              Effect.orElseSucceed(() => new Set<string>()),
            )
            const args = parseArgs(input.prompt.text, refs)
            if ("reason" in args) return yield* Effect.fail(new Error(args.reason))
            const resolved = yield* env
            const scope = yield* initScope(args, resolved)
            const policy = yield* resolvePolicySource({
              directory: resolved.directory,
              scope,
              githubRepos: resolved.githubRepos,
              localPolicy: args.localPolicy,
            })
            if (policy.kind === "none" && policy.reason) {
              yield* bus.publish(TuiEvent.ToastShow, {
                message: policy.reason,
                variant: "warning",
                duration: 10_000,
              })
            }
            const text = generatePrompt({ args, scope, policy })

            yield* ctx.session
              .prompt({
                ...input.prompt,
                sessionID: input.sessionID,
                text,
                metadata: KiloPromptInjected.command(name, input.prompt.text),
                delivery: input.delivery,
              })
              .pipe(Effect.asVoid)
          }),
      }),
    )
  }),
})
