import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Credential } from "@opencode/core/credential"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Integration } from "@opencode/core/integration"
import { withEnv } from "../fixture/env"
import { testEffect } from "../lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Integration.node, Credential.node, Bus.node])))
// Proves a managed integration reaches no credential-store method: every call dies with a distinct message.
const noStoreCredentialNode = makeGlobalNode({
  service: Credential.Service,
  layer: Layer.succeed(
    Credential.Service,
    Credential.Service.of({
      refresh: () => Effect.die("managed path refreshed a credential"),
      all: () => Effect.die("managed path listed all credentials"),
      list: () => Effect.die("managed path listed credentials"),
      get: () => Effect.die("managed path read a credential"),
      create: () => Effect.die("managed path created a credential"),
      activate: () => Effect.die("managed path activated a credential"),
      update: () => Effect.die("managed path updated a credential"),
      remove: () => Effect.die("managed path removed a credential"),
    }),
  ),
  deps: [],
})
const noStoreIt = testEffect(
  AppNodeBuilder.build(LayerNode.group([Integration.node, Bus.node]), [Credential.node.replace(noStoreCredentialNode)]),
)
// A managed integration must never select a stored credential: activation would die here.
const managedLegacyIntegrationID = Integration.ID.make("kilocode")
const managedLegacyCredentialID = Credential.ID.make("cred_managed_legacy")
const activateGuardNode = makeGlobalNode({
  service: Credential.Service,
  layer: Layer.succeed(
    Credential.Service,
    Credential.Service.of({
      refresh: () => Effect.die("managed path refreshed a credential"),
      all: () => Effect.succeed([]),
      list: () => Effect.succeed([]),
      get: (id) =>
        Effect.succeed(
          id === managedLegacyCredentialID
            ? new Credential.Info({
                id: managedLegacyCredentialID,
                integrationID: managedLegacyIntegrationID,
                label: "Legacy",
                value: Credential.Key.make({ type: "key", key: "legacy" }),
              })
            : undefined,
        ),
      create: () => Effect.die("managed path created a credential"),
      activate: () => Effect.die("managed integration activated a stored credential"),
      update: () => Effect.die("managed path updated a credential"),
      remove: () => Effect.die("managed path removed a credential"),
    }),
  ),
  deps: [],
})
const activateGuardIt = testEffect(
  AppNodeBuilder.build(LayerNode.group([Integration.node, Bus.node]), [Credential.node.replace(activateGuardNode)]),
)

