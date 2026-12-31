import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const settings = fs.readFileSync(path.join(root, "pages/desktop/settings/ai.md"), "utf8")

function customProviderSection() {
  const start = settings.indexOf("- **Add a custom provider**")
  const end = settings.indexOf("Hosted models run through the gateway", start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return settings.slice(start, end)
}

describe("desktop AI settings documentation", () => {
  it("documents the custom provider fields and model table", () => {
    const section = customProviderSection()
    expect(section).toContain("**Provider name**")
    expect(section).toContain("**OpenAI Compatible** (the default)")
    expect(section).toContain("**OpenAI Responses**")
    expect(section).toContain("**Anthropic Messages**")
    expect(section).toContain("`http://` or `https://`")
    expect(section).toContain("optional **API key**")
    expect(section).toContain("**Model ID**")
    expect(section).toContain("required **Context**")
    expect(section).toContain("optional **Max output**")
    expect(section).toContain("**Reasoning**")
    expect(section).toContain("**Images**")
    expect(section).toContain("**All models** toggles")
    expect(section).toContain("**Remove** action")
  })

  it("documents loading models from the server and manual fallback", () => {
    const section = customProviderSection()
    expect(section).toContain("**Load models from server**")
    expect(section).toContain("`<Base URL>/models`")
    expect(section).toContain("search the results and add one or more models")
    expect(section).toContain("enabled only when the **Base URL** is a valid `http://` or `https://` URL")
    expect(section).toContain("actionable error with **Try again**")
    expect(section).toContain("add models by **Model ID** manually")
  })

  it("documents required Context limits, input formats, and compaction", () => {
    const section = customProviderSection()
    expect(section).toContain("**Context** is required for every model before you can save")
    expect(section).toContain("**256** to **1,048,576**")
    expect(section).toContain("thousands separators")
    expect(section).toContain("`K` suffix (`64K` equals `65,536`)")
    expect(section).toContain("A missing **Context** blocks saving")
    expect(section).toContain("conversation compaction")
  })

  it("documents context auto-detection and connection changes", () => {
    const section = customProviderSection()
    expect(section).toContain("**llama.cpp**")
    expect(section).toContain("**vLLM**")
    expect(section).toContain("detect button beside the **Context** field")
    expect(section).toContain("**Context from server**")
    expect(section).toContain("**Context not detected**")
    expect(section).toContain("**Save** is disabled while detection runs")
    expect(section).toContain("clears detected contexts")
    expect(section).toContain("keeps values you entered manually")
  })

  it("documents optional Max output limits and defaults", () => {
    const section = customProviderSection()
    expect(section).toContain("**Max output** is optional")
    expect(section).toContain("**1** to **1,048,576**")
    expect(section).toContain("no more than half the model's **Context**")
    expect(section).toContain("reserves a fifth of the **Context** for replies, up to **32,000** tokens")
  })

  it("documents form validation and custom header rules", () => {
    const section = customProviderSection()
    expect(section).toContain("validates the form")
    expect(section).toContain("**Provider name** and an `http://` or `https://` **Base URL** are required")
    expect(section).toContain("at least one model is required")
    expect(section).toContain("**Model ID** values must be unique")
    expect(section).toContain("token limits must be whole numbers in range")
    expect(section).toContain("Each header requires both a name and a value")
    expect(section).toContain("header names must be unique (case-insensitive)")
    expect(section).toContain("`{env:MY_API_TOKEN}`")
  })
})
