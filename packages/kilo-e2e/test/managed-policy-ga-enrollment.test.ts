import { describe, expect, test } from "bun:test"
import { GA_ENROLLMENT_CASES } from "../src/managed-policy/ga"
import type { GaEnrollmentClientObservation } from "../src/managed-policy/ga"
import { fetchGaPolicy, fetchGaProfile, gaFixture, gaOrganization, issueGaToken } from "./managed-policy-ga-support"

function organizationEntries(context: Record<string, unknown>) {
  const organizations = context.organizations
  if (!Array.isArray(organizations)) throw new Error("Expected client context organizations")
  return organizations as Array<{ id: string; managed: boolean }>
}

function assertClient(
  expectation: GaEnrollmentClientObservation,
  context: Record<string, unknown>,
  document: Record<string, unknown>,
  organizationId: string,
) {
  if (expectation.outcome === "neutral") {
    expect(document).toMatchObject({ schema_version: 1, managed: false, policy: {} })
    return
  }
  if (expectation.outcome === "managed") {
    expect(document).toMatchObject({ schema_version: 2, managed: true })
    const policy = document.policy as Record<string, unknown>
    expect(Object.keys(policy).length === 0).toBe(expectation.empty)
    return
  }
  expect(context.status).toBe("locked_elsewhere")
  expect(context.lockedOrganizationId).toBeDefined()
  expect(context.lockedOrganizationId).not.toBeNull()
  expect(context.lockedOrganizationId).not.toBe(organizationId)
  expect(context.lockedOrganization).toBeDefined()
}

describe("Enterprise GA enrollment catalog", () => {
  for (const entry of GA_ENROLLMENT_CASES) {
    test(`${entry.id}: ${entry.title}`, async () => {
      const { fixture, dispose } = gaFixture(entry.fixture)
      try {
        let revision = fixture.setEnrollment(entry.initial)
        let previousEtag: string | undefined
        let lastDocument: Record<string, unknown> | undefined
        for (const step of entry.steps) {
          if (step.mutation) {
            const next = fixture.applyGaMutation(step.mutation)
            expect(next).toBeGreaterThan(revision)
            revision = next
          }
          const organizationKey = step.tokenOrganization ?? "primary"
          const organizationId = gaOrganization(organizationKey)
          const token = await issueGaToken(fixture, organizationId)
          const profile = await fetchGaProfile(fixture, token.access_token)
          expect(profile.response.status).toBe(200)
          expect(profile.response.headers.get("cache-control")).toContain("no-store")
          const context = profile.body.clientContext as Record<string, unknown>
          expect(context.status).toBe(step.expect.profile.status)
          expect(
            organizationEntries(context).map((item) => ({
              id: item.id === gaOrganization("primary") ? "primary" : "second",
              managed: item.managed,
            })),
          ).toEqual(step.expect.profile.organizations)
          expect(context.lockedOrganizationId).toBe(
            step.expect.profile.lockedOrganizationId
              ? gaOrganization(step.expect.profile.lockedOrganizationId)
              : null,
          )
          if (step.expect.profile.lockedOrganizationId) {
            expect(context.lockedOrganization).toMatchObject({ status: "available" })
          }

          const policy = await fetchGaPolicy(fixture, token.access_token, organizationId, previousEtag)
          expect(policy.response.headers.get("content-type")).toContain(
            "application/vnd.kilo.permission-policy+json",
          )
          if (previousEtag && step.expect.policy.revalidate === "304") {
            expect(policy.response.status).toBe(304)
          } else {
            expect(policy.response.status).toBe(step.expect.policy.status)
          }
          const etag = policy.response.headers.get("etag") ?? ""
          expect(etag).toMatch(/^"[\x21\x23-\x7e]+"$/)
          if (step.expect.policy.revalidate === "200" && previousEtag) {
            expect(etag).not.toBe(previousEtag)
          }
          previousEtag = etag
          if (policy.response.status === 200 && policy.body) {
            lastDocument = policy.body
            expect(policy.body.organization_id).toBe(organizationId)
            expect(policy.body.schema_version).toBe(step.expect.policy.schemaVersion)
            expect(policy.body.managed).toBe(step.expect.policy.managed)
            if (step.expect.policy.empty !== undefined) {
              const document = policy.body.policy as Record<string, unknown>
              expect(Object.keys(document).length === 0).toBe(step.expect.policy.empty)
            }
          }
          if (!lastDocument) throw new Error("Expected a policy document")
          assertClient(step.expect.client, context, lastDocument, organizationId)
        }
      } finally {
        dispose()
      }
    })
  }
})
