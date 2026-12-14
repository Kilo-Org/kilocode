import { afterAll, describe, expect, test } from "bun:test"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileKeyring } from "../src/account/file-store"
import { formatAccountStatus, readAccountStatus } from "../src/account/status"
import { withAccountStore } from "../src/account/store"
import type { ClientContextResult, Grant, PolicyGrant } from "../src/account/uts"

const ORG_ID = "11111111-1111-4111-8111-111111111111"
const LOCKED_ID = "22222222-2222-4222-8222-222222222222"

const sampleGrant: Grant = {
  sub: "synthetic-sub",
  sid: "33333333-3333-4333-8333-333333333333",
  key: "synthetic-key",
  refresh: "kilo_rt_synthetic",
}

function availableContext(overrides: {
  hasPersonalAccount?: boolean
  organizations?: { id: string; name: string; role: string }[]
  locked?: { id: string; name: string; status: "available" | "access_blocked" }
}): ClientContextResult {
  const enrolled = (overrides.organizations ?? []).map((item) => ({ id: item.id, managed: true }))
  return {
    state: overrides.locked
      ? {
          status: "available",
          hasPersonalAccount: overrides.hasPersonalAccount ?? false,
          organizations: enrolled,
          lockedOrganizationId: overrides.locked.id,
          lockedOrganization: { name: overrides.locked.name, status: overrides.locked.status },
        }
      : {
          status: "available",
          hasPersonalAccount: overrides.hasPersonalAccount ?? true,
          organizations: enrolled,
          lockedOrganizationId: null,
        },
    profile: {
      email: "user@example.invalid",
      organizations: overrides.organizations,
    },
    account: sampleGrant.sub,
    expiresAt: Date.now() + 60_000,
  }
}

