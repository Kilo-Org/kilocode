import type { ManagedPolicySummary } from "../types/messages"
import { COMPOSER } from "./session-model-store"
import { isPolicyRefusal, policyRefusalActive, transientErrorID, type TransientErrorKind } from "./session-errors"

export type TransientNotice = {
  id: string
  sessionID: string
  kind: TransientErrorKind
  message: string
  reason: string
}

export function createTransientErrors(input: {
  notices: () => Record<string, TransientNotice[]>
  set: (sessionID: string, notices: TransientNotice[]) => void
}) {
  return {
    clear(sessionID: string | undefined, kinds?: readonly TransientErrorKind[]) {
      if (!sessionID) return
      const current = input.notices()[sessionID]
      if (!current) return
      const next = kinds ? current.filter((notice) => !kinds.includes(notice.kind)) : []
      if (next.length !== current.length) input.set(sessionID, next)
    },
    applyPolicy(policy: ManagedPolicySummary | undefined) {
      if (!policy) return
      for (const sessionID of Object.keys(input.notices())) {
        const current = input.notices()[sessionID]
        if (!current) continue
        const next = current.filter(
          (notice) =>
            notice.kind !== "policy" || !isPolicyRefusal(notice.reason) || policyRefusalActive(notice.reason, policy),
        )
        if (next.length !== current.length) input.set(sessionID, next)
      }
    },
    add(sessionID: string, kind: TransientErrorKind, data: { message: string; reason: string }): boolean {
      if (!sessionID || sessionID === COMPOSER || sessionID.startsWith("cloud:")) return false
      const current = input.notices()[sessionID] ?? []
      input.set(sessionID, [
        ...current.filter((notice) => notice.kind !== kind),
        {
          id: transientErrorID(kind),
          sessionID,
          kind,
          message: data.message,
          reason: data.reason,
        },
      ])
      return true
    },
  }
}
