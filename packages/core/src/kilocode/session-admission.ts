import { AccountContextError } from "@opencode-ai/schema/kilocode/account-context-wire"
import { DEFAULT_KILO_AI_GATEWAY_URL, DEFAULT_KILO_API_URL } from "@kilocode/kilo-gateway"
import type { Model } from "@opencode-ai/llm"
import { Context, Effect, Layer } from "effect"
import { Credential } from "../credential"
import { makeGlobalNode } from "../effect/app-node"
import type { SessionSchema } from "../session/schema"
import { isKiloAuthKey, usesManagedKiloAccount } from "./managed-account-mode"

type Check = (session: SessionSchema.Info, reserve?: boolean) => Effect.Effect<void, AccountContextError>

export class Service extends Context.Service<
  Service,
  { readonly check: Check; readonly created: (id: SessionSchema.ID) => Effect.Effect<void> }
>()("@kilocode/SessionV2Admission") {}

export const Current = Context.Reference<Check>("@kilocode/CurrentSessionV2Admission", {
  defaultValue: () => () => Effect.void,
})

export const unavailable = () =>
  new AccountContextError({
    reason: "execution_unavailable",
    message: "This session API cannot safely execute Kilo account work. Use the standard Kilo session API instead.",
  })

export const check = (credentials: Credential.Interface, session: SessionSchema.Info) =>
  Effect.gen(function* () {
    if (
      (session.model && isKiloAuthKey(session.model.providerID)) ||
      (yield* credentials.all()).some((entry) => isKiloAuthKey(entry.integrationID))
    ) {
      yield* unavailable()
    }
  })

export function route(model: Model) {
  const url = model.route.endpoint.baseURL
  const origin = url && URL.parse(url)?.origin
  const kilo = [
    DEFAULT_KILO_API_URL,
    DEFAULT_KILO_AI_GATEWAY_URL,
    process.env.KILO_API_URL,
    process.env.KILO_AI_GATEWAY_URL,
  ]
  return isKiloAuthKey(model.provider) || (origin && kilo.some((value) => value && URL.parse(value)?.origin === origin))
    ? Effect.fail(unavailable())
    : Effect.void
}

export const node = makeGlobalNode({
  service: Service,
  layer: Layer.effect(
    Service,
    Credential.Service.use((credentials) =>
      Effect.succeed(
        Service.of({
          created: () => Effect.void,
          check: (session) =>
            Effect.suspend(() =>
              usesManagedKiloAccount() || process.env.KILO_API_KEY?.trim()
                ? Effect.fail(unavailable())
                : check(credentials, session),
            ),
        }),
      ),
    ),
  ),
  deps: [Credential.node],
})
