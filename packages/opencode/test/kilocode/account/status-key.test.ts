import { afterEach, expect, spyOn, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileCredentials } from "../../../src/kilocode/account/file"
import type { LocalAccount } from "../../../src/kilocode/account/local"
import { runAccountStatus } from "../../../src/kilocode/account/status"
import { accountStoreVersion, withAccountStore } from "../../../src/kilocode/account/store"
import { client } from "../../../src/kilocode/account/uts"

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"
const prior = process.env.KILO_API_KEY

afterEach(() => {
  if (prior === undefined) delete process.env.KILO_API_KEY
  else process.env.KILO_API_KEY = prior
})

/** A real file-backed account store in a temp directory; no issuer is contacted by the paths under test. */
async function store() {
  const root = await mkdtemp(join(tmpdir(), "kilo-status-key-"))
  const dir = join(root, "account")
  const oauth = client("development")
  const run: LocalAccount = (use) =>
    withAccountStore(dir, "development", (item) => use(item, oauth), fileCredentials(dir))
  return { dir, run, version: () => accountStoreVersion(dir, "development") }
}

async function status(input: Awaited<ReturnType<typeof store>>) {
  const lines: string[] = []
  const out = spyOn(console, "log").mockImplementation((line: string) => lines.push(line))
  const err = spyOn(console, "error").mockImplementation((line: string) => lines.push(line))
  try {
    const code = await runAccountStatus({
      run: input.run,
      readVersion: input.version,
      binary: "kilo",
      signal: AbortSignal.timeout(10_000),
    })
    return { code, text: lines.join("\n") }
  } finally {
    out.mockRestore()
    err.mockRestore()
  }
}

for (const [name, value, message] of [
  ["legacy", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl", "KILO_API_KEY holds a legacy Kilo API key"],
  ["invalid", "sk-not-a-kilo-key-1234", "KILO_API_KEY is not a Kilo personal access token"],
] as const) {
  test(`a ${name} KILO_API_KEY prints its refusal and exits 1 without touching the account store`, async () => {
    process.env.KILO_API_KEY = value
    const account = await store()
    const result = await status(account)
    expect(result.code).toBe(1)
    expect(result.text).toContain(message)
    expect(account.version()).toBeNull()
  })
}

test("an active key is reported first even when the saved login is still signing out", async () => {
  const account = await store()
  const refresh =
    "kilo_rt_" +
    Buffer.from(randomUUID().replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  await account.run((item) => item.write({ phase: "revoking", refresh }))
  process.env.KILO_API_KEY = PAT
  const result = await status(account)
  expect(result.code).toBe(0)
  expect(result.text.split("\n")).toEqual([
    "Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)",
    "Saved login: Kilo sign-out is pending; run kilo account logout again",
  ])
})

test("an unreadable account store still reports the key first", async () => {
  const account = await store()
  process.env.KILO_API_KEY = PAT
  // An unavailable store fails both the version probe and the locked read.
  const broken = () => {
    throw new Error("Kilo account storage is unavailable")
  }
  const result = await status({ ...account, version: broken, run: async () => broken() })
  expect(result.code).toBe(0)
  expect(result.text.split("\n")).toEqual([
    "Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)",
    "Saved login: Kilo account storage is unavailable",
  ])
})
