import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { withEnv } from "../../core/test/fixture/env"
import { GatewayIdentity } from "../src/gateway/identity"

test("concurrent first requests share one machine ID", async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), "gateway-identity-"))
  const identity = GatewayIdentity.make(data, data)
  const ids = await Effect.runPromise(
    withEnv({ KILO_MACHINE_ID: undefined }, () =>
      Effect.all(Array.from({ length: 8 }, () => identity.machineID), { concurrency: "unbounded" }),
    ),
  )
  expect(new Set(ids).size).toBe(1)
  expect(ids[0]).toBe((await Bun.file(path.join(data, "telemetry-id")).text()).trim())
})

test("KILO_MACHINE_ID wins over the persisted machine ID", async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), "gateway-identity-"))
  const identity = GatewayIdentity.make(data, data)
  await Effect.runPromise(withEnv({ KILO_MACHINE_ID: undefined }, () => identity.machineID))
  expect(await Effect.runPromise(withEnv({ KILO_MACHINE_ID: " machine_fixture " }, () => identity.machineID))).toBe(
    "machine_fixture",
  )
})
