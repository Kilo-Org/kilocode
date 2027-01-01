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
      "Kilo Auto and custom routers send prompt prefixes to a classifier through Kilo's OpenRouter connection, or through the Vercel AI Gateway when an inference region is selected, to select a model",
    )
    expect(requestRouting).toContain(
      "Requests that use your organization's own provider keys (BYOK) are exempt from these routing rules, including OpenRouter and Vercel AI Gateway keys.",
    )
    expect(requestRouting).toContain(
      "The classifier obeys the **Inference region**, **Allow OpenRouter**, model and provider access, and **Data collection** policies.",
    )
    expect(requestRouting).toContain(
      "When those policies block the classifier request, routers skip classification and may use a fallback model.",
    )
    expect(requestRouting).toContain("Selecting a specific model instead of a router avoids this classifier request.")
    expect(requestRouting).not.toContain("regardless of the **Inference region** and **Allow OpenRouter** settings")
  })

  it("documents filter names, options, tab scoping, and table columns", () => {
    const page = read()

    const modelsStart = page.indexOf("### Models Tab")
    const providersStart = page.indexOf("### Providers Tab")
    expect(modelsStart).toBeGreaterThanOrEqual(0)
    expect(providersStart).toBeGreaterThan(modelsStart)
    const autoStart = page.indexOf("\n### Auto routing tab", providersStart)
    expect(autoStart).toBeGreaterThan(providersStart)
    const models = page.slice(modelsStart, providersStart)
    const providers = page.slice(providersStart, autoStart)

    expect(models).toContain("**Allowed** — a checkbox to allow or block the model.")
    expect(models).toContain("**Model** — the model name and ID")
    expect(models).toContain("**OpenRouter required** or **BYOK required**")
    expect(models).toContain("**Regions** — inference-region flags")
    expect(models).toContain("**Providers** — the number of providers offering the model.")
    expect(models).toContain("**Enabled** — the number of enabled providers offering the model")
    expect(models).toContain("**Show enabled only**, **No training**, **ZDR**, **Requires**, and **Region**")
    expect(models).toContain("**All**, **OpenRouter**, **BYOK**, **OpenRouter or BYOK**, or **None**")
    expect(models).toContain("**Not available** (**Not in United States**, **Not in European Union**, **Not in Australia**, **Not in Japan**)")
    expect(models).toContain("**Clear filters**")
    expect(models).not.toContain("**Policy**")
    expect(models).not.toContain("**Requirement**")

    expect(providers).toContain("**Allowed** — a checkbox to allow or block the provider.")
    expect(providers).toContain("**Provider** — the provider name and slug")
    expect(providers).toContain("**Headquarters** — the provider's headquarters country.")
    expect(providers).toContain("**Models** — the number of models the provider offers.")
    expect(providers).toContain("**Enabled** — the number of enabled models offered by the provider.")
    expect(providers).toContain("**Show enabled only**, **No training**, **ZDR**, **Requires**, and **Headquarters**")
    expect(providers).toContain("Filter by **Headquarters** using the multi-select list, which defaults to **All**")
    expect(providers).toContain("**Clear filters**")
    expect(providers).not.toContain("**Region**")
    expect(providers).not.toContain("**Regions**")

    expect(page).toContain("| **Requires** | Models & Providers |")
    expect(page).toContain("| **No training** | Models & Providers |")
    expect(page).toContain("| **ZDR** | Models & Providers |")
    expect(page).toContain("| **Region** | Models |")
    expect(page).toContain("| **Headquarters** | Providers |")
    expect(page).toContain("| **Clear filters** | Models & Providers |")
    expect(page).not.toContain("| **Policy** |")
    expect(page).not.toContain("| **Requirement** |")

    expect(page).toContain(
      "appears on the **Models** listing table and inside both details dialogs when gateway settings are available; it is not shown on the **Providers** listing table.",
    )
    expect(page).toContain(
      "A provider's details dialog lists that provider's models with an **Enabled** checkbox for each.",
    )
    expect(page).not.toContain("**Model allowed** checkbox")
  })

  it("documents regional inference pricing, surcharges, unavailable-region labels, and errors", () => {
    const page = read()

    const pricingStart = page.indexOf("## Model pricing")
    const pricingEnd = page.indexOf("\n## Filtering Options", pricingStart)
    expect(pricingStart).toBeGreaterThanOrEqual(0)
    expect(pricingEnd).toBeGreaterThan(pricingStart)
    const pricing = page.slice(pricingStart, pricingEnd)

    expect(pricing).toContain(
      "When your organization selects an inference region (**United States**, **European Union**, **Australia**, or **Japan**), the dialogs show regional prices and a legend naming the selected region.",
    )
    expect(pricing).toContain(
      "When a region costs more than the global list price, a **+N%** surcharge label appears next to its region flag.",
    )
    expect(pricing).toContain(
      "Hovering over or focusing the label shows a tooltip with that region's **In** and **Out** prices.",
    )
    expect(pricing).toContain(
      "When an offering is unavailable in the selected inference region, **Not available in `<Region>`** appears in place of its price.",
    )

    const requestRoutingStart = page.indexOf("#### Request routing")
    const requestRoutingEnd = page.indexOf("\n### ", requestRoutingStart)
    expect(requestRoutingStart).toBeGreaterThanOrEqual(0)
    expect(requestRoutingEnd).toBeGreaterThan(requestRoutingStart)
    const requestRouting = page.slice(requestRoutingStart, requestRoutingEnd)

    expect(requestRouting).toContain(
      "Requests for a model that is unavailable in the selected inference region fail with an error.",
    )
  })

  it("documents that privacy values reflect only enabled models and exclude BYOK-only routes", () => {
    const page = read()

    const modelsStart = page.indexOf("### Models Tab")
    const providersStart = page.indexOf("### Providers Tab")
    expect(modelsStart).toBeGreaterThanOrEqual(0)
    expect(providersStart).toBeGreaterThan(modelsStart)
    const autoStart = page.indexOf("\n### Auto routing tab", providersStart)
    expect(autoStart).toBeGreaterThan(providersStart)
    const models = page.slice(modelsStart, providersStart)
    const providers = page.slice(providersStart, autoStart)

    expect(models).toContain(
      "The **No training** and **ZDR** values shown for a model cover only its enabled providers and exclude BYOK-only providers and offerings.",
    )
    expect(providers).toContain(
      "The **No training** and **ZDR** values shown for a provider cover only that provider's enabled models. When none of a provider's models are enabled, no protection is reported.",
    )
  })
})
