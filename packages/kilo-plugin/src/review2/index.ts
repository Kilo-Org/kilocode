export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { init as githubInit } from "./github"

export const Plugin = define({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    const ghResult = yield* githubInit(ctx.location.project.directory)
    const ghTag = ghResult.state
    switch (ghTag) {
      case "authUnverified": {
      }
      case "binaryMissing": {
      }
      case "unauthenticated": {
      }
      case "authenticated": {
      }
    }
  }),
})
