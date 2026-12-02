import { expect, test, vi } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  selectsManagedKiloAccount,
  setManagedKiloAccountGrantProbe,
  usesManagedKiloAccount,
} from "@opencode-ai/core/kilocode/managed-account-mode"
import { installManagedKiloAccountGrantProbe } from "../../src/kilocode/account/grant"
import { seedManagedAccount } from "../fixture/uts-store"

const managed = { KILO_CLI_TOKEN_ISSUER: "uts", KILO_CLI_MANAGED_ACCOUNT_WIRE: "1" }

test("the target pair selects the managed surface while the legacy credential stays usable", () => {
  try {
    setManagedKiloAccountGrantProbe(() => false)
    expect(selectsManagedKiloAccount(managed)).toBe(true)
    expect(usesManagedKiloAccount(managed)).toBe(false)
    expect(usesManagedKiloAccount({ KILO_CLI_TOKEN_ISSUER: "uts" })).toBe(false)
    setManagedKiloAccountGrantProbe(() => true)
    expect(usesManagedKiloAccount(managed)).toBe(true)
  } finally {
    setManagedKiloAccountGrantProbe(undefined)
  }
})

test("the installed probe follows the account store", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-managed-grant-"))
  const previousData = process.env.XDG_DATA_HOME
  const previousEnvironment = process.env.KILO_CLI_UTS_ENVIRONMENT
  process.env.XDG_DATA_HOME = join(root, "data")
  process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
  vi.useFakeTimers()
  try {
    installManagedKiloAccountGrantProbe()
    expect(usesManagedKiloAccount(managed)).toBe(false)
    await seedManagedAccount(root, "development")
    vi.advanceTimersByTime(1_100)
    expect(usesManagedKiloAccount(managed)).toBe(true)
  } finally {
    vi.useRealTimers()
    setManagedKiloAccountGrantProbe(undefined)
    if (previousData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = previousData
    if (previousEnvironment === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
    else process.env.KILO_CLI_UTS_ENVIRONMENT = previousEnvironment
    await rm(root, { recursive: true, force: true })
  }
})
