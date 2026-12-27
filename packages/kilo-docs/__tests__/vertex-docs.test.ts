import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const vertexPage = fs.readFileSync(path.join(root, "pages/ai-providers/vertex.md"), "utf8")

function anthropicSection() {
  const start = vertexPage.indexOf("## Vertex (Anthropic)")
  const end = vertexPage.indexOf("\n## Tips and Notes", start)

  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)

  return vertexPage.slice(start, end)
}

describe("Vertex VS Code provider setup documentation", () => {
  it("directs users through the provider catalog to Vertex", () => {
    expect(vertexPage).toContain(
      "2. Select **Show more providers**, then find **Vertex** and select **Connect**.",
    )
    expect(vertexPage).not.toContain("Find **Google Vertex AI** and select **Connect**.")
  })
})

describe("Vertex (Anthropic) provider documentation", () => {
  it("documents the separate provider ID and model prefix", () => {
    const section = anthropicSection()

    expect(section).toContain("google-vertex-anthropic")
    expect(section).toContain('"provider": {\n    "google-vertex-anthropic"')
    expect(section).toContain('"model": "google-vertex-anthropic/claude-sonnet-4-6@default"')
  })

  it("documents the project environment variable precedence", () => {
    const section = anthropicSection()

    expect(section).toContain(
      "`options.project` overrides `GOOGLE_CLOUD_PROJECT`, then `GCP_PROJECT`, then `GCLOUD_PROJECT`.",
    )
    expect(section).toContain("it does not read `GOOGLE_VERTEX_PROJECT`")
  })

  it("documents the location environment variable precedence and default", () => {
    const section = anthropicSection()

    expect(section).toContain("`options.location` overrides `GOOGLE_CLOUD_LOCATION`, then `VERTEX_LOCATION`.")
    expect(section).toContain("it does not read `GOOGLE_VERTEX_LOCATION`")
    expect(section).toContain("**Default location:** `global` instead of `us-central1`.")
  })
})
