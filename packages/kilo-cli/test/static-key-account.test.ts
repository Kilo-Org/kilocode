import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { accountLocation } from "../src/account/location"
import { createManagedAccount } from "../src/account/managed"
import { ManagedAccountError } from "../src/account/managed-shared"
import { withStaticKey } from "../src/account/static-key"

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"
const ENV = ["KILO_API_KEY", "KILO_AI_GATEWAY_URL", "KILO_API_URL", "KILO_ORG_ID", "KILO_CLI_UTS_ENVIRONMENT"] as const
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]))

type Seen = { path: string; headers: Record<string, string> }
const seen: Seen[] = []
const gateway = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    seen.push({ path: new URL(request.url).pathname, headers: Object.fromEntries(request.headers) })
    return Response.json({ data: [] })
  },
})
const base = `${gateway.url.origin}/api/v1`

beforeEach(() => {
  for (const name of ENV) delete process.env[name]
  // Production rules: the test preload selects the development stack, where URL overrides are ignored.
  process.env.KILO_CLI_UTS_ENVIRONMENT = "production"
  seen.length = 0
})
afterEach(() => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name]
    else process.env[name] = saved[name]
  }
})
afterAll(() => gateway.stop(true))

// The real controller over the test home (preload): the store lives under accountLocation().dir.
const controller = () => createManagedAccount()

test("without KILO_API_KEY the managed controller is returned unchanged", () => {
  const account = controller()
  expect(withStaticKey(account)).toBe(account)
})

test("a proxy key answers as one signed-in account and never opens the account store", async () => {
  process.env.KILO_API_KEY = "placeholder-123"
  process.env.KILO_AI_GATEWAY_URL = base
  const { dir } = accountLocation()
  expect(existsSync(dir)).toBe(false)
  const account = withStaticKey(controller())
  const status = await account.status(AbortSignal.timeout(5_000))
  const snapshot = await account.statusSnapshot(AbortSignal.timeout(5_000))
  expect(status.state).toBe("signed_in")
  expect(snapshot).toMatchObject({ state: "signed_in", organizationID: null })
  if (snapshot.state !== "signed_in" || status.state !== "signed_in") throw new Error("unreachable")
  expect(snapshot.version).toBe(status.version)
  expect(snapshot.identity).toBe(status.version)
  expect(status.version).not.toContain("placeholder-123")
  expect(status.displayName).toBe("KILO_API_KEY (plac…-123)")
  expect(account.gatewayBase()).toBe(base)
  expect(account.managedGatewayBase()).toBe(base)
  await account.gatewayFetch(status.version, `${base}/models`, {})
  expect(seen.map((item) => item.path)).toEqual(["/api/v1/models"])
  expect(existsSync(dir)).toBe(false)
})

test("the stamp changes with the key and with KILO_ORG_ID", async () => {
  process.env.KILO_AI_GATEWAY_URL = base
  const version = async () => {
    const status = await withStaticKey(controller()).status(AbortSignal.timeout(5_000))
    if (status.state !== "signed_in") throw new Error("expected a signed-in key")
    return status.version
  }
  process.env.KILO_API_KEY = "placeholder-one"
  const one = await version()
  expect(await version()).toBe(one)
  process.env.KILO_ORG_ID = "org-1"
  const org = await version()
  process.env.KILO_API_KEY = "placeholder-two"
  const two = await version()
  expect(new Set([one, org, two]).size).toBe(3)
})

test("the key is the only credential on a request, and the organization comes only from KILO_ORG_ID", async () => {
  process.env.KILO_API_KEY = "placeholder-123"
  process.env.KILO_AI_GATEWAY_URL = base
  process.env.KILO_ORG_ID = "  org-from-env  "
  const account = withStaticKey(controller())
  const status = await account.status(AbortSignal.timeout(5_000))
  if (status.state !== "signed_in") throw new Error("expected a signed-in key")
  const request = new Request(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "x-api-key": "anonymous",
      "proxy-authorization": "Basic cHJveHk=",
      cookie: "session=1",
      "X-KILOCODE-ORGANIZATIONID": "org-from-caller",
      authorization: "Bearer other",
      "content-type": "application/json",
    },
  })
  // The request really carries every header the key must replace.
  expect([...request.headers.keys()].sort()).toEqual([
    "authorization",
    "content-type",
    "cookie",
    "proxy-authorization",
    "x-api-key",
    "x-kilocode-organizationid",
  ])
  await account.authorizeGateway(status.version, request, AbortSignal.timeout(5_000))
  expect(Object.fromEntries(request.headers)).toEqual({
    authorization: "Bearer placeholder-123",
    "content-type": "application/json",
    "x-kilocode-organizationid": "org-from-env",
  })
})