describe("formatAccountStatus", () => {
  test("distinguishes the signed-in account from Personal when no organization is selected", () => {
    expect(
      formatAccountStatus({
        binary: "kilo2",
        context: availableContext({ hasPersonalAccount: true }),
      }),
    ).toBe("Signed in to Kilo\nSelected account: Personal")
  })

  test("shows the selected organization name and ID from the profile list", () => {
    expect(
      formatAccountStatus({
        binary: "kilo2",
        selectedOrg: ORG_ID,
        context: availableContext({
          organizations: [{ id: ORG_ID, name: "Anaconda", role: "member" }],
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: Anaconda (${ORG_ID})`)
  })

  test("resolves the selected organization name from a locked organization when omitted from profile", () => {
    expect(
      formatAccountStatus({
        binary: "kilo2",
        selectedOrg: LOCKED_ID,
        context: availableContext({
          locked: { id: LOCKED_ID, name: "Required Org", status: "available" },
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: Required Org (${LOCKED_ID})`)
  })

  test("falls back to the selected organization ID when context is absent or has no name", () => {
    expect(formatAccountStatus({ binary: "kilo2", selectedOrg: ORG_ID })).toBe(
      `Signed in to Kilo\nSelected organization: ${ORG_ID}`,
    )
    expect(
      formatAccountStatus({
        binary: "kilo2",
        selectedOrg: ORG_ID,
        context: availableContext({
          organizations: [{ id: ORG_ID, name: "   ", role: "member" }],
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: ${ORG_ID}`)
  })

  test("reports no selected organization when personal account access is disabled", () => {
    expect(
      formatAccountStatus({
        binary: "kilo2",
        context: availableContext({ hasPersonalAccount: false }),
      }),
    ).toBe(
      "Signed in to Kilo\nSelected organization: none (personal account disabled; run `kilo2 account select-organization <id>`)",
    )
  })

  test("names the required organization ID when locked and unselected", () => {
    expect(
      formatAccountStatus({
        binary: "kilo2",
        context: availableContext({
          hasPersonalAccount: false,
          locked: { id: LOCKED_ID, name: "Required Org", status: "available" },
        }),
      }),
    ).toBe(
      `Signed in to Kilo\nSelected organization: none (personal account disabled; run \`kilo2 account select-organization ${LOCKED_ID}\`)`,
    )
  })

  test("reports blocked access when a locked organization is blocked and unselected", () => {
    expect(
      formatAccountStatus({
        binary: "kilo2",
        context: availableContext({
          hasPersonalAccount: false,
          locked: { id: LOCKED_ID, name: "Required Org", status: "access_blocked" },
        }),
      }),
    ).toBe("Signed in to Kilo\nSelected organization: none (access to the required Kilo organization is blocked)")
  })
})

describe("readAccountStatus", () => {
  test("fails when the account grant is inactive without calling readContext", async () => {
    let contextCalls = 0
    await expect(
      readAccountStatus({
        grant: sampleGrant,
        selectedOrg: ORG_ID,
        binary: "kilo2",
        checkActive: async () => false,
        readContext: async () => {
          contextCalls++
          return availableContext({})
        },
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Kilo sign-in is inactive; run kilo2 account logout before signing in again")
    expect(contextCalls).toBe(0)
  })

  test("falls back to the organization ID when readContext fails transiently", async () => {
    const output = await readAccountStatus({
      grant: sampleGrant,
      selectedOrg: ORG_ID,
      binary: "kilo2",
      checkActive: async () => true,
      readContext: async () => {
        throw new Error("profile unavailable")
      },
      signal: new AbortController().signal,
    })
    expect(output).toBe(`Signed in to Kilo\nSelected organization: ${ORG_ID}`)
  })

  test("propagates caller cancellation from readContext", async () => {
    const cancel = new AbortController()
    await expect(
      readAccountStatus({
        grant: sampleGrant,
        selectedOrg: ORG_ID,
        binary: "kilo2",
        checkActive: async () => true,
        readContext: async (_g, sig) => {
          cancel.abort(new Error("cancelled"))
          sig.throwIfAborted()
          return availableContext({})
        },
        signal: cancel.signal,
      }),
    ).rejects.toThrow("cancelled")
  })
})

const homes: string[] = []
afterAll(() => {
  for (const dir of homes) rmSync(dir, { recursive: true, force: true })
})

const linux = test.skipIf(process.platform !== "linux")

linux(
  "CLI account status reports Personal, the selected organization, fallback ID, and disabled personal access",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "kilo2-account-status-"))
    homes.push(home)
    const sub = "synthetic-" + randomUUID()
    const sid = randomUUID()
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url")
    const refreshOf = (id: string) =>
      "kilo_rt_" + Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
    const grant: Grant = { sub, sid, key, refresh: refreshOf(sid) }
    const org = randomUUID()
    const policySid = randomUUID()
    const policy: PolicyGrant = { sub, sid: policySid, key, refresh: refreshOf(policySid), org }

    let active = true
    let personalDisabled = false
    let failProfile = false
    let issuerUrl = ""
    let profileUrl = ""

    const issuerServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname
        const form = new URLSearchParams(await req.text())
        if (path === "/introspect") {
          if (!active || form.get("token") !== grant.refresh) return Response.json({ active: false })
          return Response.json({
            active: true,
            iss: issuerUrl,
            client_id: "kilo-cli",
            token_type: "refresh_token",
            scope: "kilo-api:profile.read",
            sub,
            sid,
            exp: Math.floor(Date.now() / 1000) + 600,
          })
        }
        if (path === "/token") {
          const jwt =
            "eyJ9." +
            Buffer.from(
              JSON.stringify({
                iss: issuerUrl,
                env: "development",
                client_id: "kilo-cli",
                sub,
                sid,
                aud: "kilo-api",
                scope: "kilo-api:profile.read",
                exp: Math.floor(Date.now() / 1000) + 600,
              }),
            ).toString("base64url") +
            ".c2ln"
          const data = { access_token: jwt, expires_in: 600, token_type: "Bearer", scope: "kilo-api:profile.read" }
          return Response.json({ ...data, issued_tokens: [{ ...data, audience: "kilo-api" }] })
        }
        return new Response(null, { status: 404 })
      },
    })
    const profileServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (failProfile) return new Response("unavailable", { status: 503 })
        const url = new URL(req.url)
        if (url.pathname === "/api/profile" && url.searchParams.get("client_context") === "v1") {
          return Response.json({
            user: { id: sub, email: "fixture@example.invalid", name: "Fixture" },
            organizations: [{ id: org, name: "Anaconda", role: "member" }],
            hasPersonalAccount: !personalDisabled,
            clientContext: {
              status: "available",
              organizations: [{ id: org, managed: true }],
              lockedOrganizationId: null,
            },
          })
        }
        return new Response(null, { status: 404 })
      },
    })
    issuerUrl = "http://127.0.0.1:" + issuerServer.port
    profileUrl = "http://127.0.0.1:" + profileServer.port + "/api/profile"

    const storeDir = join(home, "data", "kilo2-uts")
    const keys = (env: string, handle: string) => fileKeyring(storeDir, env, handle)
    const entry = join(import.meta.dir, "../src/index.ts")
    const runStatus = async () => {
      const child = Bun.spawn([process.execPath, entry, "account", "status"], {
        cwd: home,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          XDG_DATA_HOME: join(home, "data"),
          XDG_CONFIG_HOME: join(home, "config"),
          XDG_CACHE_HOME: join(home, "cache"),
          XDG_STATE_HOME: join(home, "state"),
          XDG_RUNTIME_DIR: join(home, "no-dbus"),
          KILO_ACCOUNT_BACKEND: "file",
          KILO_CLI_UTS_ENVIRONMENT: "development",
          KILO_CLI_UTS_DEV_ISSUER: issuerUrl,
          KILO_CLI_UTS_DEV_PROFILE: profileUrl,
          KILO_API_URL: "http://127.0.0.1:" + profileServer.port,
          KILO_TELEMETRY_LEVEL: "off",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      })
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      return { exit, stdout, stderr }
    }

    try {
      await withAccountStore(
        storeDir,
        "development",
        async (store) => {
          await store.write({ phase: "active", grant })
        },
        keys,
        "file",
      )

      const personal = await runStatus()
      expect(personal.exit).toBe(0)
      expect(personal.stdout.trim()).toBe("Signed in to Kilo\nSelected account: Personal")

      await withAccountStore(
        storeDir,
        "development",
        async (store) => {
          await store.write({ phase: "active", grant, policy })
        },
        keys,
        "file",
      )

      const selected = await runStatus()
      expect(selected.exit).toBe(0)
      expect(selected.stdout.trim()).toBe(`Signed in to Kilo\nSelected organization: Anaconda (${org})`)
      expect(selected.stdout).not.toContain("personal account")

      failProfile = true
      const fallback = await runStatus()
      expect(fallback.exit).toBe(0)
      expect(fallback.stdout.trim()).toBe(`Signed in to Kilo\nSelected organization: ${org}`)
      failProfile = false

      await withAccountStore(
        storeDir,
        "development",
        async (store) => {
          await store.write({ phase: "active", grant })
        },
        keys,
        "file",
      )
      personalDisabled = true
      const orgOnly = await runStatus()
      expect(orgOnly.exit).toBe(0)
      expect(orgOnly.stdout.trim()).toContain("Signed in to Kilo\nSelected organization: none (personal account disabled; run `")
      expect(orgOnly.stdout.trim()).toContain("account select-organization <id>`)")
      personalDisabled = false

      active = false
      const inactive = await runStatus()
      expect(inactive.exit).toBe(1)
      expect(inactive.stderr).toContain("Kilo sign-in is inactive")
    } finally {
      issuerServer.stop(true)
      profileServer.stop(true)
    }
  },
  60_000,
)
