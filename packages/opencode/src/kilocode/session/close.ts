import { Schema } from "effect"
import { SessionID, type MessageID } from "@/session/schema"
import { KiloSessionEvent, type KiloSessionCloseReason } from "./event"

type Model = { providerID: string; modelID: string; variant?: string }

type Attribution = {
  turnId?: MessageID
  requestedModel?: Model
  isAuto?: boolean
  continuationIds?: MessageID[]
}

type Close = Attribution & { sessionID: SessionID; parentID?: SessionID; reason: KiloSessionCloseReason }

// Session ingest limits: message IDs must fit its 64-byte cursor ID, and a close carries at most 64 continuation IDs.
const LIMIT = 64
const reason = Schema.is(KiloSessionEvent.TurnClose.properties.fields.reason)
// Same session ID rule as the legacy event and session import, so a relayed close keeps any ID the local bus accepts.
const session = Schema.is(SessionID)
const encoder = new TextEncoder()
// Optional close fields a hosted native close keeps only when valid.
const FIELDS = ["parentID", "turnId", "requestedModel", "isAuto", "continuationIds"] as const

/** Session ingest cursor ID rule: the given stem, no `/` or U+0000, at most 64 UTF-8 bytes once JSON-escaped. */
function key(value: unknown, stem: string) {
  if (typeof value !== "string") return false
  // Every UTF-16 code unit escapes to at least one UTF-8 byte, so longer strings can never fit.
  if (value.length > LIMIT) return false
  if (!value.startsWith(stem) || value.includes("/") || value.includes("\u0000")) return false
  return encoder.encode(JSON.stringify(value).slice(1, -1)).length <= LIMIT
}

const message = (value: unknown): value is MessageID => key(value, "msg")

/** Session ingest model rule: 1 to 256 UTF-16 code units, no C0, DEL or C1 control characters, no lone surrogates. */
function text(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 256) return false
  return ![...value].some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff)
  })
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function model(value: unknown): Model | undefined {
  if (!record(value) || !text(value.providerID) || !text(value.modelID)) return undefined
  return {
    providerID: value.providerID,
    modelID: value.modelID,
    ...(text(value.variant) ? { variant: value.variant } : {}),
  }
}

function list(value: unknown) {
  if (!Array.isArray(value) || value.length > LIMIT) return undefined
  // Index reads after the count check make holes explicit, since every() and spread treat them differently.
  const ids = Array.from({ length: value.length }, (_, index) => value[index])
  if (!ids.every(message)) return undefined
  return ids
}

export namespace KiloSessionClose {
  /** Drops each attribution field session ingest would reject, so one invalid hint never costs the others. */
  export function hints(input: unknown): Attribution {
    if (!record(input)) return {}
    const requested = model(input.requestedModel)
    const ids = list(input.continuationIds)
    return {
      ...(message(input.turnId) ? { turnId: input.turnId } : {}),
      ...(requested ? { requestedModel: requested } : {}),
      ...(typeof input.isAuto === "boolean" ? { isAuto: input.isAuto } : {}),
      ...(ids ? { continuationIds: ids } : {}),
    }
  }

  /**
   * Normalizes untrusted close properties: undefined when the session ID or reason is invalid,
   * otherwise the close with only the valid optional fields. Never throws on decoded JSON or plain event objects.
   */
  export function bound(input: unknown): Close | undefined {
    if (!record(input) || !session(input.sessionID) || !reason(input.reason)) return undefined
    return {
      sessionID: input.sessionID,
      ...(session(input.parentID) ? { parentID: input.parentID } : {}),
      reason: input.reason,
      ...hints(input),
    }
  }

  /** Session ingest upload route session ID rule: starts with `ses_`, exactly 30 UTF-16 code units including the prefix. */
  export function uploadable(id: string) {
    return id.length === 30 && id.startsWith("ses_")
  }

  /**
   * Normalizes a relayed remote close before it reaches the local bus; other payloads pass through, invalid closes are dropped.
   * A close is rebuilt from the legacy envelope fields only. The legacy SSE contract requires a string event ID, so a
   * string ID is kept as is and a close with a missing or non-string ID is dropped.
   */
  export function relay(payload: unknown) {
    if (!record(payload) || payload.type !== KiloSessionEvent.TurnClose.type) return payload
    if (typeof payload.id !== "string") return undefined
    const close = bound(payload.properties)
    if (!close) return undefined
    return {
      id: payload.id,
      type: KiloSessionEvent.TurnClose.type,
      properties: close,
    }
  }

  /**
   * Normalizes a close in the hosted native shape, `{ type, properties }` with an optional `id`; other payloads pass
   * through. A close whose session ID or reason is invalid is dropped. Otherwise the event is kept as sent, minus an
   * invalid `parentID` or attribution field (and an invalid `requestedModel` variant). Fields are checked one by one
   * and the input object is returned when none is invalid, so a valid close keeps its exact bytes, whatever its field
   * order or spacing. Native closes carry no event ID, so none is required; a non-string `id` is removed.
   */
  export function native(payload: unknown) {
    if (!record(payload) || payload.type !== KiloSessionEvent.TurnClose.type) return payload
    const close = bound(payload.properties)
    if (!close || !record(payload.properties)) return undefined
    const properties: Record<string, unknown> = { ...payload.properties }
    const valid: Record<string, unknown> = close
    const changed = FIELDS.filter((key) => {
      if (!(key in properties)) return false
      if (valid[key] === undefined) {
        delete properties[key]
        return true
      }
      const value = properties[key]
      const model = valid[key]
      if (key !== "requestedModel" || !record(value) || !record(model)) return false
      // The model is kept as sent only when it has no other keys and any variant is valid.
      const kept = Object.keys(model)
      if (Object.keys(value).every((name) => kept.includes(name))) return false
      properties[key] = valid[key]
      return true
    })
    const id = "id" in payload && typeof payload.id !== "string"
    if (changed.length === 0 && !id) return payload
    const event: Record<string, unknown> = { ...payload, properties }
    if (id) delete event.id
    return event
  }

  /** One tracker per prompt loop, never shared with queued turns or child sessions. */
  export function track() {
    let start: { id: MessageID; model: unknown } | undefined
    let overflow = false
    const ids = new Set<MessageID>()
    return {
      // Stored messages are cast rather than decoded, so the model is checked only when the close is built.
      observe(user: { id: MessageID; model: unknown }) {
        start ??= { id: user.id, model: record(user.model) ? { ...user.model } : undefined }
        if (user.id === start.id || ids.has(user.id)) return
        if (ids.size >= LIMIT) {
          overflow = true
          return
        }
        ids.add(user.id)
      },
      snapshot(): Attribution {
        if (!start) return {}
        const requested = model(start.model)
        return hints({
          turnId: start.id,
          requestedModel: requested,
          isAuto: requested ? requested.providerID === "kilo" && requested.modelID.startsWith("kilo-auto/") : undefined,
          continuationIds: overflow ? undefined : [...ids],
        })
      },
    }
  }
}
