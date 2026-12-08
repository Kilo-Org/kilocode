import type { MessageID } from "@/session/schema"

/** One tracker per prompt loop, never shared with queued turns or child sessions. */
export namespace KiloSessionClose {
  export function track() {
    let start: { id: MessageID; model: { providerID: string; modelID: string; variant?: string } } | undefined
    const ids = new Set<MessageID>()
    return {
      observe(user: { id: MessageID; model: { providerID: string; modelID: string; variant?: string } }) {
        start ??= { id: user.id, model: { ...user.model } }
        if (user.id !== start.id) ids.add(user.id)
      },
      snapshot() {
        if (!start) return {}
        return {
          turnId: start.id,
          requestedModel: { ...start.model },
          isAuto: start.model.providerID === "kilo" && start.model.modelID.startsWith("kilo-auto/"),
          continuationIds: [...ids],
        }
      },
    }
  }
}
