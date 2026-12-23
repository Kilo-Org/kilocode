import { expect, test } from "bun:test"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import * as Managed from "../../../src/kilocode/permission/managed"
import { reconcile } from "../../../src/kilocode/permission/approval"
import type { PolicyState } from "../../../src/kilocode/permission/managed-context"
import { SessionID } from "../../../src/session/schema"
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

test("blocked persistence clears the always capability for local approvals", () => {
  const active = state()
  expect(Managed.approval(active, { ask: false, manual: false }, true)).toEqual({
    provenance: "local",
    capabilities: { always: false, automatic: true },
  })
  expect(Managed.approval(active, { ask: false, manual: true }, true)).toEqual({
    provenance: "organization_manual",
    capabilities: { always: false, automatic: false },
    revalidation: { revision: active.status === "active" ? active.policy.revision : 0 },
  })
})

test("reconcile clears stale managed fields and metadata when approval capabilities change", () => {
  const base: PermissionV1.Request = {
    id: PermissionV1.ID.make("per_reconcile"),
    sessionID: SessionID.make("ses_reconcile"),
    permission: "bash",
    patterns: ["npm install"],
    metadata: { rules: ["npm *"] },
    always: ["npm *"],
    approval: { provenance: "local", capabilities: { always: true, automatic: true } },
  }
  const escalated = reconcile(base, {
    approval: {
      provenance: "organization_policy",
      capabilities: { always: false, automatic: false },
      revalidation: { revision: 9 },
    },
    always: [],
  })
  expect(escalated).toMatchObject({
    approval: {
      provenance: "organization_policy",
      capabilities: { always: false, automatic: false },
      revalidation: { revision: 9 },
    },
    managed: { revision: 9 },
    always: [],
    metadata: { rules: ["npm *"], disableAlways: true },
  })
  const restored = reconcile(escalated, {
    approval: { provenance: "local", capabilities: { always: true, automatic: true } },
    always: ["npm *"],
  })
  expect(restored.approval).toEqual({
    provenance: "local",
    capabilities: { always: true, automatic: true },
  })
  expect(restored.managed).toBeUndefined()
  expect(restored.always).toEqual(["npm *"])
  expect(restored.metadata).toEqual({ rules: ["npm *"] })
  const blocked = reconcile(base, {
    approval: { provenance: "local", capabilities: { always: false, automatic: true } },
    always: [],
  })
  expect(blocked).toMatchObject({
    approval: { provenance: "local", capabilities: { always: false, automatic: true } },
    always: [],
    metadata: { rules: ["npm *"], disableAlways: true },
  })
  const manual = reconcile(
    { ...base, metadata: { rules: ["npm *"], disableAlways: true, configProtected: true } },
    {
      approval: {
        provenance: "organization_manual",
        capabilities: { always: false, automatic: false },
        revalidation: { revision: 9 },
      },
      always: [],
    },
  )
  expect(manual).toMatchObject({
    managed: { revision: 9 },
    metadata: { rules: ["npm *"], disableAlways: true, configProtected: true },
  })
})
