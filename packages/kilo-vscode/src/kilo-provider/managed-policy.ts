import type { KiloClient, PermissionManagedState } from "@kilocode/sdk/v2/client"
import type { KiloConnectionService } from "../services/cli-backend/connection-service"
import { accountScope } from "./account-generation"

export async function readPolicy(client: KiloClient, directory: string, signal?: AbortSignal) {
  try {
    const timeout = AbortSignal.timeout(5_000)
    const result = await client.permission.policy(
      { directory },
      { throwOnError: true, signal: signal ? AbortSignal.any([timeout, signal]) : timeout },
    )
    return result.data
  } catch {
    return undefined
  }
}

export type PolicySummary = {
  status: PermissionManagedState["status"]
  reason?: Extract<PermissionManagedState, { status: "unavailable" }>["reason"]
}

export function policySummary(policy: PermissionManagedState | undefined): PolicySummary | undefined {
  if (!policy) return undefined
  if (policy.status === "unavailable") return { status: policy.status, reason: policy.reason }
  return { status: policy.status }
}

export function byok(policy: PermissionManagedState | undefined) {
  if (policy?.status === "personal" || policy?.status === "disabled") return "allowed"
  if (policy?.status === "active") {
    return policy.client_configuration?.disable_client_byok ? "restricted" : "allowed"
  }
  return "unavailable"
}

export const byokUnavailable = "Local provider access needs a verified account and permission policy."

export function byokError(status: ReturnType<typeof byok>) {
  if (status === "unavailable") return byokUnavailable
  if (status === "restricted") {
    return "Your organization disables local provider credentials. Use an organization model instead."
  }
}

export function policyScope(connection: KiloConnectionService) {
  const get = () => {
    try {
      return connection.getClient()
    } catch {
      return undefined
    }
  }
  const scope = accountScope()
  const client = get()
  return {
    client,
    current: () => scope !== undefined && scope === accountScope() && !!client && get() === client,
  }
}
