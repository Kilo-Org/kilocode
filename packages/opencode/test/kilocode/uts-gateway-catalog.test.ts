import { expect, spyOn, test } from "bun:test"
import { serveAccount } from "../../src/kilocode/account/serve"
import { readCatalog } from "../../src/kilocode/provider/uts-gateway"

const state = { state: "signed_in", version: "fixture-version", displayName: "Fixture" } as const
const wireModel = {
  id: "fixture/model",
  name: "Fixture",
  context_length: 100_000,
  max_completion_tokens: 4096,
  supported_parameters: ["tools"],
}

test("keeps the same model inventory when a managed Gateway catalog refresh is unchanged", async () => {
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  let model = wireModel
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () => Response.json({ data: [model] }))
  try {
    const original = await readCatalog()
    expect(original?.status).toBe("managed")
    now += 60_001
    const same = await readCatalog()
    expect(gateway).toHaveBeenCalledTimes(2)
    expect(same?.status === "managed" && original?.status === "managed" && same.models === original.models).toBe(true)
    now += 60_001
    model = { ...wireModel, name: "Changed" }
    const changed = await readCatalog()
    expect(changed?.status === "managed" && changed.models[wireModel.id]?.name).toBe("Changed")
  } finally {
    read.mockResolvedValue({ state: { state: "signed_out" } })
    await readCatalog()
    clock.mockRestore()
    gateway.mockRestore()
    read.mockRestore()
  }
})
