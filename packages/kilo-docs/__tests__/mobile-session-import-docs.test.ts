import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const mobile = fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/mobile.md"), "utf8")

describe("mobile session import documentation", () => {
  it("documents the connected CLI account and organization restrictions", () => {
    expect(mobile).toContain(
      "The connected CLI must be signed in to the Kilo account that owns the source session.",
    )
    expect(mobile).toContain("signed out or signed in to another account, the import fails with an access error")
    expect(mobile).toContain(
      "A connected CLI imports personal sessions only. Organization sessions cannot be cloned to a connected CLI",
    )
  })

  it("documents the Cloud Agent account scope", () => {
    expect(mobile).toContain(
      "Cloning to a Cloud Agent keeps the source session's account scope.",
    )
    expect(mobile).toContain(
      "A personal session clones to your personal account even when an organization is selected",
    )
    expect(mobile).toContain("an organization session clones only within its source organization")
  })

  it("documents that Fork from here reuses the Continue restrictions", () => {
    expect(mobile).toContain(
      "Forking follows the same account and organization restrictions as Continue.",
    )
  })
})
