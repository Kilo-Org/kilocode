import type { Message } from "../types/messages"
import type { ManagedPolicySummary } from "../types/messages/providers"

type Entry = { id: string; error?: Message["error"] }
type Error = NonNullable<Message["error"]>

export type TransientErrorKind = "policy" | "model"
export type PolicyRefusalReason =
  | "policy_update_required"
  | "policy_unavailable"
  | "policy_unauthorized"
  | "policy_invalid"

const TRANSIENT_PREFIX = "transient:"

const POLICY_REFUSALS = new Set<string>([
  "policy_update_required",
  "policy_unavailable",
  "policy_unauthorized",
  "policy_invalid",
] satisfies PolicyRefusalReason[])

const POLICY_STATE_REASON: Record<
  PolicyRefusalReason,
  Extract<ManagedPolicySummary, { status: "unavailable" }>["reason"]
> = {
  policy_update_required: "update-required",
  policy_unavailable: "unavailable",
  policy_unauthorized: "unauthorized",
  policy_invalid: "invalid",
}

export function isPolicyRefusal(reason: string | undefined): reason is PolicyRefusalReason {
  return !!reason && POLICY_REFUSALS.has(reason)
}

export function transientErrorID(kind: TransientErrorKind): string {
  return `${TRANSIENT_PREFIX}${kind}:${Date.now()}:${Math.random().toString(36).slice(2)}`
}

export function transientErrorKind(message: Message): TransientErrorKind | undefined {
  const id = message.sessionErrorID
  if (!id?.startsWith(TRANSIENT_PREFIX)) return undefined
  const kind = id.slice(TRANSIENT_PREFIX.length).split(":")[0]
  return kind === "policy" || kind === "model" ? kind : undefined
}

export function transientErrorReason(message: Message): string | undefined {
  const data = message.error?.data
  if (!data || typeof data !== "object") return undefined
  const reason = (data as Record<string, unknown>).reason
  return typeof reason === "string" ? reason : undefined
}

export function withoutTransientErrors(messages: Message[], kinds?: readonly TransientErrorKind[]) {
  return messages.filter((message) => {
    const kind = transientErrorKind(message)
    if (!kind) return true
    return kinds ? !kinds.includes(kind) : false
  })
}

export function policyRefusalActive(reason: string | undefined, policy: ManagedPolicySummary) {
  if (!isPolicyRefusal(reason)) return false
  if (policy.status !== "unavailable") return false
  return policy.reason === POLICY_STATE_REASON[reason]
}

export function resolvedPolicyErrors(messages: Message[], policy: ManagedPolicySummary | undefined) {
  if (!policy) return messages
  return messages.filter((message) => {
    if (transientErrorKind(message) !== "policy") return true
    const reason = transientErrorReason(message)
    if (!isPolicyRefusal(reason)) return true
    return policyRefusalActive(reason, policy)
  })
}

function sameError(a: Message, b: Message) {
  if (!a.error || !b.error || a.error.name !== b.error.name) return false
  if (a.parentID !== b.parentID) return false
  return JSON.stringify(a.error.data) === JSON.stringify(b.error.data)
}

export function withoutResolvedSessionErrors(current: Message[], incoming: Message[]) {
  const events = new Set(incoming.map((msg) => msg.sessionErrorID).filter((id): id is string => !!id))
  return current.filter((msg) => {
    if (!msg.sessionErrorID) return true
    if (events.has(msg.sessionErrorID)) return false
    return !incoming.some((next) => !next.sessionErrorID && sameError(msg, next))
  })
}

export function preserveSessionErrors(current: Message[], incoming: Message[]) {
  const ids = new Set(incoming.map((msg) => msg.id))
  const errors = withoutResolvedSessionErrors(current, incoming).filter((msg) => msg.sessionErrorID && !ids.has(msg.id))
  return [...incoming, ...errors]
}

export function errorIDs(messages: Entry[]) {
  return messages.filter((msg) => !!msg.error).map((msg) => msg.id)
}

export function visibleError(messages: Entry[], hidden: (id: string) => boolean): Error | undefined {
  return messages.find((msg) => msg.error && msg.error.name !== "MessageAbortedError" && !hidden(msg.id))?.error
}
