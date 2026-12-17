import { expect, test } from "bun:test"
import { managedKiloMethods } from "../../src/provider/auth"

test("managed sign-in offers a Kilo oauth method without a legacy auth plugin", () => {
  expect(managedKiloMethods({})).toEqual({ kilo: [{ type: "oauth", label: "Kilo account" }] })
})
