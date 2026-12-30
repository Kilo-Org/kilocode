import { describe, expect, test } from "bun:test"
import { KiloStaticKey } from "../src/index.js"

const PRODUCTION = "https://ai-gateway.kilo.ai/api/v1"
const STAGING = "https://staging-ai-gateway.kilo.ai/api/v1"
const PAT = "kilo_pat_0123456789abcdefKW4w"
const BOT = "kilo_bot_0123456789abcdefZZ9z"
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl"

const resolve = (env: Record<string, string | undefined>, managed = PRODUCTION, development = false) =>
  KiloStaticKey.resolve(env, { managed, development })

describe("resolve", () => {
  test("is none when KILO_API_KEY is unset or blank", () => {
    expect(resolve({}).kind).toBe("none")
    expect(resolve({ KILO_API_KEY: "" }).kind).toBe("none")
    expect(resolve({ KILO_API_KEY: "   " }).kind).toBe("none")
  })

  test("ignores the old extension variable", () => {
    expect(resolve({ KILOCODE_TOKEN: PAT }).kind).toBe("none")
  })

  test("accepts a personal access token and a bot key on the managed gateway", () => {
    expect(resolve({ KILO_API_KEY: PAT })).toEqual({
      kind: "key",
      value: PAT,
      type: "personal access token",
      base: PRODUCTION,
    })
    expect(resolve({ KILO_API_KEY: BOT })).toEqual({ kind: "key", value: BOT, type: "bot key", base: PRODUCTION })
    expect(resolve({ KILO_API_KEY: PAT }, STAGING)).toMatchObject({ kind: "key", base: STAGING })
  })

  test("refuses a legacy JWT and any other value on Kilo's own hosts", () => {
    expect(resolve({ KILO_API_KEY: JWT })).toEqual({ kind: "legacy", value: JWT })
    expect(resolve({ KILO_API_KEY: "sk-something" })).toEqual({ kind: "invalid", value: "sk-something" })
    expect(resolve({ KILO_API_KEY: "kilo_rt_refresh" }).kind).toBe("invalid")
  })

  test("an explicitly configured Kilo host keeps the prefix check, whatever its path, query or userinfo", () => {
    for (const env of [
      { KILO_AI_GATEWAY_URL: "https://ai-gateway.kilo.ai/api/v1/" },
      { KILO_AI_GATEWAY_URL: "https://ai-gateway.kilo.ai/api/v1?x=1" },
      { KILO_AI_GATEWAY_URL: "https://u@ai-gateway.kilo.ai/api/v1" },
      { KILO_AI_GATEWAY_URL: "https://ai-gateway.kilo.ai/other" },
      { KILO_AI_GATEWAY_URL: "https://staging-ai-gateway.kilo.ai/whatever" },
      { KILO_API_URL: "https://api.kilo.ai" },
      { KILO_API_URL: "https://api.kilo.ai/foo" },
      { KILO_API_URL: "https://staging-app.kilo.ai" },
    ]) {
      expect({ env, kind: resolve({ ...env, KILO_API_KEY: "placeholder-123" }).kind }).toEqual({
        env,
        kind: "invalid",
      })
    }
  })

  test("passes any value through to another host, including loopback", () => {
    expect(resolve({ KILO_API_KEY: "placeholder-123", KILO_AI_GATEWAY_URL: "http://127.0.0.1:9999/api/v1" })).toEqual({
      kind: "proxy",
      value: "placeholder-123",
      base: "http://127.0.0.1:9999/api/v1",
    })
    expect(resolve({ KILO_API_KEY: JWT, KILO_API_URL: "https://proxy.example.com" })).toEqual({
      kind: "proxy",
      value: JWT,
      base: "https://proxy.example.com/api/gateway/v1",
    })
  })

  test("the development stack keeps the prefix check against its own gateway and ignores URL overrides", () => {
    const local = "http://127.0.0.1:4010/api/v1"
    expect(resolve({ KILO_API_KEY: PAT, KILO_AI_GATEWAY_URL: "http://127.0.0.1:1/api/v1" }, local, true)).toEqual({
      kind: "key",
      value: PAT,
      type: "personal access token",
      base: local,
    })
    expect(resolve({ KILO_API_KEY: "placeholder-123" }, local, true).kind).toBe("invalid")
  })
})

