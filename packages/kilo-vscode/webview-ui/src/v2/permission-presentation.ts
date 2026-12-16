import type { PermissionRequest } from "@opencode/client"
import { createMemo, type Accessor } from "solid-js"
import { canAutoApprove } from "../../../src/shared/auto-approve-eligibility"
import { createSettledValue } from "./settled-value"

// A missed event or unresponsive host must still leave the user a way to reply.
const AUTO_APPROVE_FALLBACK_MS = 5_000

/** Keep automatic replies out of the dock without changing the pending permissions used to gate actions. */
export function createPermissionPresentation(input: {
  session: Accessor<string | undefined>
  requests: Accessor<PermissionRequest[]>
  autoApprove: Accessor<boolean>
  failed: Accessor<readonly string[]>
}) {
  const manual = createMemo(() => {
    const requests = input.requests()
    if (!input.autoApprove()) return requests[0]
    const failed = input.failed()
    return requests.find((item) => !canAutoApprove(item)) ?? requests.find((item) => failed.includes(item.id))
  })
  const request = createMemo(() => manual() ?? input.requests()[0])
  const key = createMemo(() => {
    const item = request()
    return item ? JSON.stringify([input.session(), item.sessionID, item.id]) : undefined
  })
  const delay = createMemo(() => (request() && !manual() ? AUTO_APPROVE_FALLBACK_MS : 0))
  const settled = createSettledValue(key, delay, undefined)
  return createMemo(() => (!delay() || key() === settled() ? request() : undefined))
}
