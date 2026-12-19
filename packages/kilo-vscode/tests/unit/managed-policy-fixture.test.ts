import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startManagedPolicyFixture } from "../managed-policy-e2e/fixture"

describe("managed policy fixture", () => {
  it("counts chat completion attempts before bearer authentication", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const fixture = startManagedPolicyFixture({ home: join(root, "home"), workspace: join(root, "workspace") })
    try {
      const response = await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: "Bearer invalid", "content-type": "application/json" },
        body: JSON.stringify({ messages: [] }),
      })
      expect(response.status).toBe(401)
      expect(fixture.modelRequests()).toBe(1)
    } finally {
      fixture.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
