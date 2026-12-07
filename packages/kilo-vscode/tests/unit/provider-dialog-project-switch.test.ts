import { describe, it } from "bun:test"
import { fixture } from "../fixtures/run"

describe("provider settings across project and policy changes", () => {
  it("closes stale provider dialogs and only offers local connections while unrestricted", async () => {
    await fixture("provider-dialog-project-switch")
  })
})
