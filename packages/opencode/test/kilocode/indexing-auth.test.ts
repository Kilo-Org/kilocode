import { describe, expect, test } from "bun:test"
import {
  hasKiloIndexingAuth,
  indexingWithKiloDefault,
  resolveKiloIndexingAuth,
  shouldDefaultIndexingToKilo,
} from "../../src/kilocode/indexing-auth"

describe("Kilo indexing auth resolution", () => {
  test("uses the managed account instead of a stored Kilo token", () => {
    const auth = resolveKiloIndexingAuth({
      config: { indexing: { kilo: { apiKey: "idx-token", baseUrl: "https://idx.test", organizationId: "org_idx" } } },
      env: { KILO_API_KEY: "env-token", KILO_ORG_ID: "org_env" },
    })

    expect(auth).toEqual({ managed: true })
    expect(hasKiloIndexingAuth({ config: { indexing: { kilo: { apiKey: "idx-token" } } } })).toBe(true)
  })

  test("defaults embedding to managed Kilo only when no other embedder is configured", () => {
    const auth = { managed: true }

    expect(shouldDefaultIndexingToKilo({}, auth)).toBe(true)
    expect(indexingWithKiloDefault({}, auth)).toEqual({ provider: "kilo" })
    expect(shouldDefaultIndexingToKilo({ provider: "openai" }, auth)).toBe(false)
    expect(shouldDefaultIndexingToKilo({ openai: { apiKey: "openai-key" } }, auth)).toBe(false)
    expect(shouldDefaultIndexingToKilo({ ollama: { baseUrl: "http://localhost:11434" } }, auth)).toBe(false)
  })
})
