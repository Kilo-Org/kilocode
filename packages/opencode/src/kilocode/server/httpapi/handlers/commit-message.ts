import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { EffectBridge } from "@/effect/bridge"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { Config } from "@/config/config"
import { generateCommitMessage, NoChangesError } from "@/kilocode/commit-message"
import { CommitMessageFailedError, CommitMessageNoChangesError, CommitMessagePayload } from "../groups/commit-message"
import { trackClientFlowFailure } from "@/kilocode/client-flow-telemetry"

export const commitMessageHandlers = HttpApiBuilder.group(InstanceHttpApi, "commit-message", (handlers) =>
  Effect.gen(function* () {
    const config = yield* Config.Service

    const generate = Effect.fn("CommitMessageHttpApi.generate")(function* (ctx: {
      payload: typeof CommitMessagePayload.Type
    }) {
      const cfg = yield* config.get()
      const prompt = cfg.commit_message?.prompt || undefined
      const result = yield* EffectBridge.fromPromise(() =>
        generateCommitMessage({
          path: ctx.payload.path,
          selectedFiles: ctx.payload.selectedFiles ? [...ctx.payload.selectedFiles] : undefined,
          previousMessage: ctx.payload.previousMessage,
          prompt,
          language: ctx.payload.language,
          providerID: ctx.payload.providerID,
          modelID: ctx.payload.modelID,
        }),
      ).pipe(
        Effect.catchDefect((defect) => {
          if (defect instanceof NoChangesError) {
            return Effect.fail(new CommitMessageNoChangesError({ message: defect.message }))
          }
          if (defect instanceof Error) {
            trackClientFlowFailure("commit_message", "generation_failed")
            return Effect.fail(new CommitMessageFailedError({ message: defect.message }))
          }
          return Effect.die(defect)
        }),
      )
      return { message: result.message }
    })

    return handlers.handle("generate", generate)
  }),
)
