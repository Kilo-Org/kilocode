import { afterEach, describe, expect, test } from "bun:test"
import { mask, messages, resolveKey as resolve } from "../../../src/kilocode/provider/static-key"

const KEYS = [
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
      "https://u@ai-gateway.kilo.ai/api/v1",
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

  test("strips control and escape characters and caps the length", () => {
    const line = messages.rejected(PAT, "line1\n\u001b[31mred\u001b[0m\tend" + "x".repeat(500))
    expect(line).toContain("was rejected: line1 red end")
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(line.length).toBeLessThan(500)
  })
})
