import { describe, expect, test } from "bun:test"
import {
  hasKiloIndexingAuth,
  resolveKiloIndexingAuth,
  shouldDefaultIndexingToKilo,
} from "../../src/kilocode/indexing-auth"

describe("Kilo indexing auth resolution", () => {
  // The managed account speaks UTS, so no legacy Kilo indexing credential is ever resolved.
  test("never resolves legacy Kilo indexing auth", () => {
    const inputs = [
      { config: { indexing: { kilo: { apiKey: "idx-token", baseUrl: "https://idx.test", organizationId: "org_idx" } } } },
      { config: { provider: { kilo: { options: { apiKey: "cfg-token" } } } } },
      { provider: { options: { kilocodeToken: "provider-token" } } },
      { auth: { type: "oauth", access: "oauth-token", accountId: "org_oauth" } },
      { env: { KILO_API_KEY: "env-token", KILO_ORG_ID: "org_env" } },
    ]
    for (const input of inputs) {
      expect(resolveKiloIndexingAuth(input)).toEqual({})
      expect(hasKiloIndexingAuth(input)).toBe(false)
    }
  })

  test("defaults to Kilo only when no provider or other embedder config is present", () => {
    const auth = { apiKey: "kilo-token" }

    expect(shouldDefaultIndexingToKilo({}, auth)).toBe(true)
    expect(shouldDefaultIndexingToKilo({ provider: "openai" }, auth)).toBe(false)
    expect(shouldDefaultIndexingToKilo({ openai: { apiKey: "openai-key" } }, auth)).toBe(false)
    expect(shouldDefaultIndexingToKilo({ ollama: { baseUrl: "http://localhost:11434" } }, auth)).toBe(false)
  })
})
