import { expect, test } from "bun:test"
import { dict } from "@kilocode/kilo-i18n/en"
import { executable } from "../fixtures/chromium"
import { mountInline, withWebview } from "./fixture"

test.skipIf(!executable)(
  "model preview replaces Gateway prices with a billing note for BYOK and notes that Gateway charges vary",
  () =>
    withWebview("model-preview", 400, async (page, files) => {
      await mountInline(page, files)
      const note = dict["model.preview.priceDisclaimer"]
      for (const [id, priced, noted] of [
        ["gateway", true, true],
        ["byok", false, false],
        ["free", false, false],
        ["direct", true, false],
      ] as const) {
        const text = await page.getByTestId(id).innerText()
        expect(text.includes("$0.25/1M"), id).toBe(priced)
        expect(text.includes("Est. Average Cost"), id).toBe(priced)
        expect(text.includes(note), id).toBe(noted)
        expect(text.includes(dict["model.preview.byokBilling"]), id).toBe(id === "byok")
        expect(text, id).toContain("Context")
      }
    }),
  40_000,
)
