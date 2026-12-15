import type { Credential } from "@opencode-ai/core/credential" // kilocode_change
import { Integration } from "@opencode-ai/core/integration"
import { Effect } from "effect"
import { HttpServerResponse } from "effect/unstable/http" // kilocode_change
import { HttpApiBuilder, HttpApiSchema } from "effect/unstable/httpapi"
import { Api } from "../api"

// kilocode_change start - preserve the legacy API description while refusing managed credential mutations
const refuseManaged = <A, R>(effect: Effect.Effect<A, Credential.ManagedError, R>) =>
  effect.pipe(
    Effect.catchTag("CredentialManagedError", () =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_available_in_this_mode" }, { status: 403 })),
    ),
  )
// kilocode_change end

export const CredentialHandler = HttpApiBuilder.group(Api, "server.credential", (handlers) =>
  handlers
    .handle(
      "credential.update",
      Effect.fn(function* (ctx) {
        yield* (yield* Integration.Service).connection.update(ctx.params.credentialID, { label: ctx.payload.label })
        return HttpApiSchema.NoContent.make()
      }, refuseManaged), // kilocode_change
    )
    .handle(
      "credential.remove",
      Effect.fn(function* (ctx) {
        yield* (yield* Integration.Service).connection.remove(ctx.params.credentialID)
        return HttpApiSchema.NoContent.make()
      }, refuseManaged), // kilocode_change
    ),
)
