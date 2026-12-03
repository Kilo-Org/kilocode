import { Context } from "effect"
import { OpenApi, type HttpApi, type HttpApiGroup } from "effect/unstable/httpapi"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"

const media = "application/json"
const accountErrors = {
  403: "KiloAccountUnavailable",
  409: "KiloManagedAccountError",
} as const
const unavailable = `#/components/schemas/${accountErrors[403]}`
const managed = `#/components/schemas/${accountErrors[409]}`
const providerError = /^ProviderAuthError\d*$/

export function accountDocApi<Id extends string, Groups extends HttpApiGroup.Any>(api: HttpApi.HttpApi<Id, Groups>) {
  if (usesManagedKiloAccount()) return api

  const transform = Context.getUnsafe(api.annotations, OpenApi.Transform)
  // Effect gives this separately annotated API its own generated spec and cache.
  // Leave PublicApi (including the SDK generator's spec) untouched.
  return api.annotate(OpenApi.Transform, (input) => {
    const spec = transform(input)
    if (!record(spec) || !record(spec.paths) || !record(spec.components) || !record(spec.components.schemas)) {
      throw new TypeError("Unexpected generated OpenAPI document")
    }
    const {
      paths,
      components: { schemas },
    } = spec

    delete paths["/provider/kilo/oauth"]
    // The reconnect confirm route and its projection are managed-only; the legacy callback still answers a boolean.
    delete paths["/provider/kilo/oauth/confirm"]
    const callbackResponse = field(
      paths["/provider/{providerID}/oauth/callback"],
      "post",
      "responses",
      "200",
      "content",
      media,
    )
    if (record(callbackResponse)) callbackResponse.schema = { type: "boolean" }
    const authRemoveResponse = field(paths["/auth/{providerID}"], "delete", "responses", "200", "content", media)
    if (record(authRemoveResponse)) {
      const description = field(authRemoveResponse, "schema", "description")
      authRemoveResponse.schema = { type: "boolean", description }
    }
    const status = field(paths["/kilo/auth-status"], "get", "responses", "200", "content", media, "schema")
    const profile = field(paths["/kilo/profile"], "get", "responses", "200", "content", media, "schema")
    const authorization = paths["/provider/{providerID}/oauth/authorize"]
    const authorize = field(authorization, "post", "requestBody", "content", media, "schema")
    const responses = field(authorization, "post", "responses")
    if (record(responses)) delete responses[429]
    delete schemas.KiloAuthorizeRateLimited
    const callback = field(
      paths["/provider/{providerID}/oauth/callback"],
      "post",
      "requestBody",
      "content",
      media,
      "schema",
    )
    removeProperty(status, "uts")
    removeProperty(status, "legacyAccount")
    removeProperty(profile, "accountVersion")
    removeProperty(authorize, "flow")
    removeProperty(authorize, "reconnect")
    removeProperty(callback, "attemptID")
    removeProperty(schemas.ProviderAuthAuthorization, "attemptID")
    removeProperty(schemas.ProviderAuthAuthorization, "expiresAt")

    for (const name in schemas) {
      // Detach the managed field from any numbered variant of the shared provider error.
      if (providerError.test(name)) removeProperty(properties(schemas[name])?.data, "reason")
    }

    delete schemas[accountErrors[403]]
    delete schemas[accountErrors[409]]
    for (const path in paths) {
      const item = paths[path]
      if (!record(item)) continue
      for (const method in item) {
        const responses = field(item[method], "responses")
        if (!record(responses)) continue
        if (field(responses[403], "content", media, "schema", "$ref") === unavailable) delete responses[403]
        if (field(responses[409], "content", media, "schema", "$ref") === managed) delete responses[409]
      }
    }
    return spec
  })
}

function field(root: unknown, ...keys: string[]) {
  let node = root
  for (const key of keys) {
    if (!record(node)) return undefined
    node = node[key]
  }
  return node
}

function removeProperty(schema: unknown, name: string) {
  const fields = properties(schema)
  if (fields) delete fields[name]
}

function properties(schema: unknown) {
  return record(schema) && record(schema.properties) ? schema.properties : undefined
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
