import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { decodeCloudSessionExport, prepareSessionImport } from "@kilocode/kilo-gateway"
import {
  organizationID,
  secondOrganizationID,
  startManagedPolicyFixture,
  type CloudSessionFixture,
  type ManagedPolicyFixture,
} from "../managed-policy-e2e/fixture"

async function deviceToken(fixture: ManagedPolicyFixture, org?: string) {
  const issuer = fixture.env.KILO_CLI_UTS_DEV_ISSUER
  if (!issuer) throw new Error("Missing dev issuer")
  const auth = await fetch(`${issuer}/device_authorization`, {
    method: "POST",
    body: new URLSearchParams({ scope: "kilo-api:profile.read", ...(org ? { org } : {}) }),
  })
  const device = (await auth.json()) as { device_code: string }
  const token = await fetch(`${issuer}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
    }),
  })
  return (await token.json()) as { access_token: string; refresh_token: string }
}

async function mint(fixture: ManagedPolicyFixture, refresh: string, scope: string) {
  const issuer = fixture.env.KILO_CLI_UTS_DEV_ISSUER
  if (!issuer) throw new Error("Missing dev issuer")
  const response = await fetch(`${issuer}/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, scope }),
  })
  return (await response.json()) as { access_token: string; scope: string }
}

async function trpc(
  fixture: ManagedPolicyFixture,
  token: string,
  procedure: string,
  input: Record<string, unknown> = {},
) {
  const url = new URL(`/api/trpc/${procedure}`, fixture.serverBase)
  url.searchParams.set("input", JSON.stringify(input))
  return fetch(url, { headers: { Authorization: `Bearer ${token}` } })
}

const sessions: CloudSessionFixture[] = [
  {
    id: "ses_org_history",
    organization: organizationID,
    title: "Organization history",
    updatedAt: "2026-12-02T00:00:00.000Z",
    messages: [
      { id: "msg_user", role: "user", text: "Show organization history" },
      {
        id: "msg_assistant",
        role: "assistant",
        parentID: "msg_user",
        text: "Organization history answer",
        cost: 42.5,
        tokens: { input: 2_000_000, output: 1_500_000, reasoning: 0, cache: { read: 1000, write: 200 } },
      },
    ],
  },
  {
    id: "ses_personal_history",
    organization: null,
    title: "Personal history",
    updatedAt: "2026-12-03T00:00:00.000Z",
    messages: [
      {
        id: "msg_personal",
        role: "assistant",
        text: "Personal history answer",
        cost: 7.25,
        tokens: { input: 1000, output: 500, cache: { read: 10, write: 5 } },
      },
    ],
  },
  {
    id: "ses_second_org",
    organization: secondOrganizationID,
    title: "Second org history",
    updatedAt: "2026-12-01T00:00:00.000Z",
    messages: [
      {
        id: "msg_second",
        role: "assistant",
        text: "Second org answer",
        cost: 99,
        tokens: { input: 100, output: 50, cache: { read: 1, write: 1 } },
      },
    ],
  },
]

