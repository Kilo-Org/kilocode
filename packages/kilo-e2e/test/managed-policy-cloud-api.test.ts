import { describe, expect, test } from "bun:test"
import {
  CloudApiError,
  createCloudApiExecution,
  describeCloudApiExecution,
  parseCloudApiExecution,
} from "../src/managed-policy/cloud-api"
import { GA_ENROLLMENT_CASES } from "../src/managed-policy/ga"
import { organizationID } from "../src/managed-policy/fixture"
import { gaFixture, issueGaToken } from "./managed-policy-ga-support"

const REVISION = "a".repeat(40)
const TOKEN = "cloud-api-secret-token"

function baseEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    KILO_E2E_MANAGED_POLICY_MODE: "cloud-api",
    KILO_E2E_CLOUD_API_URL: "https://cloud.example.test",
    KILO_E2E_CLOUD_API_ORG_ID: organizationID,
    KILO_E2E_CLOUD_API_TOKEN: TOKEN,
    KILO_E2E_CLOUD_API_OS: "linux",
    KILO_E2E_CLOUD_API_APPROVED_SCOPE: "1",
    KILO_E2E_CLOUD_API_DEPLOYED_REVISION: REVISION,
    ...overrides,
  }
}

function configError(env: Record<string, string | undefined>) {
  try {
    parseCloudApiExecution(env)
  } catch (error) {
    if (error instanceof CloudApiError) return error
    throw error
  }
  throw new Error("expected a CloudApiError")
}

describe("real Cloud API execution mode", () => {
  test("validates the approved authenticated scope and redacts the bearer token", () => {
    const config = parseCloudApiExecution(baseEnv())
    expect(config).toMatchObject({
      origin: "https://cloud.example.test",
      organizationId: organizationID,
      os: "linux",
      approvedSyntheticScope: true,
      deployedRevision: REVISION,
    })
    const summary = describeCloudApiExecution(config)
    expect(summary.token).toBe("redacted")
    expect(JSON.stringify(summary)).not.toContain(TOKEN)

    const loopback = parseCloudApiExecution(baseEnv({ KILO_E2E_CLOUD_API_URL: "http://127.0.0.1:1234" }))
    expect(loopback.origin).toBe("http://127.0.0.1:1234")
  })

  test("rejects unsafe or incomplete Cloud API configuration without leaking the token", () => {
    const secrets = [
      baseEnv({ KILO_E2E_MANAGED_POLICY_MODE: "fixture" }),
      baseEnv({ KILO_E2E_CLOUD_API_URL: "http://cloud.example.test" }),
      baseEnv({ KILO_E2E_CLOUD_API_URL: "https://user:pass@cloud.example.test" }),
      baseEnv({ KILO_E2E_CLOUD_API_URL: "https://cloud.example.test/api" }),
      baseEnv({ KILO_E2E_CLOUD_API_URL: "https://cloud.example.test?scope=all" }),
      baseEnv({ KILO_E2E_CLOUD_API_ORG_ID: "not-a-uuid" }),
      baseEnv({ KILO_E2E_CLOUD_API_TOKEN: "" }),
      baseEnv({ KILO_E2E_CLOUD_API_TOKEN: ` ${TOKEN} ` }),
      baseEnv({ KILO_E2E_CLOUD_API_OS: "solaris" }),
      baseEnv({ KILO_E2E_CLOUD_API_APPROVED_SCOPE: "0" }),
      baseEnv({ KILO_E2E_CLOUD_API_DEPLOYED_REVISION: "main" }),
    ]
    for (const env of secrets) {
      const error = configError(env)
      expect(error.code).toBe("config")
      expect(error.message).not.toContain(TOKEN)
    }
  })

  test("reads profile enrollment and member policy from an authenticated HTTP endpoint with revalidation", async () => {
    const { fixture, dispose } = gaFixture()
    try {
      const firstAttach = GA_ENROLLMENT_CASES.find((entry) => entry.id === "GA-05-first-attach")
      if (!firstAttach) throw new Error("Missing GA-05")
      fixture.setEnrollment(firstAttach.initial)
      const token = await issueGaToken(fixture, organizationID)
      const config = parseCloudApiExecution(
        baseEnv({
          KILO_E2E_CLOUD_API_URL: fixture.serverBase,
          KILO_E2E_CLOUD_API_TOKEN: token.access_token,
        }),
      )
      const execution = createCloudApiExecution(config)

      const before = await execution.observe()
      expect(before.profile).toEqual({
        status: "available",
        organizations: [{ id: organizationID, managed: false }],
        lockedOrganizationId: null,
      })
      expect(before.policy).toMatchObject({
        status: 200,
        document: { schema_version: 1, managed: false, policy: {} },
      })
      if (before.policy.status !== 200) throw new Error("Expected a policy document")
      const neutralEtag = before.policy.etag
      expect(await execution.readPolicy({ etag: neutralEtag })).toEqual({ status: 304, etag: neutralEtag })

      const mutation = firstAttach.steps.find((step) => step.mutation)?.mutation
      if (!mutation) throw new Error("Missing GA-05 attach mutation")
      await expect(execution.applyMutation(mutation, undefined)).rejects.toThrow("operator-supplied")
      await execution.applyMutation(mutation, {
        apply(next) {
          fixture.applyGaMutation(next)
        },
      })
      const attached = await execution.observe()
      expect(attached.profile.organizations).toEqual([{ id: organizationID, managed: true }])
      expect(attached.policy).toMatchObject({
        status: 200,
        document: { schema_version: 2, managed: true },
      })
      if (attached.policy.status !== 200) throw new Error("Expected a policy document")
      expect(attached.policy.etag).not.toBe(neutralEtag)
      expect(await execution.readPolicy({ etag: neutralEtag })).toMatchObject({
        status: 200,
        document: { managed: true },
      })

      fixture.setCompatibilityResponse("outage")
      expect(await execution.readPolicy()).toEqual({ status: 503 })
      fixture.setCompatibilityResponse("missing-attachment")
      expect(await execution.readPolicy()).toEqual({ status: 500 })
    } finally {
      dispose()
    }
  })

  test("rejects redirects and non-vendor policy responses", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname
        if (path === "/api/profile") return Response.redirect("https://cloud.example.test/elsewhere", 302)
        return Response.json({}, { headers: { etag: '"x"' } })
      },
    })
    try {
      const config = parseCloudApiExecution(
        baseEnv({
          KILO_E2E_CLOUD_API_URL: server.url.origin,
          KILO_E2E_CLOUD_API_TOKEN: TOKEN,
        }),
      )
      const execution = createCloudApiExecution(config)
      await expect(execution.readProfileContext()).rejects.toMatchObject({ code: "invalid-response" })
      await expect(execution.readPolicy()).rejects.toMatchObject({ code: "invalid-response" })
    } finally {
      server.stop(true)
    }
  })
})
