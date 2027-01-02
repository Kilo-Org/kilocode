import { describe, expect, test } from "bun:test"
import {
  assertManagedPolicyBaseline,
  buildManagedPolicyManifest,
  manifestLegacyContentDigest,
} from "../src/managed-policy/manifest"
import {
  classifyCompatControl,
  classifySchemaOneReader,
  GA_COMPAT_CONTROL_IDS,
} from "../src/managed-policy/compat-controls"
import {
  buildGaCatalog,
  GA_COMPATIBILITY_CASES,
  GA_ENROLLMENT_CASES,
  GA_EXECUTION_MODES,
  gaCatalogIds,
  listManagedPolicyGaCases,
} from "../src/managed-policy/ga"
import type { GaCompatibilityCategory, GaEnrollmentCategory } from "../src/managed-policy/ga"
import { GA_UNAVAILABLE_MESSAGE, GA_UPDATE_REQUIRED_MESSAGE } from "../src/managed-policy/ga"
import { wireResponse } from "../src/managed-policy/ga/wire"
import { organizationID } from "../src/managed-policy/fixture"
import { fetchGaPolicy, fetchGaProfile, gaFixture, issueGaToken } from "./managed-policy-ga-support"

const REQUIRED_ENROLLMENT_CATEGORIES: GaEnrollmentCategory[] = [
  "sso-selection",
  "unlinked-drafts",
  "default-targeting",
  "group-targeting",
  "first-attach",
  "last-removal",
  "lock-only",
  "empty-assignment",
  "non-enterprise-control",
  "stale-context",
]

const REQUIRED_COMPATIBILITY_CATEGORIES: GaCompatibilityCategory[] = [
  "old-client-refusal",
  "neutral-access",
  "strict-managed-failure",
  "outage-recovery",
  "mid-approval-edit",
  "future-version",
  "upgrade-without-cache-deletion",
  "prefix-v2-control",
]

