import { expect, test } from "bun:test"
import { Effect } from "effect"
import { KiloGatewayAccounts } from "../src/gateway/accounts"

// The registry is process-global, so every test owns a directory no other test can see.
const directory = () => `/tmp/kilo-accounts-${crypto.randomUUID()}`

interface TestAccount {
  readonly token: string
  readonly server: string
  readonly baseURL: string
  readonly organizationID: string | null
}

const info = (organizationID: string | null = "org-1"): TestAccount => ({
  token: "static-token",
  server: "https://api.kilo.ai",
  baseURL: "https://api.kilo.ai",
  organizationID,
})

test("an unregistered Location is starting, a registered one with no account is signed_out", async () => {
  const dir = directory()
  expect(KiloGatewayAccounts.registered(dir)).toBe(false)
  expect(await Effect.runPromise(KiloGatewayAccounts.read(dir))).toEqual({ state: "starting" })
  expect(await Effect.runPromise(KiloGatewayAccounts.mint(dir))).toBeUndefined()
  expect(KiloGatewayAccounts.get(dir)).toBeUndefined()

  const unregister = KiloGatewayAccounts.register(dir, {
    read: () => Effect.succeed(undefined),
    mint: () => Effect.succeed(undefined),
  })
  expect(KiloGatewayAccounts.registered(dir)).toBe(true)
  expect(await Effect.runPromise(KiloGatewayAccounts.read(dir))).toEqual({ state: "signed_out" })

  unregister()
  expect(await Effect.runPromise(KiloGatewayAccounts.read(dir))).toEqual({ state: "starting" })
})

test("an async provider reads its identity and demand-mints a bearer per call", async () => {
  const dir = directory()
  const purposes: KiloGatewayAccounts.Purpose[] = []
  let mints = 0
  const unregister = KiloGatewayAccounts.register(dir, {
    read: () => Effect.promise(async () => KiloGatewayAccounts.identity(info())),
    mint: (purpose) =>
      Effect.promise(async () => {
        purposes.push(purpose)
        return `minted-${++mints}`
      }),
  })

  const found = await Effect.runPromise(KiloGatewayAccounts.read(dir))
  expect(found.state).toBe("signed_in")
  if (found.state !== "signed_in") throw new Error("expected a signed-in account")
  expect(found.account).toMatchObject({ server: "https://api.kilo.ai", organizationID: "org-1" })
  // The identity carries no bearer: the static token survives only as a one-way key.
  expect(found.account.key).not.toContain("static-token")
  expect(mints).toBe(0)

  // The registry caches no mint: every bearer comes from the provider, for the purpose the consumer named.
  expect(await Effect.runPromise(KiloGatewayAccounts.mint(dir, "pages"))).toBe("minted-1")
  expect(await Effect.runPromise(KiloGatewayAccounts.mint(dir, "browser-policy"))).toBe("minted-2")
  expect(purposes).toEqual(["pages", "browser-policy"])

  // `info` composes the legacy account shape from the identity plus a freshly minted bearer.
  expect(await Effect.runPromise(KiloGatewayAccounts.info(dir))).toEqual({
    token: "minted-3",
    server: "https://api.kilo.ai",
    baseURL: "https://api.kilo.ai",
    organizationID: "org-1",
  })
  // A provider that only mints on demand has no synchronous snapshot.
  expect(KiloGatewayAccounts.get(dir)).toBeUndefined()
  unregister()
})

test("changed notifies subscribers as the account signs in, switches organization and signs out", async () => {
  let current: TestAccount | undefined
  const dir = directory()
  const unregister = KiloGatewayAccounts.register(dir, {
    read: () => Effect.sync(() => (current ? KiloGatewayAccounts.identity(current) : undefined)),
    mint: () => Effect.sync(() => current?.token),
  })
  const seen: KiloGatewayAccounts.State[] = []
  const unsubscribe = KiloGatewayAccounts.subscribe(dir, () => {
    seen.push(Effect.runSync(KiloGatewayAccounts.read(dir)))
  })

  expect(await Effect.runPromise(KiloGatewayAccounts.read(dir))).toEqual({ state: "signed_out" })
  current = info("org-1")
  KiloGatewayAccounts.changed(dir)
  current = info("org-2")
  KiloGatewayAccounts.changed(dir)
  current = undefined
  KiloGatewayAccounts.changed(dir)
  // A Location no subscriber listens to notifies nobody.
  KiloGatewayAccounts.changed(directory())

  expect(seen.map((state) => state.state)).toEqual(["signed_in", "signed_in", "signed_out"])
  expect(seen[0]).toMatchObject({ account: { organizationID: "org-1" } })
  expect(seen[1]).toMatchObject({ account: { organizationID: "org-2" } })
  unsubscribe()
  unregister()
})

