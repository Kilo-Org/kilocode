import { expect, test } from "bun:test"
import { Effect } from "effect"
import { call, UsageError } from "../src/auto/shared"
import { KiloBinary } from "../src/binary"

test("signed-out auto router calls point to the current CLI's login command", async () => {
  const request = call(() => Promise.reject({ type: "unauthorized" }))
  const error = await Effect.runPromise(Effect.flip(request))
  expect(error).toBeInstanceOf(UsageError)
  expect(error.message).toContain(`\`${KiloBinary} account login\``)
})
