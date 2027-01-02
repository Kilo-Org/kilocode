import { afterEach, describe, expect, test } from "bun:test"
import { environment, managedSessionIngestBase } from "../../src/kilocode/account/uts"

const previous = process.env.KILO_SESSION_INGEST_URL

afterEach(() => {
  if (previous === undefined) delete process.env.KILO_SESSION_INGEST_URL
  else process.env.KILO_SESSION_INGEST_URL = previous
})

describe("development session ingest endpoint", () => {
  test("honors a loopback override and defaults to the local port", () => {
    delete process.env.KILO_SESSION_INGEST_URL
    expect(managedSessionIngestBase(environment("development"))).toBe("http://localhost:8821")
    process.env.KILO_SESSION_INGEST_URL = "http://127.0.0.1:8921"
    expect(managedSessionIngestBase(environment("development"))).toBe("http://127.0.0.1:8921")
    process.env.KILO_SESSION_INGEST_URL = "http://127.0.0.1:8921/"
    expect(managedSessionIngestBase(environment("development"))).toBe("http://127.0.0.1:8921")
  })

  test("rejects non-loopback and https overrides", () => {
    process.env.KILO_SESSION_INGEST_URL = "https://ingest.kilosessions.ai"
    expect(() => managedSessionIngestBase(environment("development"))).toThrow(/Invalid development endpoint override/)
    process.env.KILO_SESSION_INGEST_URL = "http://example.com:8921"
    expect(() => managedSessionIngestBase(environment("development"))).toThrow(/Invalid development endpoint override/)
  })

  test("rejects credentialed, pathful, query, fragment, and malformed overrides", () => {
    for (const value of [
      "http://user:pass@127.0.0.1:8921",
      "http://user@127.0.0.1:8921",
      "http://127.0.0.1:8921/api/session",
      "http://127.0.0.1:8921/?x=1",
      "http://127.0.0.1:8921/#fragment",
      "not a url",
    ]) {
      process.env.KILO_SESSION_INGEST_URL = value
      expect(() => managedSessionIngestBase(environment("development")), value).toThrow(
        /Invalid development endpoint override/,
      )
    }
  })

  test("keeps pinned staging and production ingest origins", () => {
    process.env.KILO_SESSION_INGEST_URL = "http://127.0.0.1:8921"
    expect(managedSessionIngestBase(environment("production"))).toBe("https://ingest.kilosessions.ai")
    expect(managedSessionIngestBase(environment("staging"))).toBeUndefined()
  })
})
