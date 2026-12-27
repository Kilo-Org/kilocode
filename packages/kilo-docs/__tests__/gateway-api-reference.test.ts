import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const page = path.join(root, "pages/gateway/api-reference.md")
const content = fs.readFileSync(page, "utf8")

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
})
