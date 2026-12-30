import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const page = path.join(root, "pages/gateway/api-reference.md")
const content = fs.readFileSync(page, "utf8")
const oauthPage = path.join(root, "pages/gateway/oauth.md")
const oauthContent = fs.readFileSync(oauthPage, "utf8")

describe("gateway api reference", () => {
  it("documents a strict object currentModel in the auto-routing preview example", () => {
    const preview = content.slice(content.indexOf("## Auto-routing preview"))
    const match = preview.match(/```json\n(\{[\s\S]*?\})\n```/)
    expect(match).not.toBeNull()
    const body = JSON.parse(match![1])
    expect(body.currentModel).toEqual({
      model: expect.any(String),
      variant: expect.any(String),
    })
  })

  it("documents auto-routing preview body and rate limits separately from the endpoint-specific limits", () => {
    const preview = content.slice(content.indexOf("## Auto-routing preview"), content.indexOf("## Request size limits"))
    expect(preview).toContain("64 KiB")
    expect(preview).toContain("5 requests per minute")
    expect(preview).toContain("413")
    expect(preview).toContain("429")
    expect(preview).toContain("64 MiB inference")
    expect(preview).toContain("1 MiB control")
  })

  it("documents endpoint-specific request body size limits", () => {
    const limits = content.slice(content.indexOf("## Request size limits"), content.indexOf("## Error codes"))
    expect(limits).toContain("64 MiB")
    expect(limits).toContain("1 MiB")
    expect(limits).toContain("64 KiB")
    expect(content).not.toContain("20MB")
  })

  it("documents 422, provider credential 502, and guardrail 400/503 errors", () => {
    expect(content).toMatch(/\|\s*422\s*\|.*credential/i)
    expect(content).toMatch(/\|\s*502\s*\|.*credential.*cannot be fixed by the caller/i)
    const guardrails = content.slice(content.indexOf("### Guardrail errors"))
    expect(guardrails).toMatch(/\|\s*400\s*\|.*guardrail block/i)
    expect(guardrails).toMatch(/\|\s*503\s*\|.*guardrail unavailable/i)
  })

  it("documents chat completion provider preferences, streaming usage, and providerOptions rejection", () => {
    const chat = content.slice(content.indexOf("## Chat completions"), content.indexOf("## Tool calling"))
    for (const field of [
      "order",
      "sort",
      "only",
      "ignore",
      "data_collection",
      "zdr",
      "require_parameters",
      "allow_fallbacks",
      "max_price",
    ]) {
      expect(chat).toMatch(new RegExp(`\\b${field}\\?:`))
    }
    expect(chat).toContain("provider?: ProviderPreferences")
    expect(chat).toMatch(/organization polic(?:y|ies) can only tighten/i)
    expect(chat).toContain("stream_options?:")
    expect(chat).toContain("automatically sets `stream_options.include_usage` to `true`")
    expect(chat).toContain("`providerOptions` is not supported")
    expect(chat).toContain('error_type: "unsupported_field"')
    expect(chat).toMatch(/rejected with HTTP `400`/)
    expect(chat).toMatch(/Use `provider`/)
  })

  it("documents organization model scope, audience, and validation organization binding", () => {
    const personalValidate = content.slice(content.indexOf("## Validate a model"), content.indexOf("## Organization models"))
    expect(personalValidate).toContain("member catalog")
    expect(personalValidate).toContain("X-KiloCode-OrganizationId")
    expect(personalValidate).toMatch(/returns HTTP `400`/)
    expect(personalValidate).toContain("/api/organizations/[id]/models/validate")

    const org = content.slice(content.indexOf("## Organization models"), content.indexOf("## Embeddings"))
    expect(org).toContain("kilo-api:organizations.read")
    expect(org).toMatch(/bound bot and runtime credentials/i)
    expect(org).toContain("`audience=member` (default)")
    expect(org).toContain("`audience=shared_services`")
    expect(org).toMatch(/other `audience` value returns HTTP `400`/)
    expect(org).toMatch(/member catalog/)
    expect(org).toMatch(/credential must be bound to the organization identified by `\{id\}` in the path/)
  })

  it("documents embeddings request fields, input shapes, and response formats", () => {
    const embeddings = content.slice(content.indexOf("## Embeddings"), content.indexOf("## List embedding models"))
    expect(embeddings).not.toMatch(/\buser\?:/)
    expect(embeddings).not.toContain('"model": "mistral/mistral-embed"')
    expect(embeddings).toContain("safety_identifier?: string")
    expect(embeddings).toContain("provider?: ProviderPreferences")
    expect(embeddings).toContain("input_type?:")
    expect(embeddings).toContain("dimensions?: number")
    expect(embeddings).toContain('encoding_format?: "float" | "base64"')
    expect(embeddings).toContain("input: string | string[] | number[] | number[][]")
    expect(embeddings).toMatch(/string, an array of strings, a single token-ID array \(`number\[\]`\), or an array of token-ID arrays \(`number\[\]\[\]`\)/)
    expect(embeddings).toContain("2048 inputs")
    expect(embeddings).toContain("embedding: number[] | string")
    expect(embeddings).toMatch(/float `number\[\]`/)
    expect(embeddings).toContain('encoding_format: "base64"')
    expect(embeddings).toMatch(/base64-encoded `string`/)
  })

  it("documents the current embedding model catalog and organization-scoped filtering", () => {
    const catalog = content.slice(
      content.indexOf("## List embedding models"),
      content.indexOf("## Audio transcriptions"),
    )
    const match = catalog.match(/```json\n(\{[\s\S]*?\})\n```/)
    expect(match).not.toBeNull()
    const body = JSON.parse(match![1])
    expect(body.defaultModel).toBe("mistralai/mistral-embed-2312")
    expect(body.models[0]).toMatchObject({
      id: "mistralai/mistral-embed-2312",
      name: "Mistral Embed 2312",
      scoreThreshold: 0.35,
      dimensionMode: "fixed",
    })
    expect(body.aliases).toEqual({
      "mistral-embed-2312": "mistralai/mistral-embed-2312",
    })
    expect(catalog).toMatch(/`"fixed"` means the model only supports its fixed dimension/)
    expect(catalog).toMatch(/conflicting `dimensions` value are rejected/)
    expect(catalog).toContain("X-KiloCode-OrganizationId")
    expect(catalog).toMatch(/models and aliases allowed for that organization/)
    expect(catalog).toMatch(/`defaultModel` falls back to the first allowed model/)
    expect(catalog).toContain("HTTP `409`")
  })

  it("documents the unauthenticated OpenAPI specification endpoint", () => {
    const openapi = content.slice(content.indexOf("## OpenAPI specification"), content.indexOf("## Chat completions"))
    expect(openapi).toContain("OpenAPI 3.1.0")
    expect(openapi).toContain("GET /openapi.json")
    expect(openapi).toContain("HEAD /openapi.json")
    expect(openapi).toContain("https://ai-gateway.kilo.ai/api/v1/openapi.json")
    expect(openapi).toMatch(/No authentication is required/)
  })

  it("documents providerOptions rejection across LLM proxy routes, embeddings, and System One", () => {
    const chat = content.slice(content.indexOf("## Chat completions"), content.indexOf("## Tool calling"))
    expect(chat).toMatch(/LLM proxy routes \(chat completions, responses, messages, and Gemini\)/)
    const responses = content.slice(
      content.indexOf("## OpenAI Responses API"),
      content.indexOf("## Anthropic Messages API"),
    )
    expect(responses).toContain("`providerOptions`")
    expect(responses).toContain('error_type: "unsupported_field"')
    const messages = content.slice(content.indexOf("## Anthropic Messages API"), content.indexOf("## Gemini API"))
    expect(messages).toContain("`providerOptions`")
    expect(messages).toContain('error_type: "unsupported_field"')
    const gemini = content.slice(content.indexOf("## Gemini API"), content.indexOf("## TypeSafe System One"))
    expect(gemini).toContain("`providerOptions`")
    expect(gemini).toContain('error_type: "unsupported_field"')
    const embeddings = content.slice(content.indexOf("## Embeddings"), content.indexOf("## List embedding models"))
    expect(embeddings).toContain("`providerOptions` is not supported")
    expect(embeddings).toContain('error_type: "unsupported_field"')
    const systemOne = content.slice(content.indexOf("## TypeSafe System One"), content.indexOf("## List models"))
    expect(systemOne).toContain("`providerOptions` is not supported")
    expect(systemOne).toContain('error_type: "unsupported_field"')
  })

  it("documents Gemini routes with and without the models/ prefix and their OAuth resource rule", () => {
    const gemini = content.slice(content.indexOf("## Gemini API"), content.indexOf("## TypeSafe System One"))
    for (const route of [
      "/api/v1/{model}:generateContent",
      "/api/v1/{model}:streamGenerateContent",
      "/api/v1beta/{model}:generateContent",
      "/api/v1beta/{model}:streamGenerateContent",
    ]) {
      expect(gemini).toContain(route)
    }
    expect(gemini).toMatch(/no endpoint-specific protected resource metadata documents/)
    const scopes = oauthContent.slice(
      oauthContent.indexOf("## Scopes and resource"),
      oauthContent.indexOf("### Multiple scopes"),
    )
    for (const route of [
      "/api/v1/{model}:generateContent",
      "/api/v1/{model}:streamGenerateContent",
      "/api/v1beta/{model}:generateContent",
      "/api/v1beta/{model}:streamGenerateContent",
    ]) {
      expect(scopes).toContain(route)
    }
    expect(scopes).toMatch(/do not have endpoint-specific metadata documents/)
  })

  it("documents the models-by-provider response schema and organization filtering", () => {
    const section = content.slice(
      content.indexOf("## List models by provider"),
      content.indexOf("## List model endpoints"),
    )
    const match = section.match(/```json\n(\{[\s\S]*?\})\n```/)
    expect(match).not.toBeNull()
    const body = JSON.parse(match![1])
    expect(body.total_providers).toBe(1)
    expect(body.total_models).toBe(1)
    expect(typeof body.generated_at).toBe("string")
    expect(Array.isArray(body.providers)).toBe(true)
    const provider = body.providers[0]
    expect(provider.slug).toBe("anthropic")
    expect(typeof provider.dataPolicy).toBe("object")
    expect(Array.isArray(provider.models)).toBe(true)
    const model = provider.models[0]
    expect(model.slug).toBe("anthropic/claude-sonnet-4.6")
    expect(model.name).toBe("Claude Sonnet 4.6")
    expect(model.context_length).toBe(200000)
    expect(typeof model.endpoint).toBe("object")
    for (const field of [
      "providers",
      "total_providers",
      "total_models",
      "generated_at",
      "openRouterDenyDataCollection",
      "openRouterProvisionalProviders",
      "input_modalities",
      "output_modalities",
      "updated_at",
    ]) {
      if (field.startsWith("openRouter")) {
        expect(section).not.toContain(field)
      } else {
        expect(section).toContain(field)
      }
    }
    expect(section).toContain("X-KiloCode-OrganizationId")
    expect(section).not.toMatch(/same fields as `GET \/models`/)
  })

  it("documents machine-readable paid model auth, data consent, and data collection errors", () => {
    const errors = content.slice(
      content.indexOf("### Machine-readable error types"),
      content.indexOf("### Guardrail errors"),
    )
    expect(errors).toMatch(/`paid_model_auth_required`\s*\|\s*`401`/)
    expect(errors).toContain("PAID_MODEL_AUTH_REQUIRED")
    expect(errors).toMatch(/`model_data_consent_required`\s*\|\s*`400`/)
    expect(errors).toContain("x-should-retry: false")
    expect(errors).toContain("MODEL_DATA_CONSENT_REQUIRED")
    expect(errors).toContain("metadata.modelId")
    expect(errors).toContain("metadata.consentUrl")
    expect(errors).toMatch(/organization bot keys/i)
    expect(errors).toMatch(/`data_collection_required`\s*\|\s*`400`/)
    expect(errors).toMatch(/zero data retention/i)
  })
})
