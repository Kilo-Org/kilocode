import { expect } from "bun:test"
import { Credential } from "@opencode-ai/core/credential"
import { Integration } from "@opencode-ai/core/integration"
import * as SessionAdmission from "@opencode-ai/core/kilocode/session-admission"
import { Location } from "@opencode-ai/core/location"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProjectV2 } from "@opencode-ai/core/project"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV2 } from "@opencode-ai/core/session"
import { DateTime, Effect, Layer } from "effect"
import { testEffect } from "../lib/effect"
import { signedOutCredentials } from "./session-admission-fixture"

const session = SessionV2.Info.make({
  id: SessionV2.ID.make("ses_admission"),
  projectID: ProjectV2.ID.global,
  title: "Test",
  location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
})

const it = testEffect(signedOutCredentials)

it.effect("rejects a Kilo model even with no credentials", () =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const model = ModelV2.Ref.make({ id: ModelV2.ID.make("test"), providerID: ProviderV2.ID.make("kilo") })
    const error = yield* SessionAdmission.check(credentials, SessionV2.Info.make({ ...session, model })).pipe(
      Effect.flip,
    )
    expect(error).toMatchObject({ reason: "execution_unavailable" })
  }),
)

const credential = Credential.Info.make({
  id: Credential.ID.make("cred_admission"),
  integrationID: Integration.ID.make("kilo/"),
  label: "Synthetic Kilo credential",
  value: Credential.Key.make({ type: "key", key: "fixture" }),
})

const synthetic = testEffect(Layer.mock(Credential.Service, { all: () => Effect.succeed([credential]) }))

synthetic.effect("rejects an in-memory Kilo credential even with no Kilo model", () =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const error = yield* SessionAdmission.check(credentials, session).pipe(Effect.flip)
    expect(error).toMatchObject({ reason: "execution_unavailable" })
  }),
)
