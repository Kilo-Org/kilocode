import { SessionHost } from "@/kilocode/session-hosting"
import { Effect } from "effect"
import { expect } from "bun:test"
import { testEffect } from "../../lib/effect"
import { testAccount } from "./hosted-account-fixture"

let token: string | undefined = "fixture-hosted-token"
const it = testEffect(SessionHost.layer({ account: () => testAccount(token)() }))

it.effect("provides the registry with kilo-cloud as the authenticated default", () =>
  Effect.gen(function* () {
    const host = yield* SessionHost.Service
    expect(host.registry.providers.map((provider) => String(provider.id))).toEqual(["kilo-cloud"])
    expect(String((yield* host.default)?.id)).toBe("kilo-cloud")
  }),
)

it.effect("exposes no default and an actionable provider state when signed out", () =>
  Effect.gen(function* () {
    token = undefined
    const host = yield* SessionHost.Service
    expect(yield* host.default).toBeUndefined()
    const provider = host.registry.providers[0]!
    expect(yield* provider.availability).toMatchObject({ state: "unavailable", reason: "signed_out" })
    yield* Effect.sync(() => {
      token = "fixture-hosted-token"
    })
  }),
)
