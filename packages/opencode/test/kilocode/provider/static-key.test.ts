import { afterEach, describe, expect, test } from "bun:test"
import { mask, messages, refusal, resolveKey as resolve } from "../../../src/kilocode/provider/static-key"

const KEYS = [
  "KILO_ORG_ID",
  "KILO_API_KEY",
  "KILO_AI_GATEWAY_URL",
  "KILO_API_URL",
  "KILO_CLI_UTS_ENVIRONMENT",
  "KILO_CLI_UTS_DEV_GATEWAY",
] as const
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

function resolveKey(env: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const key of KEYS) {
    const value = env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return resolve()
}

const PAT = "kilo_pat_0123456789abcdefKW4w"
const BOT = "kilo_bot_0123456789abcdefZZ9z"
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl"

describe("resolveKey", () => {
  test("is none when KILO_API_KEY is unset or empty", () => {
    expect(resolveKey({}).kind).toBe("none")
    expect(resolveKey({ KILO_API_KEY: "" }).kind).toBe("none")
    expect(resolveKey({ KILO_API_KEY: "   " }).kind).toBe("none")
  })

  test("accepts a personal access token and a bot key on official URLs", () => {
    expect(resolveKey({ KILO_API_KEY: PAT })).toEqual({
      kind: "key",
      value: PAT,
      type: "personal access token",
      base: "https://ai-gateway.kilo.ai/api/v1",
    })
    expect(resolveKey({ KILO_API_KEY: BOT })).toMatchObject({ kind: "key", type: "bot key" })
  })

  test("explicitly configured official URLs still count as official", () => {
    for (const env of [
      { KILO_AI_GATEWAY_URL: "https://ai-gateway.kilo.ai/api/v1/" },
      { KILO_API_URL: "https://api.kilo.ai" },
      { KILO_CLI_UTS_ENVIRONMENT: "staging" },
      { KILO_AI_GATEWAY_URL: "https://staging-ai-gateway.kilo.ai/api/v1" },
    ]) {
      expect(resolveKey({ ...env, KILO_API_KEY: "placeholder" }).kind).toBe("invalid")
    }
    expect(resolveKey({ KILO_CLI_UTS_ENVIRONMENT: "staging", KILO_API_KEY: PAT })).toMatchObject({
      kind: "key",
      base: "https://staging-ai-gateway.kilo.ai/api/v1",
    })
  })

  test("refuses a legacy JWT and any other value on official URLs", () => {
    expect(resolveKey({ KILO_API_KEY: JWT }).kind).toBe("legacy")
    expect(resolveKey({ KILO_API_KEY: "sk-something" }).kind).toBe("invalid")
    expect(resolveKey({ KILO_API_KEY: "kilo_rt_refresh" }).kind).toBe("invalid")
  })

  test("passes any value through when a Kilo URL points elsewhere, including loopback", () => {
    expect(
      resolveKey({ KILO_API_KEY: "placeholder-123", KILO_AI_GATEWAY_URL: "http://127.0.0.1:9999/api/v1" }),
    ).toEqual({ kind: "proxy", value: "placeholder-123", base: "http://127.0.0.1:9999/api/v1" })
    expect(resolveKey({ KILO_API_KEY: JWT, KILO_API_URL: "https://proxy.example.com" })).toEqual({
      kind: "proxy",
      value: JWT,
      base: "https://proxy.example.com/api/gateway/v1",
    })
  })

  test("a Kilo host with a non-standard URL keeps the key check", () => {
    for (const url of [
      "https://ai-gateway.kilo.ai/api/v1?x=1",
      "https://ai-gateway.kilo.ai/api/v1x",
      "https://ai-gateway.kilo.ai/other",
      "https://staging-ai-gateway.kilo.ai/whatever",
    ]) {
      expect(resolveKey({ KILO_AI_GATEWAY_URL: url, KILO_API_KEY: "placeholder-123" }).kind).toBe("invalid")
    }
    expect(resolveKey({ KILO_API_URL: "https://api.kilo.ai/foo", KILO_API_KEY: "placeholder-123" }).kind).toBe(
      "invalid",
    )
  })

  test("the development stack keeps the prefix check against its own gateway", () => {
    expect(
      resolveKey({
        KILO_API_KEY: PAT,
        KILO_CLI_UTS_ENVIRONMENT: "development",
        KILO_CLI_UTS_DEV_GATEWAY: "http://127.0.0.1:4010/api/v1",
      }),
    ).toMatchObject({ kind: "key", base: "http://127.0.0.1:4010/api/v1" })
  })
})

