export type PermissionApproval = {
  provenance: "organization_policy" | "organization_manual" | "local"
  capabilities: { always: boolean; automatic: boolean }
  revalidation?: { revision: number }
}

export function permissionApproval(request: {
  approval?: PermissionApproval
  managed?: { revision: number }
}): PermissionApproval {
  if (request.approval) return request.approval
  if (request.managed) {
    return {
      provenance: "organization_policy",
      capabilities: { always: false, automatic: false },
      revalidation: { revision: request.managed.revision },
    }
  }
  return { provenance: "local", capabilities: { always: true, automatic: true } }
}
