import { expect, test } from "bun:test"
import { accountDocApi } from "@/kilocode/account/legacy-doc"
import { PublicApi } from "@/server/routes/instance/httpapi/public"
import { Server } from "@/server/server"
import { OpenApi } from "effect/unstable/httpapi"

const media = "application/json"
const authStatus = "/kilo/auth-status"
const profile = "/kilo/profile"
const cancel = "/provider/kilo/oauth"
const authorize = "/provider/{providerID}/oauth/authorize"
const callback = "/provider/{providerID}/oauth/callback"

function api(mode?: "legacy" | "uts", capability?: "1" | "true") {
  const previous = process.env.KILO_CLI_TOKEN_ISSUER
  const previousCapability = process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
  try {
    if (mode === undefined) delete process.env.KILO_CLI_TOKEN_ISSUER
    else process.env.KILO_CLI_TOKEN_ISSUER = mode
    if (capability === undefined) delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
    else process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE = capability
    return accountDocApi(PublicApi)
  } finally {
    if (previous === undefined) delete process.env.KILO_CLI_TOKEN_ISSUER
    else process.env.KILO_CLI_TOKEN_ISSUER = previous
    if (previousCapability === undefined) delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
    else process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE = previousCapability
  }
}

test("serve's legacy account document leaves the full SDK spec intact", async () => {
  expect(api("legacy") === PublicApi).toBe(false)
  const old = OpenApi.fromApi(api())
  expect(api("uts") === PublicApi).toBe(false)
  expect(api("uts", "true") === PublicApi).toBe(false)
  expect(api("legacy", "1") === PublicApi).toBe(false)
  const uts = OpenApi.fromApi(api("uts", "1"))
  const sdk = await Server.openapi()
  expect(uts === sdk).toBe(true)
  const schema = ["get", "responses", "200", "content", media, "schema", "properties"]
  const payload = ["post", "requestBody", "content", media, "schema", "properties"]
  expect(old.paths[authStatus]).toHaveProperty([...schema, "authenticated", "type"], "boolean")
  expect(old.paths[authStatus]).not.toHaveProperty([...schema, "uts"])
  expect(old.paths[authStatus]).not.toHaveProperty([...schema, "legacyAccount"])
  expect(uts.paths[authStatus]).toHaveProperty([...schema, "legacyAccount", "type"], "boolean")
  expect(uts.paths[authStatus]).toHaveProperty([...schema, "uts", "anyOf"])
  expect(uts.paths[authStatus]).toHaveProperty(
    [...schema, "uts", "anyOf", 1, "properties", "version", "type"],
    "string",
  )
  expect(uts.paths[authStatus]).toHaveProperty([...schema, "uts", "anyOf", 2, "properties", "version", "type"], "null")
  expect(uts.paths[profile]).toHaveProperty([...schema, "accountVersion", "anyOf"])
  expect(uts.paths[authStatus]).not.toHaveProperty(
    [...schema, "uts", "anyOf", 1, "required"],
    expect.arrayContaining(["version"]),
  )
  expect(uts.paths[profile]).not.toHaveProperty(
    [...schema.slice(0, -1), "required"],
    expect.arrayContaining(["accountVersion"]),
  )
  expect(old.paths[profile]).not.toHaveProperty([...schema, "accountVersion"])
  expect(old.paths[authorize]).toHaveProperty([...payload, "method", "type"], "number")
  expect(old.paths[authorize]).not.toHaveProperty([...payload, "flow"])
  expect(uts.paths[authorize]).toHaveProperty([...payload, "flow", "enum"], ["device", "loopback"])
  expect(uts.paths[authorize]).toHaveProperty([...payload, "reconnect", "type"], "boolean")
  expect(old.paths[authorize]).not.toHaveProperty([...payload, "reconnect"])
  expect(old.paths[authorize]?.post?.responses[429]).toBeUndefined()
  expect(old.components.schemas.KiloAuthorizeRateLimited).toBeUndefined()
  expect(uts.paths[authorize]?.post?.responses[429]?.content?.[media]?.schema.$ref).toBe(
    "#/components/schemas/KiloAuthorizeRateLimited",
  )
  expect(uts.components.schemas.KiloAuthorizeRateLimited).toHaveProperty(
    ["properties", "data", "properties", "reason", "enum"],
    ["rate_limited"],
  )
  expect(uts.components.schemas.KiloAuthorizeRateLimited).toHaveProperty(
    ["properties", "data", "properties", "retryAfterSeconds"],
    { type: "integer", minimum: 1, maximum: 600 },
  )
  expect(old.paths[callback]).toHaveProperty([...payload, "code", "type"], "string")
  expect(old.paths[callback]).not.toHaveProperty([...payload, "attemptID"])
  expect(uts.paths[callback]).toHaveProperty([...payload, "attemptID", "type"], "string")
  expect(old.components.schemas.ProviderAuthAuthorization).not.toHaveProperty(["properties", "attemptID"])
  expect(uts.components.schemas.ProviderAuthAuthorization).toHaveProperty(["properties", "attemptID", "type"], "string")
  expect(old.paths[cancel]).toBeUndefined()
  expect(old.paths["/provider/kilo/oauth/confirm"]).toBeUndefined()
  expect(old.paths[callback]?.post?.responses[200]?.content?.[media]?.schema).toEqual({ type: "boolean" })
  expect(uts.paths["/provider/kilo/oauth/confirm"]?.post?.responses[200]?.content?.[media]?.schema).toHaveProperty(
    ["properties", "confirmationRequired", "type"],
    "boolean",
  )
  expect(uts.paths["/provider/kilo/oauth/confirm"]?.post?.requestBody?.content?.[media]?.schema).toHaveProperty(
    ["properties", "attemptID", "type"],
    "string",
  )
  expect(uts.paths[callback]?.post?.responses[200]?.content?.[media]?.schema).toHaveProperty("anyOf")
  expect(uts.paths[cancel]?.delete?.parameters).toContainEqual(
    expect.objectContaining({ name: "attemptID", in: "query" }),
  )
  expect(old.paths["/kilo/notifications"]?.get?.responses[403]).toBeUndefined()
  expect(uts.paths["/kilo/notifications"]?.get?.responses[403]?.content?.[media]?.schema.$ref).toBe(
    "#/components/schemas/KiloAccountUnavailable",
  )
  expect(old.components.schemas.KiloAccountUnavailable).toBeUndefined()
  expect(uts.components.schemas.KiloAccountUnavailable).toHaveProperty(
    ["properties", "error", "enum"],
    ["not_available_in_this_mode"],
  )
  expect(old.components.schemas.KiloManagedAccountError).toBeUndefined()
  expect(uts.components.schemas.KiloManagedAccountError).toHaveProperty(["properties", "error", "enum"])
}, 20_000)

