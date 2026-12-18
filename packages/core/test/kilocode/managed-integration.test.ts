import { describe, expect } from "bun:test"
import { Clock, Deferred, Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { Credential } from "@opencode/core/credential"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Integration } from "@opencode/core/integration"
import { withEnv } from "../fixture/env"
import { testEffect } from "../lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Integration.node, Credential.node, Database.node, Bus.node])))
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
      removeIntegration: () => Effect.die("managed path removed an integration's credentials"),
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
      removeIntegration: () => Effect.die("managed path removed an integration's credentials"),
    }),
  ),
  deps: [],
})
const activateGuardIt = testEffect(
  AppNodeBuilder.build(LayerNode.group([Integration.node, Bus.node]), [Credential.node.replace(activateGuardNode)]),
)

describe("managed integration", () => {
  it.effect("lists ordinary connections without decoding a corrupt persisted managed row", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const { db } = yield* Database.Service
      const managed = Integration.ID.make("kilo")
      const ordinary = Integration.ID.make("ordinary")
      yield* integrations.transform((editor) => {
        editor.update(ordinary, (item) => (item.name = "Ordinary"))
        editor.method.update({
          integrationID: managed,
          method: { id: Integration.MethodID.make("device"), type: "oauth", label: "Connect" },
          managed: true,
          authorize: () => Effect.die("unexpected sign-in"),
        })
      })
      const stored = yield* credentials.create({ integrationID: ordinary, value: Credential.Key.make({ type: "key", key: "fixture" }) })
      yield* db.run("INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated) VALUES ('cred_fixture_corrupt', 'kilo', 'legacy', '{}', 1, 0, 0)").pipe(Effect.orDie)
      const listed = yield* integrations.list()
      expect(listed.find((item) => item.id === managed)?.connections).toEqual([])
      expect(listed.find((item) => item.id === ordinary)?.connections).toContainEqual(expect.objectContaining({ id: stored.id, type: "credential" }))
    }),
  )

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

  it.effect("keeps a claimed confirmation pending through the deadline and scrub until it publishes", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const integrationID = Integration.ID.make("kilo")
      const methodID = Integration.MethodID.make("device")
      const expiresAt = (yield* Clock.currentTimeMillis) + 1_000
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      let callbacks = 0
      let publishes = 0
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
              expiresAt,
              callback: Effect.sync(() => {
                callbacks++
                return {
                  type: "confirm" as const,
                  displayName: "fixture@example.invalid",
                  email: "fixture@example.invalid",
                  confirm: () =>
                    Effect.gen(function* () {
                      publishes++
                      yield* Deferred.succeed(entered, undefined)
                      yield* Deferred.await(release)
                      return { type: "active" as const, displayName: "fixture@example.invalid" }
                    }),
                }
              }),
            }),
          managed: true,
        })
      })

      const attempt = yield* integrations.oauth.connect({ integrationID, methodID, reconnect: true })
      yield* Effect.yieldNow
      expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toEqual({
        status: "confirm",
        confirmation: { displayName: "fixture@example.invalid", email: "fixture@example.invalid" },
        time: attempt.time,
      })
      expect(yield* credentials.list(integrationID)).toEqual([])

      const input = { integrationID, attemptID: attempt.attemptID }
      yield* integrations.oauth.complete(input)
      expect(callbacks).toBe(1)

      const posting = yield* integrations.oauth.confirm!(input).pipe(Effect.forkScoped)
      yield* Deferred.await(entered)
      yield* integrations.oauth.complete(input)
      expect((yield* integrations.oauth.status(input)).status).toBe("pending")
      expect(yield* integrations.oauth.confirm!(input).pipe(Effect.flip)).toBeInstanceOf(Integration.AuthorizationError)
      expect(callbacks).toBe(1)
      expect(publishes).toBe(1)
      yield* TestClock.adjust("1 second")
      expect((yield* integrations.oauth.status(input)).status).toBe("pending")
      yield* TestClock.adjust("30 seconds")
      expect((yield* integrations.oauth.status(input)).status).toBe("pending")
      yield* Deferred.succeed(release, undefined)
      expect(yield* Fiber.join(posting)).toEqual({
        displayName: "fixture@example.invalid",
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
      const integrationID = Integration.ID.make("kilo")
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

  it.effect("rejects a held attempt at expiry before the periodic scrub runs", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const integrationID = Integration.ID.make("kilo")
      const methodID = Integration.MethodID.make("device")
      const expiresAt = (yield* Clock.currentTimeMillis) + 1_000
      const closed = yield* Deferred.make<void>()
      yield* integrations.transform((editor) =>
        editor.method.update({
          integrationID,
          method: { id: methodID, type: "oauth", label: "Device sign in" },
          managed: true,
          authorize: () =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined))
              return {
                mode: "auto" as const,
                url: "http://127.0.0.1/device",
                instructions: "Approve the device",
                expiresAt,
                callback: Effect.succeed({
                  type: "confirm" as const,
                  displayName: "Fixture",
                  email: "fixture@example.invalid",
                  confirm: () => Effect.die("an expired attempt tried to publish"),
                }),
              }
            }),
        }),
      )
      const { attemptID } = yield* integrations.oauth.connect({ integrationID, methodID, reconnect: true })
      const input = { integrationID, attemptID }
      yield* Effect.yieldNow
      expect((yield* integrations.oauth.status(input)).status).toBe("confirm")
      yield* TestClock.adjust("1 second")
      expect((yield* integrations.oauth.status(input)).status).toBe("expired")
      expect(yield* integrations.oauth.confirm!(input).pipe(Effect.flip)).toBeInstanceOf(Integration.AttemptNotFoundError)
      expect((yield* integrations.oauth.status(input)).status).toBe("expired")
      yield* Deferred.await(closed)
    }),
  )

  it.effect("refuses explicit reconnect before an ordinary or non-Kilo authorizer can run", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const credentials = yield* Credential.Service
      const methodID = Integration.MethodID.make("device")
      const kilo = Integration.ID.make("kilo")
      const foreign = Integration.ID.make("fixture-other")
      yield* integrations.transform((editor) => {
        for (const integrationID of [kilo, foreign]) {
          editor.method.update({
            integrationID,
            method: { id: methodID, type: "oauth", label: "Device sign in" },
            ...(integrationID === foreign ? { managed: true as const } : {}),
            authorize: () => Effect.die("explicit reconnect reached an unsupported authorizer"),
          })
        }
      })
      for (const integrationID of [kilo, foreign]) {
        const failed = yield* integrations.oauth.connect({ integrationID, methodID, reconnect: true }).pipe(Effect.flip)
        expect(failed).toBeInstanceOf(Integration.AuthorizationError)
        expect(yield* credentials.list(integrationID)).toEqual([])
      }
    }),
  )

  it.effect("requires confirmation when a managed method holds an ordinary sign-in", () =>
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
      const input = { integrationID, attemptID: attempt.attemptID }
      expect((yield* integrations.oauth.status(input)).status).toBe("confirm")
      expect(yield* integrations.oauth.confirm!(input)).toMatchObject({ confirmationRequired: false })
      expect((yield* integrations.oauth.status(input)).status).toBe("complete")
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

  it.effect("preserves a typed already-signed-in failure through settlement", () =>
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
                    cause: new Error("an active grant already exists"),
                    reason: "already_signed_in",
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
      expect(failure.message).toBe("A Kilo personal account is already signed in.")
      const cause = (failure as Integration.AuthorizationError).cause
      expect(cause).toBeInstanceOf(Integration.ManagedFailure)
      expect(cause).toMatchObject({ reason: "already_signed_in" })
      expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toEqual({
        status: "failed",
        message: "A Kilo personal account is already signed in.",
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
