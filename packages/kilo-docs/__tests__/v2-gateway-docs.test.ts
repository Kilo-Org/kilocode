import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const readPage = (relative: string) => fs.readFileSync(path.join(root, relative), "utf8")

describe("v2 gateway documentation", () => {
  const overview = readPage("pages/v2/index.md")
  const whatsChanged = readPage("pages/v2/whats-changed.md")

  it("documents signed-out access to the anonymous free-model catalog in the overview", () => {
    expect(overview).toContain(
      "Signed-out users without organization restrictions receive the anonymous Kilo Gateway catalog, which includes free models such as `kilo-auto/free`.",
    )
    expect(overview).toContain("Signing in is required for paid models and account-restricted access")
    expect(overview).toContain("organizations that restrict access still require sign-in")
    expect(overview).not.toContain("Kilo Gateway models appear once you are signed in")
  })

  it("documents signed-out access to the anonymous free-model catalog in the migration guide", () => {
    expect(whatsChanged).toContain(
      "Signed-out users without organization restrictions still receive the anonymous Kilo Gateway catalog with free models such as `kilo-auto/free`",
    )
    expect(whatsChanged).toContain("signing in is required for paid and account- or organization-restricted models")
    expect(whatsChanged).toContain("choose **Reconnect to Kilo** and confirm the account if prompted")
    expect(whatsChanged).not.toContain("Kilo Gateway models are not listed while signed out")
  })
})
