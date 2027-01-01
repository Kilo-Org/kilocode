import { afterEach, expect, test } from "bun:test"
import type { IntegrationInfo } from "@opencode/client"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { EOL, tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { drainAccountMaintenance, withAccountStore } from "../src/account/store"
import { accountLocation } from "../src/account/location"
import type { Grant } from "../src/account/uts"
import { listJson, listText, readActiveManagedAccount, readManagedAccount } from "../src/commands/auth-list"

const signal = new AbortController().signal
const dirs: string[] = []

afterEach(async () => {
  await drainAccountMaintenance()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function home() {
  const dir = await mkdtemp(join(tmpdir(), "kilo-auth-list-"))
  dirs.push(dir)
  return join(dir, "kilo2-uts")
}

function grantFor(sub = "fixture-subject"): Grant {
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
  return { sub, sid, key: "fixture-device-key", refresh }
}

const openai: IntegrationInfo = {
  id: "openai",
  name: "OpenAI",
  methods: [],
  connections: [{ type: "env", name: "OPENAI_API_KEY" }],
}

test("signed out: the store is never created and the listing is exactly upstream's", async () => {
  const dir = await home()
  expect(await readManagedAccount(dir, "development", signal)).toBeUndefined()
  expect(existsSync(dir)).toBe(false)
  expect(listText([], undefined)).toBe("No authenticated integrations")
  expect(listText([openai], undefined)).toBe("OpenAI  " + "OPENAI_API_KEY".padEnd(28) + "environment")
  expect(listJson([], undefined)).toEqual([])
  expect(listJson([openai], undefined)).toEqual([{ id: "openai", name: "OpenAI", connections: openai.connections }])
})

test("unreadable or invalid managed account environment degrades without failing", async () => {
  const saved = process.env.KILO_CLI_UTS_ENVIRONMENT
  process.env.KILO_CLI_UTS_ENVIRONMENT = "not-a-valid-env"
  try {
    expect(() => accountLocation()).toThrow()
    expect(await Effect.runPromise(readActiveManagedAccount())).toBeUndefined()
    // Signed-out non-empty text output stays fixed-width 28 even with a 30-char source label.
    const longEnv: IntegrationInfo = {
      id: "custom",
      name: "Custom",
      methods: [],
      connections: [{ type: "env", name: "A".repeat(30) }],
    }
    expect(listText([longEnv], undefined)).toBe("Custom  " + "A".repeat(30) + "environment")
  } finally {
    if (saved === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
    else process.env.KILO_CLI_UTS_ENVIRONMENT = saved
  }
})

test("an active managed account is listed with its organization, or as personal", async () => {
  const dir = await home()
  const grant = grantFor()
  await withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }), undefined, "file")
  expect(await readManagedAccount(dir, "development", signal)).toEqual({ organizationID: null })
  const org = randomUUID()
  const policy = { ...grantFor(grant.sub), key: grant.key, org }
  await withAccountStore(
    dir,
    "development",
    (store) => store.write({ phase: "active", grant, policy }),
    undefined,
    "file",
  )
  const account = await readManagedAccount(dir, "development", signal)
  expect(account).toEqual({ organizationID: org })
  expect(listText([], account)).toBe("Kilo  managed account (organization " + org + ")  managed")
  expect(listText([openai], { organizationID: null }).split(EOL)).toEqual([
    "OpenAI  " + "OPENAI_API_KEY".padEnd(28) + "environment",
    "Kilo    " + "managed account (personal)".padEnd(28) + "managed",
  ])
  expect(listJson([openai], account)).toEqual([
    { id: "openai", name: "OpenAI", connections: openai.connections },
    {
      id: "kilo",
      name: "Kilo",
      connections: [{ type: "managed", label: "managed account (organization " + org + ")", organizationID: org }],
    },
  ])
})

test("a managed account joins an existing Kilo integration entry instead of duplicating it", () => {
  const kilo: IntegrationInfo = {
    id: "kilo",
    name: "Kilo",
    methods: [],
    connections: [{ type: "env", name: "KILO_API_KEY" }],
  }
  expect(listJson([kilo], { organizationID: null })).toEqual([
    {
      id: "kilo",
      name: "Kilo",
      connections: [
        { type: "env", name: "KILO_API_KEY" },
        { type: "managed", label: "managed account (personal)", organizationID: null },
      ],
    },
  ])
})

test("a store mid sign-out lists no managed account", async () => {
  const dir = await home()
  const grant = grantFor()
  await withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }), undefined, "file")
  await withAccountStore(
    dir,
    "development",
    (store) => store.write({ phase: "revoking", refresh: grant.refresh }),
    undefined,
    "file",
  )
  expect(await readManagedAccount(dir, "development", signal)).toBeUndefined()
})

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"
const key = { kind: "key", value: PAT, type: "personal access token", base: "https://ai-gateway.kilo.ai/api/v1" } as const

test("an active KILO_API_KEY is listed on the Kilo row first, masked, with the login marked not in use", () => {
  const kilo: IntegrationInfo = { id: "kilo", name: "Kilo", methods: [], connections: [{ type: "env", name: "KILO_API_KEY" }] }
  const text = listText([openai, kilo], { organizationID: null }, key)
  // One column width for all rows, from the longest source.
  expect(text.split(EOL)).toEqual([
    "OpenAI  " + "OPENAI_API_KEY".padEnd(40) + "environment",
    "Kilo    " + "KILO_API_KEY".padEnd(40) + "environment",
    "Kilo    " + "Using: kilo_pat_…KW4w".padEnd(40) + "key",
    "Kilo    " + "Not in use: managed account (personal)".padEnd(40) + "managed",
  ])
  expect(text).not.toContain(PAT)
  const json = listJson([openai], { organizationID: null }, key)
  const entry = json.find((item) => item.id === "kilo")
  expect(entry).toBeDefined()
  expect(entry?.connections).toEqual([
    { type: "key", label: "Using: kilo_pat_…KW4w", value: "kilo_pat_…KW4w", keyType: "personal access token" },
    { type: "managed", label: "Not in use: managed account (personal)", organizationID: null },
  ])
  expect(JSON.stringify(json)).not.toContain(PAT)
})

test("a key with no managed login is the only Kilo entry", () => {
  expect(listText([], undefined, key)).toBe("Kilo  " + "Using: kilo_pat_…KW4w".padEnd(28) + "key")
  expect(listJson([], undefined, key)).toEqual([
    {
      id: "kilo",
      name: "Kilo",
      connections: [
        { type: "key", label: "Using: kilo_pat_…KW4w", value: "kilo_pat_…KW4w", keyType: "personal access token" },
      ],
    },
  ])
})
