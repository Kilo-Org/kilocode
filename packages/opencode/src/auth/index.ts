import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import path from "path"
import { Effect, Layer, Record, Result, Schema, Context } from "effect"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Telemetry } from "@kilocode/kilo-telemetry" // kilocode_change
import { isKiloAuthKey, usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode" // kilocode_change
import { invalidateClientContext } from "@kilocode/kilo-gateway" // kilocode_change

export const OAUTH_DUMMY_KEY = "kilo-oauth-dummy-key" // kilocode_change

const file = path.join(Global.Path.data, "auth.json")

const fail = (message: string) => (cause: unknown) => new AuthError({ message, cause })

export class Oauth extends Schema.Class<Oauth>("OAuth")({
  type: Schema.Literal("oauth"),
  refresh: Schema.String,
  access: Schema.String,
  expires: NonNegativeInt,
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
  baseURL: Schema.optional(Schema.String), // kilocode_change - Azure Entra endpoint captured from OAuth prompts
}) {}

export class Api extends Schema.Class<Api>("ApiAuth")({
  type: Schema.Literal("api"),
  key: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}) {}

export class WellKnown extends Schema.Class<WellKnown>("WellKnownAuth")({
  type: Schema.Literal("wellknown"),
  key: Schema.String,
  token: Schema.String,
}) {}

export const Info = Schema.Union([Oauth, Api, WellKnown]).annotate({ discriminator: "type", identifier: "Auth" })
export type Info = Schema.Schema.Type<typeof Info>

export class AuthError extends Schema.TaggedErrorClass<AuthError>()("AuthError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface Interface {
  readonly get: (providerID: string) => Effect.Effect<Info | undefined, AuthError>
  readonly present: (providerID: string) => Effect.Effect<boolean, AuthError> // kilocode_change - presence only
  // kilocode_change - migration-only removal of the exact persisted Kilo aliases after a verified UTS publish
  readonly removePersisted?: (key: string) => Effect.Effect<void, AuthError>
  readonly all: () => Effect.Effect<Record<string, Info>, AuthError>
  readonly set: (key: string, info: Info) => Effect.Effect<void, AuthError>
  readonly remove: (key: string) => Effect.Effect<void, AuthError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Auth") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fsys = yield* FSUtil.Service
    const decode = Schema.decodeUnknownOption(Info)

    const all = Effect.fn("Auth.all")(function* () {
      if (process.env.KILO_AUTH_CONTENT) {
        try {
          const content = JSON.parse(process.env.KILO_AUTH_CONTENT) // kilocode_change
          if (!usesManagedKiloAccount()) return content // kilocode_change
          if (content && typeof content === "object" && !Array.isArray(content))
            // kilocode_change
            return Record.filterMap(content, decodeEntry) // kilocode_change
        } catch (err) {}
      }

      const data = (yield* readFile) as Record<string, unknown> // kilocode_change
      return Record.filterMap(data, decodeEntry) // kilocode_change
    })

    // kilocode_change start
    const readFile = fsys.readJson(file).pipe(Effect.orElseSucceed(() => ({})))
    const decodeEntry = (value: unknown, key: string) =>
      usesManagedKiloAccount() && isKiloAuthKey(key)
        ? Result.fail(undefined)
        : Result.fromOption(decode(value), () => undefined)
    const writable = Effect.fn("Auth.writable")(function* () {
      if (!usesManagedKiloAccount()) return yield* all()
      const current = (yield* readFile) as Record<string, unknown>
      return { ...Record.filter(current, (_, key) => isKiloAuthKey(key)), ...Record.filterMap(current, decodeEntry) }
    })
    // kilocode_change end

    // kilocode_change start - report a persisted entry's presence without decoding it, for managed reconnect eligibility.
    // Injected KILO_AUTH_CONTENT is ignored here: it is not a credential this client may read, use or delete.
    const present = Effect.fn("Auth.present")(function* (providerID: string) {
      const norm = providerID.replace(/\/+$/, "")
      const data = yield* readFile
      if (!data || typeof data !== "object" || Array.isArray(data)) return false
      return Object.hasOwn(data, norm) || Object.hasOwn(data, norm + "/")
    })
    // kilocode_change end
    const get = Effect.fn("Auth.get")(function* (providerID: string) {
      if (usesManagedKiloAccount() && isKiloAuthKey(providerID)) return undefined // kilocode_change
      return (yield* all())[providerID]
    })

    // kilocode_change start - invalidate account policy when stored Kilo credentials change
    const invalidate = (before?: Info, after?: Info) => {
      const token = (info?: Info) =>
        info?.type === "oauth" ? info.access : info?.type === "api" ? info.key : undefined
      const old = token(before)
      const next = token(after)
      if (old === next) return
      if (old) invalidateClientContext(old)
    }
    // kilocode_change end

    const set = Effect.fn("Auth.set")(function* (key: string, info: Info) {
      const norm = key.replace(/\/+$/, "")
      if (usesManagedKiloAccount() && isKiloAuthKey(norm))
        // kilocode_change
        return yield* new AuthError({ message: "not_available_in_this_mode" }) // kilocode_change
      const data = yield* writable() // kilocode_change
      if (isKiloAuthKey(norm)) invalidate(data[norm], info) // kilocode_change
      if (norm !== key) delete data[key]
      delete data[norm + "/"]
      yield* fsys
        .writeJson(file, { ...data, [norm]: info }, 0o600)
        .pipe(Effect.mapError(fail("Failed to write auth data")))
    })

    const remove = Effect.fn("Auth.remove")(function* (key: string) {
      const norm = key.replace(/\/+$/, "")
      if (usesManagedKiloAccount() && isKiloAuthKey(norm))
        // kilocode_change
        return yield* new AuthError({ message: "not_available_in_this_mode" }) // kilocode_change
      const data = yield* writable() // kilocode_change
      if (isKiloAuthKey(norm)) invalidate(data[norm]) // kilocode_change
      delete data[key]
      delete data[norm]
      yield* fsys.writeJson(file, data, 0o600).pipe(Effect.mapError(fail("Failed to write auth data")))

      // kilocode_change start - do not reattribute a removed Kilo account as personal
      if (key === "kilo") {
        yield* Effect.promise(() => Telemetry.updateIdentity(null))
      }
      if (key !== "kilo") Telemetry.trackAuthLogout(key, Telemetry.neutral)
      // kilocode_change end
    })

    // kilocode_change start - delete only the exact Kilo rows persisted on disk, never injected content or other keys
    const removePersisted = Effect.fn("Auth.removePersisted")(function* (key: string) {
      const norm = key.replace(/\/+$/, "")
      if (!isKiloAuthKey(norm)) return
      const data = (yield* readFile) as Record<string, unknown>
      if (!data || typeof data !== "object" || Array.isArray(data)) return
      let changed = false
      for (const alias of [norm, norm + "/"]) {
        if (!Object.hasOwn(data, alias)) continue
        delete data[alias]
        changed = true
      }
      if (!changed) return
      yield* fsys.writeJson(file, data, 0o600).pipe(Effect.mapError(fail("Failed to write auth data")))
    })
    // kilocode_change end

    return Service.of({ get, present, all, set, remove, removePersisted }) // kilocode_change - present
  }),
)

export const node = LayerNode.make({ service: Service, layer: layer, deps: [FSUtil.node] })
export const defaultLayer = layer.pipe(Layer.provide(FSUtil.defaultLayer)) // kilocode_change - legacy Kilo runtime compatibility

export * as Auth from "."
