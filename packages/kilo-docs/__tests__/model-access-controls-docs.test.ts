import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = () => fs.readFileSync(path.join(root, "pages/collaborate/enterprise/model-access-controls.md"), "utf8")

describe("model access controls documentation", () => {
  it("lists Advanced policies cards in UI order and documents Data collection options", () => {
    const page = read()

    const advancedPolicies =
      "The **Advanced policies** tab contains three cards, in order: **New models**, **Data collection**, and **Request routing**."
    expect(page).toContain(advancedPolicies)

    const newModelsHeading = page.indexOf("#### New models")
    const dataCollectionHeading = page.indexOf("#### Data collection")
    const requestRoutingHeading = page.indexOf("#### Request routing")
    expect(newModelsHeading).toBeGreaterThanOrEqual(0)
    expect(newModelsHeading).toBeLessThan(dataCollectionHeading)
    expect(dataCollectionHeading).toBeLessThan(requestRoutingHeading)

    const start = page.indexOf("#### Data collection")
    const end = page.indexOf("\n#### Request routing", start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const dataCollection = page.slice(start, end)

    expect(dataCollection).toContain("**Kilo default**")
    expect(dataCollection).toContain("**Allow data collection**")
    expect(dataCollection).toContain("**Deny data collection**")
    expect(dataCollection).toContain("providers marked **No training**")
    expect(dataCollection).toContain("Requests that use your own provider keys (BYOK) are exempt from this policy.")
  })

  it("discloses router classifier routing and how to avoid it", () => {
    const page = read()

    const start = page.indexOf("#### Request routing")
    const end = page.indexOf("\n### ", start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const requestRouting = page.slice(start, end)

    expect(requestRouting).toContain(
      "Kilo Auto and custom routers send prompt prefixes to a classifier through OpenRouter to select a model",
    )
    expect(requestRouting).toContain(
      "regardless of the **Inference region** and **Allow OpenRouter** settings",
    )
    expect(requestRouting).toContain("Selecting a specific model instead of a router avoids this classifier request.")
  })
})
