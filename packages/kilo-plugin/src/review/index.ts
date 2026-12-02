export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { Bus } from "@opencode/core/bus"
import { SessionEvent } from "@opencode/schema/session-event"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Effect, type Scope } from "effect"
import { help, parseArgs } from "./args"
import { initEnv } from "./env"
import { initScope } from "./scope"
import { readPolicyText } from "./policyText"
import { generatePrompt } from "./prompt"

export const name = "review"
export const description = "review changes; use --help for targets, effort, and guidance"

const POLICY_TOO_LARGE_NOTICE = "REVIEW.md exceeds the 32 KiB limit; using the built-in review policy instead."

export const Plugin = define<Bus.Service | Scope.Scope>({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    const bus = yield* Bus.Service
    const env = yield* initEnv(ctx, bus)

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
            const scope = yield* initScope(args, env)
            const policy = yield* readPolicyText({
              directory: env.directory,
              scope,
              githubRepos: env.githubRepos,
            })
            if (policy.kind === "too-large") {
              yield* bus.publish(TuiEvent.ToastShow, {
                message: POLICY_TOO_LARGE_NOTICE,
                variant: "warning",
                duration: 10_000,
              })
            }
            const policyText = policy.kind === "ok" ? policy.text : undefined
            const text = generatePrompt({ args, scope, policyText })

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
