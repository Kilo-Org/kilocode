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
})