describe("mask", () => {
  test("keeps the known prefix and the last four characters", () => {
    expect(KiloStaticKey.mask(PAT)).toBe("kilo_pat_…KW4w")
    expect(KiloStaticKey.mask(BOT)).toBe("kilo_bot_…ZZ9z")
  })

  test("keeps the first four characters of an unknown value", () => {
    expect(KiloStaticKey.mask("placeholder-123")).toBe("plac…-123")
  })

  test("never reveals most of a short value", () => {
    expect(KiloStaticKey.mask("abcdefgh")).toBe("…")
    expect(KiloStaticKey.mask("abcdefghi")).toBe("…")
    expect(KiloStaticKey.mask("kilo_pat_abcd")).toBe("…")
    expect(KiloStaticKey.mask("kilo_pat_abcdefgh")).toBe("…")
    expect(KiloStaticKey.mask("kilo_pat_abcdefghi")).toBe("kilo_pat_…fghi")
  })
})

describe("messages", () => {
  const SECRET = "kilo_pat_SECRETsecretSECRETKW4w"

  test("the texts match the v1 CLI character for character", () => {
    expect(KiloStaticKey.messages.legacy).toBe(
      "KILO_API_KEY holds a legacy Kilo API key, which this version of Kilo no longer accepts. Create a personal access token at https://app.kilo.ai/profile and set KILO_API_KEY to it.",
    )
    expect(KiloStaticKey.messages.invalid).toBe(
      "KILO_API_KEY is not a Kilo personal access token (kilo_pat_...) or bot key (kilo_bot_...). Create one at https://app.kilo.ai/profile.",
    )
    expect(KiloStaticKey.messages.rejected(SECRET)).toBe(
      "Kilo API key from KILO_API_KEY (kilo_pat_…KW4w) was rejected. Create a new token at https://app.kilo.ai/profile and set KILO_API_KEY, or unset KILO_API_KEY to use your signed-in Kilo account (kilo account login).",
    )
    expect(KiloStaticKey.messages.hint("You've been signed out of Kilo")).toBe(
      "You've been signed out of Kilo. Check KILO_API_KEY, or unset it to use your signed-in Kilo account (kilo account login).",
    )
  })

  test("a rejection names the server's reason and redacts the key when the server echoes it", () => {
    const line = KiloStaticKey.messages.rejected(SECRET, `bad token ${SECRET}.`)
    expect(line).not.toContain(SECRET)
    expect(line).toContain("was rejected: bad token kilo_pat_…KW4w. Create")
  })

  test("a key split by an escape sequence is still redacted", () => {
    const line = KiloStaticKey.messages.rejected(SECRET, `bad ${SECRET.slice(0, 12)}\u001b[0m${SECRET.slice(12)}`)
    expect(line).not.toContain(SECRET)
    expect(line).toContain("was rejected: bad kilo_pat_…KW4w. Create")
  })

  test("control and escape characters are stripped and the reason is capped", () => {
    const line = KiloStaticKey.messages.rejected(SECRET, "line1\n\u001b[31mred\u001b[0m\tend" + "x".repeat(500))
    expect(line).toContain("was rejected: line1 red end")
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(line).toContain("end" + "x".repeat(187) + "…. Create")
    expect(line).not.toContain("x".repeat(188))
  })
})

describe("refusal", () => {
  test("reads the reason from each Gateway error envelope", () => {
    expect(KiloStaticKey.refusal('{"error":"revoked"}')).toBe("revoked")
    expect(KiloStaticKey.refusal('{"error":{"message":"Token revoked","code":"INVALID_TOKEN"}}')).toBe("Token revoked")
    expect(KiloStaticKey.refusal('{"error":{"code":"INVALID_TOKEN"}}')).toBe("INVALID_TOKEN")
    expect(KiloStaticKey.refusal('{"message":"nope"}')).toBe("nope")
  })

  test("a body that is not a JSON object carries no reason", () => {
    expect(KiloStaticKey.refusal("")).toBeUndefined()
    expect(KiloStaticKey.refusal("<html>Forbidden</html>")).toBeUndefined()
    expect(KiloStaticKey.refusal("[1]")).toBeUndefined()
  })
})
