import { Effect } from "effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import { KiloSessionPromptQueue } from "./prompt-queue"

export namespace KiloSessionCompaction {
  type Store = {
    updateMessage: <T extends MessageV2.Info>(msg: T) => Effect.Effect<T>
    updatePart: <T extends MessageV2.Part>(part: T) => Effect.Effect<T>
  }

  export function create(input: {
    session: Store
    sessionID: SessionID
    agent: string
    model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
    auto: boolean
    overflow?: boolean
  }) {
    return Effect.gen(function* () {
      const msg = yield* input.session.updateMessage({
        id: MessageID.ascending(),
        role: "user",
        model: input.model,
        sessionID: input.sessionID,
        agent: input.agent,
        time: { created: Date.now() },
      })
      yield* input.session.updatePart({
        id: PartID.ascending(),
        messageID: msg.id,
        sessionID: msg.sessionID,
        type: "compaction",
        auto: input.auto,
        overflow: input.overflow,
      })
      KiloSessionPromptQueue.retarget(input.sessionID, msg.id)
      return msg
    })
  }

  /** filterCompacted keeps a summary only when it has finish and no error. */
  export function seal<Fallback extends "continue" | "stop" | "compact">(
    message: MessageV2.Assistant,
    fallback: Fallback,
  ) {
    if (message.finish) return { fallback, changed: false as const, failed: false as const }
    message.time.completed ??= Date.now()
    if (fallback === "continue" && !message.error) {
      message.finish = "unknown"
      return { fallback, changed: true as const, failed: false as const }
    }
    const failed = message.error == null
    message.error ??= new MessageV2.APIError({
      message: "Compaction ended before the summary finished",
      isRetryable: true,
    }).toObject()
    message.finish = "error"
    return { fallback: "stop" as const, changed: true as const, failed }
  }
}
