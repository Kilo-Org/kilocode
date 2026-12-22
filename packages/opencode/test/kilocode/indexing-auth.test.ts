import { describe, expect, test } from "bun:test"
import {
  hasKiloIndexingAuth,
  indexingWithKiloDefault,
  resolveKiloIndexingAuth,
  shouldDefaultIndexingToKilo,
} from "../../src/kilocode/indexing-auth"

describe("Kilo indexing auth resolution", () => {
  test("never resolves legacy Kilo indexing auth in managed mode", () => {
    const inputs = [
      { config: { indexing: { kilo: { apiKey: "idx-token", baseUrl: "https://idx.test", organizationId: "org_idx" } } } },
      { config: { provider: { kilo: { options: { apiKey: "cfg-token" } } } } },
      { provider: { options: { kilocodeToken: "provider-token" } } },
      { auth: { type: "oauth", access: "oauth-token", accountId: "org_oauth" } },
      { env: { KILO_API_KEY: "env-token", KILO_ORG_ID: "org_env" } },
    ]
    for (const input of inputs) {
      expect(resolveKiloIndexingAuth(input)).toEqual({ managed: true })
      expect(hasKiloIndexingAuth(input)).toBe(true)
    }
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
