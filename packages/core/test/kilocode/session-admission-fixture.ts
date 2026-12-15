import { Credential } from "@opencode-ai/core/credential"
import * as SessionAdmission from "@opencode-ai/core/kilocode/session-admission"
import { Effect, Layer } from "effect"

export const signedOutCredentials = Layer.mock(Credential.Service, { all: () => Effect.succeed([]) })

// Simulate a signed-out host adapter without skipping the credential and model checks.
export const signedOutAdmission = [
  SessionAdmission.node,
  Layer.effect(
    SessionAdmission.Service,
    Credential.Service.pipe(
      Effect.map((credentials) =>
        SessionAdmission.Service.of({
          check: (session) => SessionAdmission.check(credentials, session),
          created: () => Effect.void,
        }),
      ),
    ),
  ).pipe(Layer.provide(signedOutCredentials)),
] as const
