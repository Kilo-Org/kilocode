import * as Log from "@opencode-ai/core/util/log"
import { generate, messages } from "@/kilocode/branch-name"
import { AccountContextError } from "@/kilocode/permission/account-context-wire"
import { Current } from "@/kilocode/permission/managed-context"
import { ManagedInferenceError } from "@/kilocode/provider/managed-inference"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { mapStorageNotFound } from "@/server/routes/instance/httpapi/handlers/session-errors"
import { Cause, Effect, Option } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { BranchNamePayload } from "../groups/branch-name"
import * as OptionalTelemetry from "@/kilocode/telemetry"

const log = Log.create({ service: "branch-name" })

export const branchNameHandlers = HttpApiBuilder.group(InstanceHttpApi, "branch-name", (handlers) =>
  Effect.gen(function* () {
    const session = yield* Session.Service

    const handle = Effect.fn("BranchNameHttpApi.generate")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof BranchNamePayload.Type
    }) {
      const id = ctx.params.sessionID
      yield* mapStorageNotFound(session.get(id))
      const rev = OptionalTelemetry.revision()
      const binding = yield* session.admit(id)
      const permit = yield* session.telemetry(id, binding, rev)
      const branch = yield* Effect.gen(function* () {
        const history = yield* session.messages({ sessionID: id })
        return yield* generate({
          sessionID: id,
          messages: messages(history, ctx.payload.prompt),
          providerID: ctx.payload.providerID,
          modelID: ctx.payload.modelID,
        })
      }).pipe(
        Effect.provideService(Current, binding),
        Effect.timeoutOption("10 seconds"),
        Effect.provideService(OptionalTelemetry.Scope, permit),
        Effect.map(Option.getOrNull),
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause)
          if (error instanceof ManagedInferenceError && error.denial) {
            return Effect.fail(new AccountContextError(error.denial))
          }
          log.error("generation failed", { error: Cause.pretty(cause) })
          return Effect.succeed(null)
        }),
      )
      return { branch }
    })

    return handlers.handle("generate", handle)
  }),
)
