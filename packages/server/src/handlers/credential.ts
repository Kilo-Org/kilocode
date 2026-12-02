import { Credential } from "@opencode/core/credential"
import { FileSystem } from "@opencode/core/filesystem"
import { Integration } from "@opencode/core/integration"
import { Plugin } from "@opencode/core/plugin" // kilocode_change(managed-account)
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-services"
import { AbsolutePath } from "@opencode/core/schema"
import { ConflictError, InvalidRequestError } from "@opencode/protocol/errors" // kilocode_change(managed-account) - report the managed boundary
import { Global } from "@opencode/util/global"
import { Effect } from "effect"
// kilocode_change start - managed-account: answer a managed row without changing the declared contract
import { HttpServerResponse } from "effect/http"
// kilocode_change end
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import { requireConnectable } from "./integration"

export const CredentialHandler = HttpApiBuilder.group(Api, "server.credential", (handlers) =>
  Effect.gen(function* () {
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    // Credentials are global, so `integration.connect` is read from the global config Location, which carries managed
    // policy, the Console document, and user config.
    const services = locations.get(Location.Ref.make({ directory: AbsolutePath.make(global.config) }))
    // kilocode_change start - managed-account: a managed integration's credentials stay in its plugin
    const integrationService = Effect.gen(function* () {
      yield* Plugin.awaitActivation
      return yield* Integration.Service
    }).pipe(
      Effect.provide(services),
      // The global config directory always exists.
      Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die),
    )
    const managedCredential = (integrations: Integration.Interface, credentialID: Credential.ID) =>
      Effect.gen(function* () {
        const credentials = yield* Credential.Service
        const credential = yield* credentials.get(credentialID)
        return credential ? yield* integrations.managed(credential.integrationID) : false
      })
    const refuse = (integrationID: Integration.ID) =>
      new InvalidRequestError({
        message: `Credentials for ${integrationID} are owned by its integration`,
        kind: "managed_integration",
      })
    // kilocode_change end
    return handlers
      .handle(
        "credential.list",
        Effect.fn(function* () {
          const credential = yield* Credential.Service
          // kilocode_change start - managed-account: never expose a stored credential a plugin owns
          const integrations = yield* integrationService
          const all = yield* credential.all()
          const hidden = new Set<Integration.ID>()
          for (const integrationID of new Set(all.map((item) => item.integrationID))) {
            if (yield* integrations.managed(integrationID)) hidden.add(integrationID)
          }
          return { data: entries(all.filter((item) => !hidden.has(item.integrationID))) }
          // kilocode_change end
        }),
      )
      .handle(
        "credential.create",
        Effect.fn(function* (ctx) {
          yield* requireConnectable(ctx.payload.integrationID).pipe(
            Effect.provide(services),
            // The global config directory always exists.
            Effect.catchIf((error) => error instanceof FileSystem.DirectoryNotFoundError, Effect.die),
          )
          // kilocode_change start - managed-account: a managed integration never accepts a stored credential
          const integrations = yield* integrationService
          if (yield* integrations.managed(ctx.payload.integrationID)) return yield* refuse(ctx.payload.integrationID)
          // kilocode_change end
          const credential = yield* Credential.Service
          if (ctx.payload.id && (yield* credential.get(ctx.payload.id)))
            return yield* new ConflictError({
              resource: ctx.payload.id,
              message: `Credential already exists: ${ctx.payload.id}`,
            })
          const created = yield* credential.create(ctx.payload)
          const entry = entries(yield* credential.list(created.integrationID)).find((item) => item.id === created.id)
          return { data: entry ?? { ...created, active: false } }
        }),
      )
      .handle(
        "credential.update",
        Effect.fn(function* (ctx) {
          const credential = yield* Credential.Service
          // kilocode_change start - managed-account: a managed integration's stored rows stay untouched
          if (yield* managedCredential(yield* integrationService, ctx.params.credentialID))
            return HttpServerResponse.jsonUnsafe({ error: "not_available_in_this_mode" }, { status: 403 })
          // kilocode_change end
          yield* credential.update(ctx.params.credentialID, { label: ctx.payload.label })
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "credential.activate",
        Effect.fn(function* (ctx) {
          const credential = yield* Credential.Service
          // kilocode_change start - managed-account: a managed integration owns its selection
          if (yield* managedCredential(yield* integrationService, ctx.params.credentialID))
            return HttpServerResponse.jsonUnsafe({ error: "not_available_in_this_mode" }, { status: 403 })
          // kilocode_change end
          yield* credential.activate(ctx.params.credentialID)
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "credential.remove",
        Effect.fn(function* (ctx) {
          // Removal goes through Integration so a sign-in method can revoke the credential remotely first.
          // kilocode_change start - managed-account: never revoke or remove plugin-owned credentials
          const integrations = yield* integrationService
          if (yield* managedCredential(integrations, ctx.params.credentialID))
            return HttpServerResponse.jsonUnsafe({ error: "not_available_in_this_mode" }, { status: 403 })
          // kilocode_change end
          yield* integrations.connection.remove(ctx.params.credentialID)
          return HttpApiSchema.NoContent.make()
        }),
      )
  }),
)

// Credential listings order each integration's selected credential last.
function entries(credentials: Credential.Info[]) {
  const selected = new Map(credentials.map((item) => [item.integrationID, item.id]))
  return credentials.map((item) => ({
    id: item.id,
    integrationID: item.integrationID,
    label: item.label,
    active: selected.get(item.integrationID) === item.id,
    value: item.value,
  }))
}