test("a request outside the key's gateway or under another stamp is refused before it is sent", async () => {
  process.env.KILO_API_KEY = "placeholder-123"
  process.env.KILO_AI_GATEWAY_URL = base
  const account = withStaticKey(controller())
  const status = await account.status(AbortSignal.timeout(5_000))
  if (status.state !== "signed_in") throw new Error("expected a signed-in key")
  const elsewhere = new Request("https://ai-gateway.kilo.ai/api/v1/models")
  expect(account.authorizeGateway(status.version, elsewhere, AbortSignal.timeout(5_000))).rejects.toThrow(
    "unexpected endpoint",
  )
  expect(elsewhere.headers.has("authorization")).toBe(false)
  expect(account.gatewayFetch("static:other", `${base}/models`, {})).rejects.toMatchObject({ reason: "inactive" })
  expect(seen).toEqual([])
})

test("capabilities a key cannot serve answer the existing refusal", async () => {
  process.env.KILO_API_KEY = PAT
  const account = withStaticKey(controller())
  for (const call of [
    () => account.profile(AbortSignal.timeout(5_000)),
    () => account.balance(AbortSignal.timeout(5_000)),
    () => account.sessionSyncPolicy(AbortSignal.timeout(5_000)),
    () => account.policyToken(),
    () => account.autoRoutingToken("v", "decide"),
    () => account.organizations(),
    () => account.setOrganization(null),
    () => account.logout(AbortSignal.timeout(5_000)),
  ]) {
    const error = await call().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    expect(error).toBeInstanceOf(ManagedAccountError)
    expect(error).toMatchObject({ reason: "not_available_in_this_mode" })
  }
  expect(await account.organization()).toBeNull()
  expect(account.organizationRequired()).toBe(false)
})

for (const [kind, value, message] of [
  ["legacy", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl", "KILO_API_KEY holds a legacy Kilo API key"],
  ["invalid", "sk-not-a-kilo-key-1234", "KILO_API_KEY is not a Kilo personal access token"],
] as const) {
  test(`a ${kind} key is refused locally: no signed-in state and no request`, async () => {
    process.env.KILO_API_KEY = value
    const account = withStaticKey(controller())
    expect(account.staticKey).toMatchObject({ kind })
    expect(account.staticKey?.refused).toStartWith(message)
    expect(await account.status(AbortSignal.timeout(5_000))).toEqual({ state: "failed", reason: "denied" })
    const request = new Request("https://ai-gateway.kilo.ai/api/v1/models")
    expect(account.authorizeGateway("any", request, AbortSignal.timeout(5_000))).rejects.toThrow(message)
    expect(request.headers.has("authorization")).toBe(false)
    expect(existsSync(accountLocation().dir)).toBe(false)
  })
}

test("the plugin gets messages about the key, never the key", () => {
  process.env.KILO_API_KEY = PAT
  const account = withStaticKey(controller())
  const info = account.staticKey
  expect(info?.kind).toBe("key")
  expect(JSON.stringify(info)).not.toContain(PAT)
  expect(info?.rejected(`token ${PAT} revoked`)).toBe(
    "Kilo API key from KILO_API_KEY (kilo_pat_…KW4w) was rejected: token kilo_pat_…KW4w revoked. Create a new token at https://app.kilo.ai/profile and set KILO_API_KEY, or unset KILO_API_KEY to use your signed-in Kilo account (kilo account login).",
  )
})

test("a key or KILO_ORG_ID change after selection refuses the request before it is sent", async () => {
  process.env.KILO_API_KEY = "placeholder-123"
  process.env.KILO_AI_GATEWAY_URL = base
  const account = withStaticKey(controller())
  const status = await account.status(AbortSignal.timeout(5_000))
  if (status.state !== "signed_in") throw new Error("expected a signed-in key")
  for (const change of [() => (process.env.KILO_ORG_ID = "org-2"), () => (process.env.KILO_API_KEY = "placeholder-456")]) {
    change()
    const request = new Request(`${base}/models`)
    expect(account.authorizeGateway(status.version, request, AbortSignal.timeout(5_000))).rejects.toThrow(
      "KILO_API_KEY or KILO_ORG_ID changed since this model was selected. Select the model again.",
    )
    expect(request.headers.has("authorization")).toBe(false)
    delete process.env.KILO_ORG_ID
    process.env.KILO_API_KEY = "placeholder-123"
  }
  expect(seen).toEqual([])
})
