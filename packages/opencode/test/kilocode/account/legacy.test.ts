import { afterAll, beforeEach, expect, mock, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "kilo-legacy-"))
const data = join(root, "data")
const auth = join(data, "kilo", "auth.json")
const old = join(root, ".kilocode", "cli", "config.json")

process.env.HOME = root
mock.module("@opencode-ai/core/global", () => ({ Global: { Path: { data } } }))
// The module must load after the mocked store location, so a static import cannot be used here.
const { legacyKiloPresent, removeLegacyKiloAuth } = await import("../../../src/kilocode/account/legacy")

function seedAuth(value: object, mode = 0o600) {
  mkdirSync(join(data, "kilo"), { recursive: true })
  writeFileSync(auth, JSON.stringify(value), { mode })
  chmodSync(auth, mode)
}

function seedOld(token: string) {
  mkdirSync(join(root, ".kilocode", "cli"), { recursive: true })
  writeFileSync(old, JSON.stringify({ providers: [{ id: "synthetic", kilocodeToken: token }] }), { mode: 0o600 })
}

function oldToken(): unknown {
  return JSON.parse(readFileSync(old, "utf8")).providers[0].kilocodeToken
}

beforeEach(() => {
  rmSync(data, { recursive: true, force: true })
  rmSync(join(root, ".kilocode"), { recursive: true, force: true })
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

test("retires the old CLI config token when auth.json is absent", () => {
  seedOld("synthetic-old-config-token")
  expect(legacyKiloPresent()).toBe(true)
  expect(removeLegacyKiloAuth()).toBe(true)
  expect(oldToken()).toBeUndefined()
  expect(legacyKiloPresent()).toBe(false)
})

test("retires both legacy sources", () => {
  seedAuth({ kilo: { type: "api", key: "synthetic-auth-token" } })
  seedOld("synthetic-old-config-token")
  expect(removeLegacyKiloAuth()).toBe(true)
  expect(Object.hasOwn(JSON.parse(readFileSync(auth, "utf8")), "kilo")).toBe(false)
  expect(oldToken()).toBeUndefined()
  expect(legacyKiloPresent()).toBe(false)
})

test("an unwritable auth file is reported without blocking the config token retirement", () => {
  if (process.getuid?.() === 0) return
  seedAuth({ kilo: { type: "api", key: "synthetic-auth-token" } }, 0o400)
  seedOld("synthetic-old-config-token")
  // The two sources are independent: the report names the failed write, but the other source still retires.
  expect(removeLegacyKiloAuth()).toBe(false)
  expect(Object.hasOwn(JSON.parse(readFileSync(auth, "utf8")), "kilo")).toBe(true)
  expect(oldToken()).toBeUndefined()
})

test("an unwritable old CLI config is reported and left for a retry", () => {
  if (process.getuid?.() === 0) return
  seedOld("synthetic-old-config-token")
  chmodSync(old, 0o400)
  expect(removeLegacyKiloAuth()).toBe(false)
  expect(existsSync(old)).toBe(true)
  expect(oldToken()).toBe("synthetic-old-config-token")
  expect(legacyKiloPresent()).toBe(true)
})