test("a legacy static reader keeps the synchronous snapshot and adapts to read and mint", async () => {
  const dir = directory()
  const account = info("org-9")
  const unregister = KiloGatewayAccounts.register(dir, () => account)

  expect(KiloGatewayAccounts.get(dir)).toEqual(account)
  expect(await Effect.runPromise(KiloGatewayAccounts.read(dir))).toMatchObject({
    state: "signed_in",
    account: { server: account.server, baseURL: account.baseURL, organizationID: "org-9" },
  })
  expect(await Effect.runPromise(KiloGatewayAccounts.mint(dir, "gateway"))).toBe("static-token")

  // A stale unregister must not remove the provider that replaced it.
  const replacement = KiloGatewayAccounts.register(dir, () => undefined)
  unregister()
  expect(await Effect.runPromise(KiloGatewayAccounts.read(dir))).toEqual({ state: "signed_out" })
  replacement()
})

test("a failing provider reads as no account and mints nothing, never as an error", async () => {
  const dir = directory()
  const unregister = KiloGatewayAccounts.register(dir, {
    read: () => Effect.die(new Error("credential store unavailable")),
    mint: () => Effect.die(new Error("token exchange unavailable")),
  })
  expect(await Effect.runPromise(KiloGatewayAccounts.read(dir))).toEqual({ state: "signed_out" })
  expect(await Effect.runPromise(KiloGatewayAccounts.mint(dir))).toBeUndefined()
  expect(await Effect.runPromise(KiloGatewayAccounts.info(dir))).toBeUndefined()
  unregister()
})

test("info rejects a mid-flight organization or account change instead of returning a mixed tuple", async () => {
  const dir = directory()
  let current = info("org-1")
  // This provider ignores `expected` and flips the selected organization while the mint is in flight: the
  // registry's own before/after identity checks must still keep the new bearer away from the old identity.
  const unregister = KiloGatewayAccounts.register(dir, {
    read: () => Effect.sync(() => KiloGatewayAccounts.identity(current)),
    mint: () =>
      Effect.sync(() => {
        current = info("org-2")
        return "bearer-for-org-2"
      }),
  })
  expect(await Effect.runPromise(KiloGatewayAccounts.info(dir))).toBeUndefined()

  // An identity-bound mint against the organization that is no longer selected mints nothing at all.
  const stale = KiloGatewayAccounts.mint(dir, "gateway", {
    key: KiloGatewayAccounts.identity(current).key,
    organizationID: "org-1",
  })
  expect(await Effect.runPromise(stale)).toBeUndefined()
  unregister()

  // The same holds when the account itself (its identity key) changes mid-mint.
  const dir2 = directory()
  let account: TestAccount = { ...info(null), token: "first-account-token" }
  const unregister2 = KiloGatewayAccounts.register(dir2, {
    read: () => Effect.sync(() => KiloGatewayAccounts.identity(account)),
    mint: () =>
      Effect.sync(() => {
        account = { ...info(null), token: "second-account-token" }
        return "bearer-for-second-account"
      }),
  })
  expect(await Effect.runPromise(KiloGatewayAccounts.info(dir2))).toBeUndefined()
  unregister2()
})

test("an identity-bound mint hands the expected identity to the provider", async () => {
  const dir = directory()
  const seen: (KiloGatewayAccounts.Expected | undefined)[] = []
  const account = info("org-7")
  const unregister = KiloGatewayAccounts.register(dir, {
    read: () => Effect.sync(() => KiloGatewayAccounts.identity(account)),
    mint: (_purpose, expected) =>
      Effect.sync(() => {
        seen.push(expected)
        return expected?.organizationID === "org-7" ? "bound-bearer" : undefined
      }),
  })
  expect(await Effect.runPromise(KiloGatewayAccounts.info(dir, "pages"))).toMatchObject({
    token: "bound-bearer",
    organizationID: "org-7",
  })
  expect(seen).toEqual([{ key: KiloGatewayAccounts.identity(account).key, organizationID: "org-7" }])
  unregister()
})
