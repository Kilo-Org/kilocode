import { describe, it, expect } from "bun:test"
import { resolveLocale, selectedLocale, t, translate } from "../../src/services/i18n"

describe("extension host i18n", () => {
  it("returns translated string for known key", () => {
    const result = t("kilocode:attention.done")
    expect(typeof result).toBe("string")
    expect(result.length).toBeGreaterThan(0)
    expect(result).not.toBe("kilocode:attention.done")
  })

  it("returns the key itself for unknown key", () => {
    expect(t("nonexistent.key.that.does.not.exist")).toBe("nonexistent.key.that.does.not.exist")
  })

  it("returns empty string for empty key", () => {
    expect(t("")).toBe("")
  })

  it("interpolates a variable", () => {
    const result = t("mcp.signIn.success", { name: "GitHub" })
    expect(result).toContain("GitHub")
    expect(result).not.toContain("{{name}}")
  })

  it("interpolates numeric variable as string", () => {
    const result = t("mcp.signIn.success", { name: 42 as unknown as string })
    expect(result).toContain("42")
  })

  it("leaves unreferenced vars intact in template", () => {
    const result = t("mcp.signIn.success", { unrelated: "value" })
    expect(result).toContain("{{name}}")
  })

  it("returns the raw template when called without vars on a template key", () => {
    const result = t("mcp.signIn.success")
    expect(result).toContain("{{name}}")
  })

  it("handles empty vars object (no interpolation)", () => {
    const result = t("kilocode:attention.done", {})
    expect(typeof result).toBe("string")
    expect(result).not.toContain("{{")
  })

  it("resolves supported locale variants", () => {
    expect(resolveLocale("de-DE")).toBe("de")
    expect(resolveLocale("pt-BR")).toBe("br")
    expect(resolveLocale("nb-NO")).toBe("no")
    expect(resolveLocale("zh-CN")).toBe("zh")
    expect(resolveLocale("zh-Hant")).toBe("zht")
    expect(resolveLocale("zh-TW")).toBe("zht")
  })

  it("falls back to English for unsupported locales", () => {
    expect(resolveLocale("sv-SE")).toBe("en")
  })

  it("prefers Kilo new language setting over VS Code language", () => {
    const vscode = {
      env: { language: "en" },
      workspace: {
        getConfiguration: (section: string) => ({
          get: () => (section === "kilo-code.new" ? "de" : undefined),
        }),
      },
    } as unknown as typeof import("vscode")

    expect(selectedLocale(vscode)).toBe("de")
  })

  it("uses VS Code language when Kilo language setting is automatic", () => {
    const vscode = {
      env: { language: "nl" },
      workspace: {
        getConfiguration: () => ({
          get: () => undefined,
        }),
      },
    } as unknown as typeof import("vscode")

    expect(selectedLocale(vscode)).toBe("nl")
  })

  it("translates copy for German", () => {
    const text = translate("de", "mcp.signIn.success", { name: "GitHub" })

    expect(text).not.toContain("Signed in")
    expect(text).toContain("angemeldet")
  })
})