describe("managed policy fixture cloud history", () => {
  it("serves scoped Cloud history through UTS tRPC with tenant checks and raw exports", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const fixture = startManagedPolicyFixture({
      home: join(root, "home"),
      workspace: join(root, "workspace"),
      options: { multiOrganization: true },
    })
    try {
      fixture.setCloudSessions(sessions)
      const orgGrant = await deviceToken(fixture, organizationID)
      const personalGrant = await deviceToken(fixture)
      const orgScope = `kilo-api:cloud-agent.sessions.read`
      const orgToken = await mint(fixture, orgGrant.refresh_token, orgScope)
      const personalToken = await mint(fixture, personalGrant.refresh_token, orgScope)

      const list = await trpc(fixture, orgToken.access_token, "cliSessionsV2.list", { limit: 50 })
      expect(list.status).toBe(200)
      const listed = (await list.json()) as {
        result: { data: { json: { cliSessions: Array<{ session_id: string; version: number }> } } }
      }
      expect(listed.result.data.json.cliSessions.map((row) => row.session_id)).toEqual([
        "ses_personal_history",
        "ses_org_history",
      ])
      expect(listed.result.data.json.cliSessions.every((row) => row.version === 1)).toBe(true)

      const visibility = await trpc(fixture, orgToken.access_token, "cliSessionsV2.get", {
        session_id: "ses_org_history",
      })
      expect(visibility.status).toBe(200)
      expect(await visibility.json()).toEqual({
        result: { data: { json: { session_id: "ses_org_history", organization_id: organizationID } } },
      })

      const raw = await trpc(fixture, orgToken.access_token, "cliSessionsV2.getSessionMessages", {
        session_id: "ses_org_history",
      })
      expect(raw.status).toBe(200)
      const exported = (await raw.json()) as {
        result: {
          data: {
            json: {
              info: { slug?: string; version?: string }
              messages: Array<{
                info: {
                  id?: string
                  role?: string
                  sessionID?: string
                  agent?: string
                  model?: unknown
                  parentID?: string
                  modelID?: string
                  providerID?: string
                  mode?: string
                  path?: unknown
                  cost?: number
                  tokens?: unknown
                }
              }>
            }
          }
        }
      }
      expect(exported.result.data.json.info.slug).toBe("ses_org_history")
      expect(exported.result.data.json.info.version).toBe("1")
      const messages = exported.result.data.json.messages
      expect(messages.at(0)?.info.agent).toBe("build")
      expect(messages.at(0)?.info.model).toEqual({ providerID: "kilo", modelID: "kilo-auto/free" })
      const assistant = messages.at(1)?.info
      expect(assistant?.cost).toBe(42.5)
      expect(assistant?.parentID).toBe("msg_user")
      expect(assistant?.modelID).toBe("kilo-auto/free")
      expect(assistant?.providerID).toBe("kilo")
      expect(assistant?.mode).toBe("build")
      expect(assistant?.agent).toBe("build")
      expect(assistant?.path).toEqual({ cwd: "/workspace", root: "/workspace" })
      expect(assistant?.tokens).toEqual({
        input: 2_000_000,
        output: 1_500_000,
        reasoning: 0,
        cache: { read: 1000, write: 200 },
      })
      let sequence = 0
      const deps = {
        Instance: { directory: "/workspace", project: { id: "prj_fixture" } },
        Identifier: {
          ascending: (prefix: "session" | "message" | "part") =>
            `${prefix === "message" ? "msg" : prefix === "part" ? "prt" : "ses"}_${++sequence}`,
          descending: (prefix: "session" | "message" | "part") =>
            `${prefix === "message" ? "msg" : prefix === "part" ? "prt" : "ses"}_${++sequence}`,
        },
      }
      const decoded = decodeCloudSessionExport(exported.result.data.json, "ses_org_history")
      const prepared = prepareSessionImport(decoded, deps)
      expect(prepared.info.slug).toBe("ses_org_history")
      expect(prepared.info.version).toBe("1")
      expect(prepared.info.title).toBe("Organization history")
      expect(prepared.messages).toHaveLength(2)

      const personalRaw = await trpc(fixture, personalToken.access_token, "cliSessionsV2.getSessionMessages", {
        session_id: "ses_personal_history",
      })
      expect(personalRaw.status).toBe(200)
      const personalExported = (await personalRaw.json()) as { result: { data: { json: unknown } } }
      const personalDecoded = decodeCloudSessionExport(personalExported.result.data.json, "ses_personal_history")
      const personalPrepared = prepareSessionImport(personalDecoded, deps)
      expect(personalDecoded.messages).toHaveLength(2)
      expect(personalDecoded.messages.at(0)?.info.role).toBe("user")
      expect(personalDecoded.messages.at(1)?.info.parentID).toBe(personalDecoded.messages.at(0)?.info.id)
      expect(personalPrepared.info.slug).toBe("ses_personal_history")
      expect(typeof personalPrepared.info.version).toBe("string")
      expect(fixture.cloudExports()).toHaveLength(2)
      expect(fixture.cloudExports().map((entry) => entry.sessionID)).toEqual([
        "ses_org_history",
        "ses_personal_history",
      ])

      const diff = await trpc(fixture, orgToken.access_token, "cliSessionsV2.getSessionDiff", {
        session_id: "ses_org_history",
      })
      expect(diff.status).toBe(200)
      expect(await diff.json()).toEqual({ result: { data: { json: { kind: "files", files: [] } } } })

      const personal = await trpc(fixture, orgToken.access_token, "cliSessionsV2.get", {
        session_id: "ses_personal_history",
      })
      expect(personal.status).toBe(200)
      expect(await personal.json()).toEqual({
        result: { data: { json: { session_id: "ses_personal_history", organization_id: null } } },
      })

      const denied = await trpc(fixture, orgToken.access_token, "cliSessionsV2.getSessionMessages", {
        session_id: "ses_second_org",
      })
      expect(denied.status).toBe(403)
      expect(await denied.json()).toEqual({ error: "forbidden" })

      const personalList = await trpc(fixture, personalToken.access_token, "cliSessionsV2.list")
      const personalRows = (await personalList.json()) as {
        result: { data: { json: { cliSessions: Array<{ session_id: string }> } } }
      }
      expect(personalRows.result.data.json.cliSessions.map((row) => row.session_id)).toEqual(["ses_personal_history"])

      const personalOrg = await trpc(fixture, personalToken.access_token, "cliSessionsV2.get", {
        session_id: "ses_org_history",
      })
      expect(personalOrg.status).toBe(403)

      const wrongScope = await trpc(fixture, orgGrant.access_token, "cliSessionsV2.list")
      expect(wrongScope.status).toBe(403)

      const outsiderGrant = await deviceToken(fixture, "00000000-0000-4000-8000-000000000999")
      const outsiderToken = await mint(fixture, outsiderGrant.refresh_token, orgScope)
      const outsiderList = await trpc(fixture, outsiderToken.access_token, "cliSessionsV2.list")
      expect(outsiderList.status).toBe(403)
      const outsiderGet = await trpc(fixture, outsiderToken.access_token, "cliSessionsV2.get", {
        session_id: "ses_second_org",
      })
      expect(outsiderGet.status).toBe(403)

      const calls = fixture.cloudCalls()
      expect(calls.some((call) => call.sessionID === "ses_second_org" && call.status === 403)).toBe(true)
      expect(calls.some((call) => call.procedure === "cliSessionsV2.list" && call.scope === orgScope)).toBe(true)

      fixture.resetCounters()
      expect(fixture.cloudCalls()).toEqual([])
      expect(fixture.cloudExports()).toEqual([])
    } finally {
      fixture.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
