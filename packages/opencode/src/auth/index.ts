import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import path from "path"
import { Effect, Layer, Record, Result, Schema, Context } from "effect"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Telemetry } from "@kilocode/kilo-telemetry" // kilocode_change
import { isKiloAuthKey, usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode" // kilocode_change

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

    // kilocode_change start - report an entry's presence without decoding it, for managed reconnect eligibility
    const present = Effect.fn("Auth.present")(function* (providerID: string) {
      const norm = providerID.replace(/\/+$/, "")
      const content = process.env.KILO_AUTH_CONTENT
      if (content) {
        try {
          const parsed = JSON.parse(content)
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return Object.hasOwn(parsed, norm)
        } catch {}
      }
      const data = yield* readFile
      if (!data || typeof data !== "object" || Array.isArray(data)) return false
      return Object.hasOwn(data, norm)
    })
    // kilocode_change end
    const get = Effect.fn("Auth.get")(function* (providerID: string) {
      if (usesManagedKiloAccount() && isKiloAuthKey(providerID)) return undefined // kilocode_change
      return (yield* all())[providerID]
    })

    const set = Effect.fn("Auth.set")(function* (key: string, info: Info) {
      const norm = key.replace(/\/+$/, "")
      if (usesManagedKiloAccount() && isKiloAuthKey(norm))
        // kilocode_change
        return yield* new AuthError({ message: "not_available_in_this_mode" }) // kilocode_change
      const data = yield* writable() // kilocode_change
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
      delete data[key]
      delete data[norm]
      yield* fsys.writeJson(file, data, 0o600).pipe(Effect.mapError(fail("Failed to write auth data")))

      // kilocode_change start - Track logout and reset telemetry identity for Kilo
      if (key === "kilo") {
        yield* Effect.promise(() => Telemetry.updateIdentity(null))
      }
      Telemetry.trackAuthLogout(key)
      // kilocode_change end
    })

    return Service.of({ get, present, all, set, remove }) // kilocode_change - present
  }),
)

// kilocode_change start
export const readKiloCredential = Effect.fn("Auth.readKiloCredential")(function* () {
  if (usesManagedKiloAccount()) return { kind: "unavailable" } as const
  const fsys = yield* FSUtil.Service
  const content = process.env.KILO_AUTH_CONTENT
  const source: unknown = content
    ? yield* Effect.try({ try: (): unknown => JSON.parse(content), catch: fail("Invalid auth data") })
    : yield* fsys.readJson(file).pipe(
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed({})),
        Effect.mapError(fail("Failed to read auth data")),
      )
  if (!source || typeof source !== "object" || Array.isArray(source)) return { kind: "unavailable" } as const
  if (!("kilo" in source)) return { kind: "missing" } as const
  const credential = Schema.decodeUnknownOption(Info)(source.kilo)
  return credential._tag === "Some"
    ? ({ kind: "credential", value: credential.value } as const)
    : ({ kind: "unavailable" } as const)
})
// kilocode_change end

export const node = LayerNode.make({ service: Service, layer: layer, deps: [FSUtil.node] })
export const defaultLayer = layer.pipe(Layer.provide(FSUtil.defaultLayer)) // kilocode_change - legacy Kilo runtime compatibility

export * as Auth from "."
