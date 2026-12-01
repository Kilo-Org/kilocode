import { expect, test } from "bun:test"
import { createPublicKey, randomUUID, verify } from "node:crypto"
import { custody, nativeCustody } from "../../../../src/kilocode/account/custody"
import { publicJwk } from "../../../../src/kilocode/account/custody/types"

const token = "kilo_rt_" + "A".repeat(65)

test("native custody scopes key references separately from token handles", () => {
  const calls: string[] = []
  const { keys, vault } = custody("development", {
    generate: (name) => { calls.push("generate " + name) },
    publicJwk: (name) => { calls.push("public " + name); return publicJwk(new Uint8Array(64)) },
    sign: (name) => { calls.push("sign " + name); return new Uint8Array(64) },
    deleteKey: (name) => { calls.push("delete " + name) },
    readRefresh: (name) => { calls.push("read " + name); return token },
    writeRefresh: (name, value) => { calls.push("write " + name); expect(value === token).toBe(true) },
    deleteRefresh: (name) => { calls.push("delete " + name) },
  })
  const ref = keys.reserve()
  expect(Object.keys(ref).sort()).toEqual(["id", "kind"])
  expect(ref.kind).toBe("native")
  expect(() => keys.generate({ kind: "native", id: "invalid" })).toThrow("Invalid Kilo custody reference")
  expect(() => vault.write(ref.id, JSON.stringify({ refresh: token }))).toThrow("Invalid Kilo refresh token")
  expect(calls).toEqual([])
  keys.generate(ref)
  keys.publicJwk(ref)
  keys.sign(ref, Uint8Array.of(0))
  keys.delete(ref)
  vault.write(ref.id, token)
  expect(vault.read(ref.id) === token).toBe(true)
  vault.delete(ref.id)
  const key = "ai.kilo.cli.uts.development.device." + ref.id
  const refresh = "ai.kilo.cli.uts.development.refresh." + ref.id
  expect(calls).toEqual([
    "generate " + key, "public " + key, "sign " + key, "delete " + key,
    "write " + refresh, "read " + refresh, "delete " + refresh,
  ])
})

test.if(process.platform === "linux")("native custody never falls back on Linux", async () => {
  await expect(nativeCustody("development")).rejects.toThrow("requires macOS Keychain or Windows")
})

test.if(process.env.KILO_NATIVE_CUSTODY_PROOF === "1")("native key and credential survive reopening and are deleted", async () => {
  const created = await nativeCustody("development")
  const ref = created.keys.reserve()
  const handle = randomUUID()
  try {
    created.keys.generate(ref)
    created.vault.write(handle, token)
    expect(() => created.keys.generate(ref)).toThrow()
    expect(() => created.vault.write(handle, token)).toThrow()

    const reopened = await nativeCustody("development")
    expect(reopened.vault.read(handle) === token).toBe(true)
    const jwk = reopened.keys.publicJwk(ref)
    expect(Object.keys(jwk).sort()).toEqual(["crv", "kty", "x", "y"])
    const pub = createPublicKey({ key: jwk, format: "jwk" })
    const message = Buffer.from("Kilo isolated native ES256 fixture")
    const signature = reopened.keys.sign(ref, message)
    expect(signature.length).toBe(64)
    expect(verify("sha256", message, { key: pub, dsaEncoding: "ieee-p1363" }, signature)).toBe(true)
    expect(verify("sha256", Buffer.from("changed"), { key: pub, dsaEncoding: "ieee-p1363" }, signature)).toBe(false)

    reopened.keys.delete(ref)
    expect(() => reopened.keys.publicJwk(ref)).toThrow()
    expect(() => reopened.keys.sign(ref, message)).toThrow()
    expect(reopened.vault.read(handle) === token).toBe(true)
    reopened.vault.delete(handle)
    expect(reopened.vault.read(handle)).toBeUndefined()
    reopened.keys.generate(ref) // A second generation would fail if a named key half survived deletion.
  } finally {
    try {
      created.keys.delete(ref)
    } finally {
      created.vault.delete(handle)
    }
  }
})
