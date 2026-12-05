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

test("serve exposes the managed account document with no legacy transform", async () => {
  // The client speaks only the managed wire, so the account document is the API's own managed shape.
  expect(accountDocApi(PublicApi)).toBe(PublicApi)
  const uts = OpenApi.fromApi(PublicApi)
  const sdk = await Server.openapi()
  expect(uts).toEqual(sdk)
  const schema = ["get", "responses", "200", "content", media, "schema", "properties"]
  const payload = ["post", "requestBody", "content", media, "schema", "properties"]
  expect(uts.paths[authStatus]).toHaveProperty([...schema, "legacyAccount", "type"], "boolean")
  expect(uts.paths[authStatus]).toHaveProperty([...schema, "uts", "anyOf"])
  expect(uts.paths[authStatus]).toHaveProperty(
    [...schema, "uts", "anyOf", 1, "properties", "version", "type"],
    "string",
  )
  expect(uts.paths[authStatus]).toHaveProperty([...schema, "uts", "anyOf", 2, "properties", "version", "type"], "null")
  expect(uts.paths[profile]).toHaveProperty([...schema, "accountVersion", "anyOf"])
  const projection = uts.paths[profile]?.get?.responses[200]?.content?.[media]?.schema
  expect(projection).toHaveProperty(["properties", "policyOrganization"], { type: "boolean", enum: [true] })
  expect(projection).toHaveProperty("required", expect.not.arrayContaining(["policyOrganization"]))
  expect(uts.paths[authorize]).toHaveProperty([...payload, "flow", "enum"], ["device", "loopback"])
  expect(uts.paths[authorize]).toHaveProperty([...payload, "reconnect", "type"], "boolean")
  expect(uts.paths[authorize]?.post?.responses[429]?.content?.[media]?.schema.$ref).toBe(
    "#/components/schemas/KiloAuthorizeRateLimited",
  )
  expect(uts.paths[callback]).toHaveProperty([...payload, "attemptID", "type"], "string")
  expect(uts.paths[callback]?.post?.responses[200]?.content?.[media]?.schema).toHaveProperty("anyOf")
  expect(uts.paths[cancel]?.delete?.parameters).toContainEqual(
    expect.objectContaining({ name: "attemptID", in: "query" }),
  )
  expect(uts.paths["/provider/kilo/oauth/confirm"]?.post?.responses[200]?.content?.[media]?.schema).toHaveProperty(
    ["properties", "confirmationRequired", "type"],
    "boolean",
  )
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
  for (const route of [spec.paths[profile]?.get, operation]) {
    expect(route?.parameters).toEqual(
      expect.arrayContaining([expect.objectContaining({ in: "query", name: "scope", required: false })]),
    )
  }
  expect(operation).toHaveProperty(["responses", "200", "content", media, "schema", "type"], "boolean")
  expect(operation).toHaveProperty(
    ["responses", "403", "content", media, "schema", "anyOf"],
    expect.arrayContaining([{ $ref: "#/components/schemas/effect_HttpApiError_Forbidden" }]),
  )
  expect(operation).toHaveProperty(
    ["responses", "409", "content", media, "schema", "anyOf"],
    expect.arrayContaining([
      { $ref: "#/components/schemas/KiloAccountContextError" },
      { $ref: "#/components/schemas/KiloManagedAccountError" },
    ]),
  )
  expect(operation).toHaveProperty(
    ["requestBody", "content", media, "schema", "properties", "organizationId", "anyOf"],
    expect.arrayContaining([{ type: "null" }]),
  )
}, 20_000)