test("the SDK spec documents contextual account reads and organization refusals", async () => {
  const spec = await Server.openapi()
  const schema = ["responses", "200", "content", media, "schema", "properties"]
  const context = "#/components/schemas/KiloClientContext"
  const denial = "#/components/schemas/KiloWorkDenied"
  for (const path of [authStatus, profile]) {
    const operation = spec.paths[path]?.get
    expect(operation?.parameters).toContainEqual(
      expect.objectContaining({
        name: "refresh",
        in: "query",
        required: false,
        schema: { anyOf: [{ type: "boolean" }, { type: "string", enum: ["true", "false"] }] },
      }),
    )
    expect(operation).toHaveProperty([...schema, "clientContext", "$ref"], context)
    expect(operation).toHaveProperty([...schema, "workDenied", "$ref"], denial)
  }
  const available = spec.components.schemas.KiloClientContext
  expect(available).toHaveProperty(
    "anyOf",
    expect.arrayContaining([
      expect.objectContaining({
        properties: expect.objectContaining({ lockedOrganizationId: { type: "null" } }),
      }),
    ]),
  )
  const operation = spec.paths["/kilo/organization"]?.post
  expect(operation).toHaveProperty("operationId", "kilo.organization.set")
  expect(operation).toHaveProperty(["responses", "200", "content", media, "schema", "type"], "boolean")
  expect(operation).toHaveProperty(
    ["responses", "409", "content", media, "schema", "$ref"],
    "#/components/schemas/KiloAccountContextError",
  )
  expect(operation).toHaveProperty(
    ["requestBody", "content", media, "schema", "properties", "organizationId", "anyOf"],
    expect.arrayContaining([{ type: "null" }]),
  )
}, 20_000)