describe("Enterprise GA and compatibility catalog", () => {
  test("adds GA and compatibility scenarios without changing baseline IDs", async () => {
    const manifest = buildManagedPolicyManifest()
    const baseline = (await Bun.file(
      new URL("../manifest/managed-policy-baseline.v1.json", import.meta.url),
    ).json()) as typeof manifest
    expect(manifest.cases).toHaveLength(106)
    expect(manifest.matrix).toEqual({ bash: 106, zsh: 11 })
    expect(manifestLegacyContentDigest(manifest)).toBe(baseline.digest)
    expect(() => assertManagedPolicyBaseline(manifest, baseline)).not.toThrow()
    expect(manifest.ga).toEqual(buildGaCatalog())
    expect(GA_ENROLLMENT_CASES).toHaveLength(10)
    expect(GA_COMPATIBILITY_CASES).toHaveLength(8)
    expect(new Set(gaCatalogIds()).size).toBe(18)
    expect(manifest.cases.some((entry) => gaCatalogIds().includes(entry.id))).toBe(false)
  })

  test("covers every GA delivery transition and compatibility acceptance category", () => {
    expect(GA_ENROLLMENT_CASES.map((entry) => entry.category)).toEqual(REQUIRED_ENROLLMENT_CATEGORIES)
    expect(GA_COMPATIBILITY_CASES.map((entry) => entry.category)).toEqual(REQUIRED_COMPATIBILITY_CATEGORIES)
    for (const entry of GA_ENROLLMENT_CASES) {
      expect(entry.executionModes).toContain("fixture")
      expect(entry.executionModes).toContain("cloud-api")
    }
    expect(GA_COMPATIBILITY_CASES.find((entry) => entry.id === "COMPAT-02-neutral-unassigned")?.executionModes).toContain(
      "cloud-api",
    )
    expect(GA_EXECUTION_MODES.map((entry) => entry.id)).toEqual(["fixture", "cloud-api"])
    expect(GA_EXECUTION_MODES.find((entry) => entry.id === "cloud-api")?.env).toContain(
      "KILO_E2E_CLOUD_API_TOKEN",
    )
  })

  test("selects GA groups and individual IDs without altering the v1 catalog", () => {
    expect(listManagedPolicyGaCases(["GA"]).map((entry) => entry.id)).toEqual(
      GA_ENROLLMENT_CASES.map((entry) => entry.id),
    )
    expect(listManagedPolicyGaCases(["COMPAT-01-"]).map((entry) => entry.id)).toEqual([
      "COMPAT-01-old-client-refusal",
    ])
    expect(listManagedPolicyGaCases(["GA-07-lock-only"]).map((entry) => entry.id)).toEqual(["GA-07-lock-only"])
  })

  test("pinned schema-1-only controls match the documented compatibility outcomes", () => {
    for (const entry of GA_COMPATIBILITY_CASES) {
      for (const step of entry.steps) {
        if (step.response === "outage") continue
        for (const control of GA_COMPAT_CONTROL_IDS) {
          const expected = step.expect.controls?.[control]
          if (!expected) continue
          expect(classifyCompatControl(control, step.response)).toEqual(expected)
        }
      }
    }
    expect(
      classifyCompatControl("v1-7.9.0", "pre-fix-unassigned-managed-empty"),
    ).toEqual({ outcome: "update-required", message: GA_UPDATE_REQUIRED_MESSAGE })
    expect(classifyCompatControl("v2-prefix", "pre-fix-unassigned-managed-empty")).toEqual({
      outcome: "update-required",
      message: GA_UPDATE_REQUIRED_MESSAGE,
    })
    expect(classifyCompatControl("v1-7.9.0", "neutral-unassigned-v1")).toEqual({ outcome: "neutral" })
    expect(classifyCompatControl("v2-prefix", "neutral-unassigned-v1")).toEqual({ outcome: "neutral" })
    expect(classifyCompatControl("v1-7.9.0", "managed-v1")).toEqual({ outcome: "managed", empty: false })
    expect(classifySchemaOneReader({ status: 200, body: { schema_version: 1, managed: false, policy: [] } })).toEqual({
      outcome: "unavailable",
      reason: "invalid-response",
    })
    expect(classifySchemaOneReader({ status: 200, body: { schema_version: 1, managed: true } })).toEqual({
      outcome: "unavailable",
      reason: "invalid-response",
    })
  })

  test("fixture rejects duplicate os query parameters", async () => {
    const { fixture, dispose } = gaFixture()
    try {
      fixture.setCompatibilityResponse("neutral-unassigned-v1")
      const token = await issueGaToken(fixture, organizationID)
      const response = await fetch(
        `${fixture.serverBase}/api/organizations/${organizationID}/policy/permission?os=linux&os=invalid`,
        { headers: { authorization: `Bearer ${token.access_token}` } },
      )
      expect(response.status).toBe(400)
    } finally {
      dispose()
    }
  })

  test("fixture serves every compatibility wire response and outage exactly", async () => {
    for (const entry of GA_COMPATIBILITY_CASES) {
      for (const step of entry.steps) {
        const { fixture, dispose } = gaFixture()
        try {
          fixture.setCompatibilityResponse(step.response)
          const token = await issueGaToken(fixture, organizationID)
          const policy = await fetchGaPolicy(fixture, token.access_token, organizationID)
          if (step.response === "outage") {
            expect(policy.response.status).toBe(503)
            continue
          }
          const wire = wireResponse(step.response)
          expect(policy.response.status).toBe(wire.status)
          if (wire.status !== 200) continue
          expect(policy.response.headers.get("etag")).toBe(wire.etag ?? null)
          expect(policy.body).toEqual(wire.body)
          if (step.response === "neutral-unassigned-v1") {
            const profile = await fetchGaProfile(fixture, token.access_token)
            expect(profile.body.clientContext).toMatchObject({
              status: "available",
              organizations: [{ id: organizationID, managed: false }],
              lockedOrganizationId: null,
            })
          }
        } finally {
          dispose()
        }
      }
    }
  })

  test("unavailable message constant matches the strict policy failure copy", () => {
    expect(GA_UNAVAILABLE_MESSAGE).toContain("could not be verified")
  })
})