function jwt(header: object) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${part(header)}.${part({ sub: "x", aud: "kilo-gateway" })}.c2lnbmF0dXJlc2lnbmF0dXJl`
}

describe("UTS access tokens", () => {
  test("an at+jwt access token with an allowed algorithm is a key on a Kilo host", () => {
    for (const header of [
      { alg: "EdDSA", typ: "at+jwt", kid: "uts-token-1" },
      { alg: "ML-DSA-87", typ: "application/AT+JWT" },
    ]) {
      expect(resolveKey({ KILO_API_KEY: jwt(header) })).toMatchObject({ kind: "key", type: "UTS access token" })
    }
  })

  test("other JWTs stay legacy", () => {
    for (const header of [
      { alg: "HS256", typ: "JWT" },
      { alg: "HS256", typ: "at+jwt" },
      { alg: "EdDSA", typ: "JWT" },
      { alg: "none", typ: "at+jwt" },
    ]) {
      expect(resolveKey({ KILO_API_KEY: jwt(header) }).kind).toBe("legacy")
    }
  })
})

describe("malformed values", () => {
  test("a key with whitespace, control or non-ASCII characters, or nothing after its prefix, is invalid", () => {
    for (const value of [
      "kilo_pat_abc def0123456789",
      "kilo_pat_abc\ndef0123456789",
      "kilo_pat_…KW4w",
      "kilo_pat_",
      "kilo_bot_",
    ]) {
      expect(resolveKey({ KILO_API_KEY: value }).kind).toBe("invalid")
    }
  })

  test("a gateway override that is not a usable https URL is refused with a URL message", () => {
    for (const url of [
      "ai-gateway.kilo.ai/api/v1",
      "ftp://proxy.example.com/api/v1",
      "not a url",
      "http://ai-gateway.kilo.ai/api/v1",
      "http://proxy.example.com/api/v1",
      "https://user:pass@proxy.example.com/api/v1",
    ]) {
      expect(resolveKey({ KILO_AI_GATEWAY_URL: url, KILO_API_KEY: PAT })).toEqual({ kind: "url", value: PAT })
    }
    expect(messages.url).toContain("KILO_AI_GATEWAY_URL or KILO_API_URL")
  })

  test("http stays allowed for a loopback proxy", () => {
    for (const url of ["http://127.0.0.1:8787/api/v1", "http://localhost:8787/api/v1", "http://[::1]:8787/api/v1"]) {
      expect(resolveKey({ KILO_AI_GATEWAY_URL: url, KILO_API_KEY: "placeholder-123" }).kind).toBe("proxy")
    }
  })

  test("the web app host counts as a Kilo host", () => {
    expect(resolveKey({ KILO_API_URL: "https://app.kilo.ai", KILO_API_KEY: "placeholder-123" }).kind).toBe("invalid")
    expect(resolveKey({ KILO_API_URL: "https://app.kilo.ai", KILO_API_KEY: PAT }).kind).toBe("key")
  })
})

describe("mask", () => {
  test("keeps the known prefix and the last four characters", () => {
    expect(mask(PAT)).toBe("kilo_pat_…KW4w")
    expect(mask(BOT)).toBe("kilo_bot_…ZZ9z")
  })

  test("keeps the first four characters of an unknown value", () => {
    expect(mask("placeholder-123")).toBe("plac…-123")
  })

  test("never reveals most of a short value", () => {
    expect(mask("abcdefgh")).toBe("…")
    expect(mask("kilo_pat_abcd")).toBe("…")
    expect(mask("abcdefghi")).toBe("…")
    expect(mask("kilo_pat_abcdefgh")).toBe("…")
    expect(mask("kilo_pat_abcdefghi")).toBe("kilo_pat_…fghi")
  })
})

describe("messages.rejected", () => {
  const PAT = "kilo_pat_SECRETsecretSECRETKW4w"

  test("redacts the key when the server echoes it", () => {
    const line = messages.rejected(PAT, `bad token ${PAT}`)
    expect(line).not.toContain(PAT)
    expect(line).toContain("was rejected: bad token kilo_pat_…KW4w.")
  })

  test("redacts a key that an escape sequence splits", () => {
    const line = messages.rejected(PAT, `bad ${PAT.slice(0, 12)}\u001b[0m${PAT.slice(12)}`)
    expect(line).not.toContain(PAT)
    expect(line).toContain("bad kilo_pat_…KW4w")
  })

  test("a $ pattern in the mask cannot bring the key back", () => {
    const key = "Zq8vLr2mTn5xWp$&"
    process.env.KILO_AI_GATEWAY_URL = "https://proxy.example.com/api/v1"
    const line = messages.rejected(key, `bad ${key}`)
    expect(line).not.toContain(key)
  })

  test("prefers the server's message over a bare error code", () => {
    expect(refusal(JSON.stringify({ success: false, error: "access_denied", message: "Org policy denies this" }))).toBe(
      "Org policy denies this",
    )
    expect(refusal(JSON.stringify({ error: "invalid_token" }))).toBe("invalid_token")
  })

  test("a 403 with KILO_ORG_ID set points at the organization instead of a new token", () => {
    process.env.KILO_ORG_ID = "org-1"
    const line = messages.rejected(PAT, "org_mismatch", 403)
    expect(line).toContain("KILO_ORG_ID")
    expect(line).not.toContain("Create a new token")
  })

  test("strips control and escape characters and caps the length", () => {
    const line = messages.rejected(PAT, "line1\n\u001b[31mred\u001b[0m\tend" + "x".repeat(500))
    expect(line).toContain("was rejected: line1 red end")
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(line.length).toBeLessThan(500)
  })
})
