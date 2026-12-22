import { expect, test } from "bun:test"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import * as Managed from "../../../src/kilocode/permission/managed"
import type { PolicyState } from "../../../src/kilocode/permission/managed-context"
import contract from "../../../../kilo-gateway/test/fixtures/permission-policy-v2.json"

function state(): PolicyState {
  const policy = MemberPolicySchema.parse(contract.responses.find((item) => item.id === "shared-managed")?.data)
  if (!policy.managed) throw new Error("Expected a managed policy")
  return {
    policy,
    status: "active",
    organization: policy.organization_id,
    scope: "scope",
    stamp: "stamp",
    unrestricted: false,
    expiresAt: Infinity,
    matchesBearer: () => true,
    locked: false,
  }
}

test("approval separates organization policy ask from manual-only and local requests", () => {
  const active = state()
  const revision = active.status === "active" ? active.policy.revision : 0

  expect(Managed.approval(active, { ask: true, manual: false })).toEqual({
    provenance: "organization_policy",
    capabilities: { always: false, automatic: false },
    revalidation: { revision },
  })
  expect(Managed.approval(active, { ask: false, manual: true })).toEqual({
    provenance: "organization_manual",
    capabilities: { always: true, automatic: false },
    revalidation: { revision },
  })
  expect(Managed.approval(active, { ask: false, manual: false })).toEqual({
    provenance: "local",
    capabilities: { always: true, automatic: true },
  })
  expect(Managed.approval(active, { ask: false, manual: false, operation: "read_mcp_resource" })).toEqual({
    provenance: "local",
    capabilities: { always: true, automatic: true },
    revalidation: { revision },
  })
})

test("approval keeps managed ask dominant over manual-only restrictions", () => {
  const active = state()
  const revision = active.status === "active" ? active.policy.revision : 0
  expect(Managed.approval(active, { ask: true, manual: true })).toEqual({
    provenance: "organization_policy",
    capabilities: { always: false, automatic: false },
    revalidation: { revision },
  })
})

test("an inactive policy does not attach revalidation", () => {
  const personal: PolicyState = { status: "personal" }
  expect(Managed.approval(personal, { ask: false, manual: false })).toEqual({
    provenance: "local",
    capabilities: { always: true, automatic: true },
  })
})
