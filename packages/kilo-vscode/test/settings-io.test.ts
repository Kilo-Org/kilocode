import { describe, expect, it } from "bun:test"
import {
  buildExport,
  KNOWN_KEYS,
  MAX_IMPORT_SIZE,
  META_VERSION,
  parseImport,
} from "../webview-ui/src/components/settings/settings-io"

describe("buildExport", () => {
  it("wraps the config in a _meta envelope", () => {
    const result = buildExport({ model: "anthropic/claude-sonnet-4" }, true)
    expect((result._meta as { version: number }).version).toBe(META_VERSION)
    expect(typeof (result._meta as { exportedAt: string }).exportedAt).toBe("string")
    expect(result.model).toBe("anthropic/claude-sonnet-4")
  })

  it("drops $schema and null keys", () => {
    const result = buildExport({ $schema: "https://example.com", username: undefined, share: null }, true)
    expect(result.$schema).toBeUndefined()
    expect(result.username).toBeUndefined()
    expect(result.share).toBeUndefined()
  })

  it("exports only keys that import accepts", () => {
    const result = buildExport({ username: "ada", future_key: 1, $schema: "x" }, true)
    expect(result.username).toBe("ada")
    expect(result.future_key).toBeUndefined()
    expect(result.$schema).toBeUndefined()
  })

  it.each([true, false])("round-trips an inherited global session_sync value of %p", (enabled) => {
    const exported = buildExport({ model: "kilo/x" }, enabled)
    expect(parseImport(JSON.stringify(exported))).toEqual({
      ok: true,
      config: { model: "kilo/x", session_sync: enabled },
    })
  })

  it("uses the effective preference when the exported file has a lower-priority value", () => {
    expect(buildExport({ session_sync: true }, false).session_sync).toBe(false)
  })

  it.each([false, true])("keeps an explicit %p when the effective preference is unavailable", (enabled) => {
    const exported = buildExport({ session_sync: enabled }, undefined)
    expect(parseImport(JSON.stringify(exported))).toEqual({ ok: true, config: { session_sync: enabled } })
  })

  it("preserves other settings without transferring an unknown preference", () => {
    const exported = buildExport({ session_sync: "false", username: "ada" }, undefined)
    expect(parseImport(JSON.stringify(exported))).toEqual({ ok: true, config: { username: "ada" } })
  })
})

describe("parseImport", () => {
  it("keeps only known top-level keys and strips _meta", () => {
    const result = parseImport(JSON.stringify({ _meta: { version: 1 }, username: "ada", unknown_key: 1 }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config).toEqual({ username: "ada" })
    expect(result.config.unknown_key).toBeUndefined()
    expect(result.config._meta).toBeUndefined()
  })

  it("rejects invalid JSON", () => {
    expect(parseImport("not json")).toEqual({ ok: false, error: "invalidJson" })
  })

  it.each([null, "false", 1])("rejects a non-boolean session_sync value of %p", (value) => {
    expect(parseImport(JSON.stringify({ session_sync: value }))).toEqual({ ok: false, error: "invalidConfig" })
  })

  it("rejects an object with no known keys and no _meta", () => {
    expect(parseImport(JSON.stringify({ nope: true }))).toEqual({ ok: false, error: "invalidConfig" })
  })

  it("accepts a _meta-only file as an empty import", () => {
    const result = parseImport(JSON.stringify({ _meta: { version: META_VERSION, exportedAt: "x" } }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config).toEqual({})
  })

  it("warns on a newer export version", () => {
    const result = parseImport(JSON.stringify({ _meta: { version: META_VERSION + 1 }, model: "kilo/x" }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warning).toBe("newerVersion")
  })

  it("exposes the v2 and migrated key set and the 1 MB cap", () => {
    expect(KNOWN_KEYS).toContain("username")
    expect(KNOWN_KEYS).toContain("permissions")
    expect(KNOWN_KEYS).toContain("permission")
    expect(MAX_IMPORT_SIZE).toBe(1_048_576)
  })
})
