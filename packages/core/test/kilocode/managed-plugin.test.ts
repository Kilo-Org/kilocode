import { expect } from "bun:test"
import { Effect } from "effect"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { Plugin } from "@opencode/core/plugin"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

const it = testEffect(PluginTestLayer)

it.effect("completes a managed OAuth through the plugin context without a credential", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const credentials = yield* Credential.Service
    const integrations = yield* Integration.Service
    const integrationID = Integration.ID.make("managed-fixture")
    const methodID = Integration.MethodID.make("device")
    let attemptID: string | undefined

    yield* plugins.activate([
      {
        id: "managed-integration",
        revision: "1",
        effect: (ctx) =>
          Effect.gen(function* () {
            yield* ctx.integration.transform((editor) =>
              editor.method.update({
                integrationID,
                method: { id: methodID, type: "oauth", label: "Device sign in" },
                authorize: () =>
                  Effect.succeed({
                    mode: "code" as const,
                    url: "https://example.com/device",
                    instructions: "Enter the code",
                    callback: (code: string) =>
                      Effect.succeed({ type: "active" as const, displayName: `igor+${code}@example.com` }),
                  }),
                managed: true,
              }),
            )
            const attempt = yield* ctx.integration.oauth.connect({ integrationID, methodID })
            yield* ctx.integration.oauth.complete({
              integrationID,
              attemptID: attempt.data.attemptID,
              code: "42",
            })
            attemptID = attempt.data.attemptID
          }).pipe(Effect.orDie),
      },
    ])
    yield* plugins.awaitActivation

    if (attemptID === undefined) return yield* Effect.die("managed attempt did not start")
    expect(
      yield* integrations.oauth.status({ integrationID, attemptID: Integration.AttemptID.make(attemptID) }),
    ).toEqual({
      status: "complete",
      time: expect.any(Object),
    })
    expect(yield* credentials.list(integrationID)).toEqual([])
    expect((yield* integrations.get(integrationID))?.connections).toEqual([])
    expect(yield* integrations.managed(integrationID)).toBe(true)
  }),
)
