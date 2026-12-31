import { resolveManagedPolicyContext, type ManagedPolicyContext } from "../context"
import type { PolicyMode } from "../types"
import { organizationID } from "./workspace"

export function activePolicyDoc(
  policy: Extract<PolicyMode, { kind: "document" }>,
  context?: ManagedPolicyContext,
) {
  const resolved = context ? resolveManagedPolicyContext(policy, context) : policy
  return {
    schema_version: 2,
    organization_id: organizationID,
    managed: true,
    policy: {
      ...(resolved.configuration ? { client_configuration: resolved.configuration } : {}),
      agent_permissions: {
        layers: resolved.layers?.length ? resolved.layers : [{ schema_version: 2 }],
      },
    },
  }
}
