import { expect, test } from "bun:test"
import { createHash, randomUUID } from "node:crypto"
import { join } from "node:path"
import { custody, nativeCustody } from "../../../../src/kilocode/account/custody"
import { publicJwk } from "../../../../src/kilocode/account/custody/types"
import { hasStableCliSignature, macBackend, macKeychain, openMacKeychain } from "../../../../src/kilocode/account/custody/macos"
import { proofCustody, tokens } from "./process"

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

const proof = process.env.KILO_NATIVE_CUSTODY_PROOF === "1"

async function start(action: string, id: string, handle: string) {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", join(import.meta.dir, "process.ts"), action, id, handle],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
    signal: AbortSignal.timeout(10_000),
  })
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  let ready = ""
  while (!ready.includes("\n")) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error("Native custody fixture exited before ready (" + await child.exited + ")")
    ready += decoder.decode(chunk.value, { stream: true })
  }
  reader.releaseLock()
  expect(ready.trim()).toBe("ready")
  return (input = "go") => {
    child.stdin.write(input)
    child.stdin.end()
    return child.exited
  }
}

test.if(proof)("native custody serializes two processes and reopens and deletes OS objects", async () => {
  const arch = process.env.KILO_NATIVE_EXPECT_ARCH
  if (arch && process.arch !== arch) throw new Error("Native custody proof is running on the wrong architecture")
  const { keys, vault } = await proofCustody()
  const ref = keys.reserve()
  const handle = randomUUID()
  try {
    const generators = await Promise.all([start("generate", ref.id, handle), start("generate", ref.id, handle)])
    expect((await Promise.all(generators.map((run) => run()))).sort()).toEqual([0, 2])
    const digest = createHash("sha256").update(JSON.stringify(keys.publicJwk(ref))).digest("hex")
    const writers = await Promise.all([start("write-a", ref.id, handle), start("write-b", ref.id, handle)])
    const results = await Promise.all(writers.map((run) => run()))
    const winner = results.indexOf(0)
    expect([...results].sort()).toEqual([0, 2])
    if (process.platform === "darwin") {
      const decoy = process.env.KILO_NATIVE_CUSTODY_DECOY
      if (!decoy) throw new Error("Missing proof Keychain to switch the default to")
      const changed = Bun.spawnSync(["/usr/bin/security", "default-keychain", "-d", "user", "-s", decoy])
      expect(changed.exitCode).toBe(0)
    }
    expect(await (await start("reopen", ref.id, handle))(winner + ":" + digest)).toBe(0)
    keys.delete(ref)
    expect(vault.read(handle) === tokens[winner]).toBe(true)
    vault.delete(handle)
    expect(await (await start("gone", ref.id, handle))()).toBe(0)
    keys.generate(ref) // Reusing the test reference proves neither key half survived deletion.
  } finally {
    try {
      keys.delete(ref)
    } finally {
      vault.delete(handle)
    }
  }
})

test.if(proof && process.platform === "darwin")("macOS rolls back a real pair if verification fails", async () => {
  const { keys } = await proofCustody()
  const path = process.env.KILO_NATIVE_CUSTODY_KEYCHAIN
  if (!path) throw new Error("Missing disposable proof Keychain")
  const broken = custody("development", macKeychain({ ...openMacKeychain(path), nonExportable: () => false }))
  const ref = keys.reserve()
  try {
    expect(() => broken.keys.generate(ref)).toThrow("not marked non-exportable")
    keys.generate(ref)
    expect(keys.publicJwk(ref).crv).toBe("P-256")
    const absent = custody("development", macBackend(path + ".missing"))
    expect(() => absent.keys.delete(ref)).toThrow("Keychain is missing or unsafe")
    expect(() => absent.vault.delete(randomUUID())).toThrow("Keychain is missing or unsafe")
  } finally {
    keys.delete(ref)
  }
})

test.if(proof && process.platform === "darwin")("macOS refuses tokens with a UTF-8 BOM in the real Keychain", () => {
  const path = process.env.KILO_NATIVE_CUSTODY_KEYCHAIN
  if (!path) throw new Error("Missing disposable proof Keychain")
  const backend = macBackend(path)
  const handle = randomUUID()
  const name = "ai.kilo.cli.uts.development.refresh." + handle
  backend.writeRefresh(name, "\uFEFF" + token)
  try {
    expect(() => custody("development", backend).vault.read(handle)).toThrow("Invalid Kilo refresh token in native vault")
  } finally {
    backend.deleteRefresh(name)
  }
})

test.if(proof && process.platform === "darwin")("a non-Kilo macOS binary does not satisfy the release signature requirement", () => {
  expect(hasStableCliSignature()).toBe(false)
})