describe("managed integration", () => {
  it.effect("completes a managed OAuth without storing a credential", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const integrationID = Integration.ID.make("kilocode")
      const methodID = Integration.MethodID.make("device")
      yield* integrations.transform((editor) => {
        editor.update(integrationID, (integration) => (integration.name = "Kilo Code"))
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          authorize: () =>
            Effect.succeed({
              mode: "auto" as const,
              url: "https://example.com/device",
              instructions: "Approve the device",
              callback: Effect.succeed({ type: "active" as const, displayName: "igor@example.com" }),
            }),
          managed: true,
        })
      })

      const attempt = yield* integrations.oauth.connect({ integrationID, methodID })
      yield* Effect.yieldNow
      expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toEqual({
        status: "complete",
        time: attempt.time,
      })
      expect(yield* credentials.list(integrationID)).toEqual([])
      // The catalog carries no managed connection: the plugin's own RPC reports the signed-in account.
      expect((yield* integrations.get(integrationID))?.connections).toEqual([])
      expect(yield* integrations.connection.active(integrationID)).toBeUndefined()
      expect(yield* integrations.managed(integrationID)).toBe(true)
    }),
  )

  it.effect("holds a managed confirmation non-active until this attempt is confirmed", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const integrationID = Integration.ID.make("kilocode")
      const methodID = Integration.MethodID.make("device")
      yield* integrations.transform((editor) => {
        editor.update(integrationID, (integration) => (integration.name = "Kilo Code"))
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          authorize: () =>
            Effect.succeed({
              mode: "auto" as const,
              url: "https://example.com/device",
              instructions: "Approve the device",
              callback: Effect.succeed({
                type: "confirm" as const,
                displayName: "igor@example.com",
                email: "igor@example.com",
                confirm: () => Effect.succeed({ type: "active" as const, displayName: "igor@example.com" }),
              }),
            }),
          managed: true,
        })
      })

      const attempt = yield* integrations.oauth.connect({ integrationID, methodID, reconnect: true })
      yield* Effect.yieldNow
      expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toEqual({
        status: "confirm",
        confirmation: { displayName: "igor@example.com", email: "igor@example.com" },
        time: attempt.time,
      })
      expect(yield* credentials.list(integrationID)).toEqual([])

      expect(yield* integrations.oauth.confirm!({ integrationID, attemptID: attempt.attemptID })).toEqual({
        displayName: "igor@example.com",
        confirmationRequired: false,
      })
      expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toEqual({
        status: "complete",
        time: attempt.time,
      })
      expect(yield* credentials.list(integrationID)).toEqual([])
      // A settled attempt cannot be confirmed again.
      expect(
        yield* integrations.oauth.confirm!({ integrationID, attemptID: attempt.attemptID }).pipe(Effect.flip),
      ).toBeInstanceOf(Integration.AttemptNotFoundError)
    }),
  )

  it.effect("drops a held confirmation when the attempt is cancelled", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const integrationID = Integration.ID.make("kilocode")
      const methodID = Integration.MethodID.make("device")
      yield* integrations.transform((editor) => {
        editor.update(integrationID, (integration) => (integration.name = "Kilo Code"))
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          authorize: () =>
            Effect.succeed({
              mode: "auto" as const,
              url: "https://example.com/device",
              instructions: "Approve the device",
              callback: Effect.succeed({
                type: "confirm" as const,
                displayName: "held@example.com",
                email: "held@example.com",
                confirm: () => Effect.never,
              }),
            }),
          managed: true,
        })
      })

      const attempt = yield* integrations.oauth.connect({ integrationID, methodID, reconnect: true })
      yield* Effect.yieldNow
      yield* integrations.oauth.cancel({ integrationID, attemptID: attempt.attemptID })
      expect(
        yield* integrations.oauth.confirm!({ integrationID, attemptID: attempt.attemptID }).pipe(Effect.flip),
      ).toBeInstanceOf(Integration.AttemptNotFoundError)
    }),
  )

  it.effect("refuses a confirmation when the host did not select reconnect", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const integrationID = Integration.ID.make("kilocode")
      const methodID = Integration.MethodID.make("device")
      yield* integrations.transform((editor) => {
        editor.update(integrationID, (integration) => (integration.name = "Kilo Code"))
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          authorize: () =>
            Effect.succeed({
              mode: "auto" as const,
              url: "https://example.com/device",
              instructions: "Approve the device",
              callback: Effect.succeed({
                type: "confirm" as const,
                displayName: "igor@example.com",
                email: "igor@example.com",
                confirm: () => Effect.succeed({ type: "active" as const, displayName: "igor@example.com" }),
              }),
            }),
          managed: true,
        })
      })

      const attempt = yield* integrations.oauth.connect({ integrationID, methodID })
      yield* Effect.yieldNow
      expect((yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).status).toBe("failed")
      expect(
        yield* integrations.oauth.confirm!({ integrationID, attemptID: attempt.attemptID }).pipe(Effect.flip),
      ).toBeInstanceOf(Integration.AttemptNotFoundError)
    }),
  )

  it.effect("keeps saved credentials and env variables out of a managed integration", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const integrationID = Integration.ID.make("kilocode")
      const methodID = Integration.MethodID.make("device")
      yield* integrations.transform((editor) => {
        editor.update(integrationID, (integration) => (integration.name = "Kilo Code"))
        editor.method.update({ integrationID, method: { type: "env", names: ["INTEGRATION_TEST_KILOCODE_KEY"] } })
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          authorize: () =>
            Effect.succeed({
              mode: "code" as const,
              url: "https://example.com/device",
              instructions: "Enter the code",
              callback: () => Effect.never,
            }),
          managed: true,
        })
      })
      const legacy = yield* credentials.create({
        integrationID,
        label: "Legacy",
        value: Credential.Key.make({ type: "key", key: "legacy" }),
      })

      yield* withEnv({ INTEGRATION_TEST_KILOCODE_KEY: "env-value" }, () =>
        Effect.gen(function* () {
          expect((yield* integrations.get(integrationID))?.connections).toEqual([])
          expect(yield* integrations.connection.active(integrationID)).toBeUndefined()
          expect(
            yield* integrations.connection.resolve({
              type: "credential",
              id: legacy.id,
              label: "Legacy",
              method: "key",
            }),
          ).toBeUndefined()
          expect(
            yield* integrations.connection.resolve({ type: "env", name: "INTEGRATION_TEST_KILOCODE_KEY" }),
          ).toBeUndefined()

          expect(yield* integrations.connection.active(integrationID)).toBeUndefined()
          expect(yield* integrations.managed(integrationID)).toBe(true)
        }),
      )
    }),
  )

  activateGuardIt.effect("never activates a stored credential for a managed integration", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      yield* integrations.transform((editor) =>
        editor.method.update({
          integrationID: managedLegacyIntegrationID,
          method: { id: Integration.MethodID.make("device"), type: "oauth", label: "Device sign in" },
          authorize: () => Effect.never,
          managed: true,
        }),
      )

      // The guard credential's `activate` dies, so reaching the store would fail the test.
      yield* integrations.connection.activate(managedLegacyCredentialID)
      expect(
        yield* integrations.connection.resolve({
          type: "credential",
          id: managedLegacyCredentialID,
          label: "Legacy",
          method: "key",
        }),
      ).toBeUndefined()
    }),
  )

  it.effect("records a typed failure and no connection when a managed attempt fails", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const integrationID = Integration.ID.make("kilocode")
      const methodID = Integration.MethodID.make("device")
      yield* integrations.transform((editor) =>
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          authorize: () =>
            Effect.succeed({
              mode: "code" as const,
              url: "https://example.com/device",
              instructions: "Enter the code",
              callback: () => Effect.fail(new Error("device authorization denied")),
            }),
          managed: true,
        }),
      )

      const attempt = yield* integrations.oauth.connect({ integrationID, methodID })
      const failure = yield* integrations.oauth
        .complete({ integrationID, attemptID: attempt.attemptID, code: "1234" })
        .pipe(Effect.flip)
      expect(failure).toBeInstanceOf(Integration.AuthorizationError)
      expect(failure.message).toBe("Managed integration authorization failed")
      expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toEqual({
        status: "failed",
        message: "Managed integration authorization failed",
        time: attempt.time,
      })
      expect(yield* credentials.list(integrationID)).toEqual([])
      expect((yield* integrations.get(integrationID))?.connections).toEqual([])
    }),
  )

  it.effect("preserves a typed managed throttle through settlement", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const integrationID = Integration.ID.make("kilocode")
      const methodID = Integration.MethodID.make("device")
      yield* integrations.transform((editor) =>
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          authorize: () =>
            Effect.succeed({
              mode: "code" as const,
              url: "https://example.com/device",
              instructions: "Enter the code",
              callback: () =>
                Effect.fail(
                  new Integration.ManagedFailure({
                    cause: new Error("upstream said 429"),
                    reason: "rate_limited",
                    retryAfterSeconds: 42,
                  }),
                ),
            }),
          managed: true,
        }),
      )

      const attempt = yield* integrations.oauth.connect({ integrationID, methodID })
      const failure = yield* integrations.oauth
        .complete({ integrationID, attemptID: attempt.attemptID, code: "1234" })
        .pipe(Effect.flip)
      expect(failure).toBeInstanceOf(Integration.AuthorizationError)
      expect(failure.message).toBe("Kilo rate limited this account request; retry later.")
      const cause = (failure as Integration.AuthorizationError).cause
      expect(cause).toBeInstanceOf(Integration.ManagedFailure)
      expect(cause).toMatchObject({ reason: "rate_limited", retryAfterSeconds: 42 })
      expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toEqual({
        status: "failed",
        message: "Kilo rate limited this account request; retry later.",
        time: attempt.time,
      })
      expect(yield* credentials.list(integrationID)).toEqual([])
    }),
  )

  noStoreIt.effect("reads no credential store for a managed integration", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const integrationID = Integration.ID.make("kilocode")
      yield* integrations.transform((editor) => {
        editor.update(integrationID, (integration) => (integration.name = "Kilo Code"))
        editor.method.update({
          integrationID,
          method: { id: Integration.MethodID.make("device"), type: "oauth", label: "Device sign in" },
          authorize: () => Effect.never,
          managed: true,
        })
      })

      expect((yield* integrations.get(integrationID))?.connections).toEqual([])
      expect(yield* integrations.connection.active(integrationID)).toBeUndefined()
      expect((yield* integrations.list())[0]?.connections).toEqual([])
    }),
  )
})
