import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const semanticSearchPage = fs.readFileSync(
  path.join(root, "pages/automate/tools/semantic-search.md"),
  "utf8",
)

function kiloProviderRow() {
  const row = semanticSearchPage
    .split("\n")
    .find((line) => line.startsWith("| **Kilo** | `kilo` |"))

  expect(row).toBeDefined()

  return row ?? ""
}

describe("semantic_search embedding provider documentation", () => {
  it("describes Kilo-hosted embeddings as using managed Kilo account sign-in", () => {
    const row = kiloProviderRow()

    expect(row).toContain("Kilo account sign-in")
    expect(row).toContain("No provider-specific fields are prompted")
    expect(row).toContain("`indexing.kilo` config overrides are not used")
  })

  it("does not claim Kilo-hosted embeddings are configured with an API key", () => {
    const row = kiloProviderRow()

    expect(row).not.toMatch(/API key/i)
  })
})
