import { expect, spyOn, test } from "bun:test"
import { mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serveAccount } from "../../src/kilocode/account/serve"
import { invalidateCatalog, readCatalog } from "../../src/kilocode/provider/uts-gateway"

const linux = process.platform === "linux" ? test : test.skip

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

test("a transient Gateway 503 or timeout keeps the last valid models and a later refresh replaces them", async () => {
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const realNow = Date.now
  let now = realNow()
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  let fault: "503" | "timeout" | undefined
  let model = wireModel
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () => {
    if (fault === "timeout") throw new DOMException("The operation timed out.", "TimeoutError")
    return fault === "503" ? new Response(null, { status: 503 }) : Response.json({ data: [model] })
  })
  try {
    const original = await readCatalog()
    if (original?.status !== "managed") throw new Error("Missing managed catalog")
    fault = "503"
    now += 60_001
    const stale = await readCatalog()
    expect(stale?.status === "managed" && stale.models).toEqual(original.models)
    expect(gateway).toHaveBeenCalledTimes(2)

    fault = "timeout"
    now += 30_001
    const timedOut = await readCatalog()
    expect(timedOut?.status === "managed" && timedOut.models).toEqual(original.models)
    expect(gateway).toHaveBeenCalledTimes(3)

    // The stale catalog is retried well before the normal refresh interval.
    fault = undefined
    model = { ...wireModel, name: "Recovered" }
    now += 30_001
    const recovered = await readCatalog()
    expect(gateway).toHaveBeenCalledTimes(4)
    expect(recovered?.status === "managed" && recovered.models[wireModel.id]?.name).toBe("Recovered")
  } finally {
    read.mockResolvedValue({ state: { state: "signed_out" } })
    await readCatalog()
    clock.mockRestore()
    gateway.mockRestore()
    read.mockRestore()
  }
})

linux("a restarted process serves its private catalog snapshot through a Gateway outage", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-catalog-snapshot-"))
  const prior = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = root
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const identity = spyOn(serveAccount, "identity").mockReturnValue({ subject: "fixture-subject", organization: null })
  let failing = false
  // Kilo runtime fields beyond the shared catalog schema must survive the snapshot.
  const rich = { ...wireModel, description: "Fixture description", hasUserByokAvailable: true }
  const gateway = spyOn(serveAccount, "gateway").mockImplementation(async () =>
    failing ? new Response(null, { status: 503 }) : Response.json({ data: [rich] }),
  )
  try {
    const original = await readCatalog()
    if (original?.status !== "managed") throw new Error("Missing managed catalog")
    const dir = join(root, "kilo-uts", "catalog")
    const [file] = await readdir(dir)
    if (!file) throw new Error("Missing catalog snapshot")
    expect((await stat(join(dir, file))).mode & 0o777).toBe(0o600)

    // A restart forgets the in-memory catalog; the snapshot still belongs to the same account and organization.
    invalidateCatalog()
    failing = true
    const restored = await readCatalog()
    expect(restored?.status === "managed" && restored.models).toEqual(JSON.parse(JSON.stringify(original.models)))
    expect(restored?.status === "managed" && restored.models[wireModel.id]).toMatchObject({
      options: { description: "Fixture description" },
      hasUserByokAvailable: true,
    })

    // Another organization of the same account never receives this snapshot.
    invalidateCatalog()
    identity.mockReturnValue({ subject: "fixture-subject", organization: crypto.randomUUID() })
    expect((await readCatalog())?.status).toBe("unavailable")
  } finally {
    read.mockResolvedValue({ state: { state: "signed_out" } })
    await readCatalog()
    gateway.mockRestore()
    identity.mockRestore()
    read.mockRestore()
    if (prior === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prior
    await rm(root, { recursive: true, force: true })
  }
})

test("reload rejects an older catalog response and keeps an authoritative empty result", async () => {
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state,
    profile: { email: "fixture@example.invalid", name: null },
  })
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  const gateway = spyOn(serveAccount, "gateway")
    .mockImplementationOnce(() => {
      started.resolve()
      return response.promise
    })
    .mockResolvedValue(Response.json({ data: [] }))
  try {
    const prior = readCatalog()
    await started.promise
    invalidateCatalog()
    const empty = await readCatalog()
    expect(empty).toEqual({ status: "managed", stamp: state.version, models: {} })
    response.resolve(Response.json({ data: [wireModel] }))
    expect(await prior).toBeUndefined()
    expect(await readCatalog()).toBe(empty)
    expect(gateway).toHaveBeenCalledTimes(2)
  } finally {
    response.resolve(Response.json({ data: [] }))
    invalidateCatalog()
    gateway.mockRestore()
    read.mockRestore()
  }
})
