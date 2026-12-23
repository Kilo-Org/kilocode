import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { ConfigProtection } from "./config-paths"

export function reconcile(
  info: PermissionV1.Request,
  next: { approval: PermissionV1.RequestApproval; always: readonly string[] },
): PermissionV1.Request {
  const base = { ...info }
  delete base.managed
  const metadata = { ...info.metadata }
  if (next.approval.capabilities.always) delete metadata[ConfigProtection.DISABLE_ALWAYS_KEY]
  else metadata[ConfigProtection.DISABLE_ALWAYS_KEY] = true
  return {
    ...base,
    always: next.always,
    ...(!next.approval.capabilities.automatic && next.approval.revalidation !== undefined
      ? { managed: { revision: next.approval.revalidation.revision } }
      : {}),
    metadata,
    approval: next.approval,
  }
}
