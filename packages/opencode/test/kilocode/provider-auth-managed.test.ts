import { expect, test } from "bun:test"
import { managedKiloMethods, Method } from "../../src/provider/auth"

test("managed sign-in offers a Kilo oauth method without a legacy auth plugin", () => {
  expect(managedKiloMethods({}, true)).toEqual({ kilo: [{ type: "oauth", label: "Kilo account" }] })
})

test("an existing Kilo auth method is never replaced", () => {
  const existing = { kilo: [new Method({ type: "api", label: "API key" })] }
  expect(managedKiloMethods(existing, true)).toBe(existing)
})
