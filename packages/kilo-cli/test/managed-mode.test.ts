import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withAccountStore } from "../src/account/store"
import { managedAccount, selectsManagedAccount } from "../src/managed-mode"

const pair = { KILO_CLI_TOKEN_ISSUER: "uts", KILO_CLI_MANAGED_ACCOUNT_WIRE: "1" } as const

function memoryKeyring() {
  return () => ({
    read: async () => undefined,
    write: async () => undefined,
    clear: async () => true,
  })
}

test("the target pair selects the managed surface without a managed account", () => {
  expect(selectsManagedAccount(pair)).toBe(true)
  expect(managedAccount({ ...pair, XDG_DATA_HOME: join(tmpdir(), "kilo-no-account") })).toBe(false)
  expect(managedAccount({ KILO_CLI_TOKEN_ISSUER: "uts" })).toBe(false)
})

test("a published managed account record selects the managed account mode", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-managed-mode-"))
  try {
    const dir = join(root, "kilo-uts")
    await withAccountStore(dir, "development", (store) => store.write({ phase: "enrolling", key: "fixture-key" }), memoryKeyring())
    expect(
      managedAccount({ ...pair, XDG_DATA_HOME: root, KILO_CLI_UTS_ENVIRONMENT: "development" }),
    ).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
