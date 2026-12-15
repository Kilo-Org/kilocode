import { expect, mock, test } from "bun:test"
import { macKeychain, removeMatches, verifyGenerated, type MacKeychain } from "../../../../src/kilocode/account/custody/macos"

function fake(extractable = false, der = Uint8Array.of(0x30, 7, 2, 2, 0, 0x80, 2, 1, 1)) {
  const key = Symbol("SecKeyRef")
  const point = Uint8Array.of(4, ...new Uint8Array(32).fill(1), ...new Uint8Array(32).fill(2))
  const api = {
    create: mock((_name: string, _extractable: false, verify: (key: symbol) => void) => verify(key)),
    withKey<T>(_name: string, run: (ref: symbol) => T) {
      return run(key)
    },
    nonExportable: mock(() => !extractable),
    publicPoint: mock(() => point),
    signature: mock(() => der),
    deleteKey: mock(() => {}),
    readRefresh: mock(() => undefined),
    writeRefresh: mock(() => {}),
    deleteRefresh: mock(() => {}),
  } satisfies MacKeychain<symbol>
  return { api, key, backend: macKeychain<symbol>(api) }
}

test("macOS requests a non-exportable key and signs ES256 through its native reference", () => {
  const { api, key, backend } = fake()
  backend.generate("device")
  expect(api.create).toHaveBeenCalledWith("device", false, expect.any(Function))
  const pub = backend.publicJwk("device")
  expect(pub).toEqual({
    crv: "P-256",
    kty: "EC",
    x: Buffer.alloc(32, 1).toString("base64url"),
    y: Buffer.alloc(32, 2).toString("base64url"),
  })
  const input = Uint8Array.of(12)
  const raw = new Uint8Array(64)
  raw[31] = 0x80
  raw[63] = 1
  expect(backend.sign("device", input)).toEqual(raw)
  expect(api.signature).toHaveBeenCalledWith(key, input)
  backend.deleteKey("device")
  expect(api.deleteKey).toHaveBeenCalledWith("device")
  expect(api.writeRefresh).not.toHaveBeenCalled()
  expect(api.deleteRefresh).not.toHaveBeenCalled()
})

test("macOS cannot use an extractable device key or return a malformed ES256 signature", () => {
  const { api, backend } = fake(true)
  expect(() => backend.generate("device")).toThrow("not marked non-exportable")
  expect(() => backend.publicJwk("device")).toThrow("not marked non-exportable")
  expect(() => backend.sign("device", new Uint8Array())).toThrow("not marked non-exportable")
  expect(api.publicPoint).not.toHaveBeenCalled()
  expect(api.signature).not.toHaveBeenCalled()
  for (const der of [
    Uint8Array.of(0x30, 6, 2, 1, 0x80, 2, 1, 1),
    Uint8Array.of(0x30, 7, 2, 2, 0, 1, 2, 1, 1),
    Uint8Array.of(0x30, 7, 2, 1, 1, 2, 1, 1, 0),
  ]) {
    expect(() => fake(false, der).backend.sign("device", new Uint8Array())).toThrow("invalid ES256 signature")
  }
})

test("macOS deletion exhausts duplicate matches and never treats a vault error as absence", () => {
  const results = [0, 0, -25300]
  const remove = mock(() => results.shift() ?? -25291)
  removeMatches(remove, "delete")
  expect(remove).toHaveBeenCalledTimes(3)
  expect(() => removeMatches(() => -25291, "delete")).toThrow("OSStatus -25291")
})

test("failed macOS verification deletes only this attempt's pair and allows recreating the reference", () => {
  const index = new Map<symbol, string>()
  const other = Symbol("unrelated item")
  index.set(other, "same tag")
  function create(verify: () => void) {
    const pair = [Symbol("private"), Symbol("public")]
    for (const key of pair) index.set(key, "same tag")
    verifyGenerated(pair, verify, (key) => { index.delete(key) })
    return pair
  }
  expect(() => create(() => { throw new Error("reopen failed") })).toThrow("reopen failed")
  expect([...index.keys()]).toEqual([other])
  const pair = create(() => {})
  expect([...index.keys()]).toEqual([other, ...pair])
})
