import type { RpcCallOptions } from "@opencode/client"
import { createSignal } from "solid-js"

export type SessionLocation = { location: NonNullable<RpcCallOptions["location"]> } | undefined

export function sessionLocation(directory: string | undefined): SessionLocation {
  return directory ? { location: { directory } } : undefined
}

const MAX_STORED_SESSIONS = 32

/**
 * One per-session store skeleton with version guards and LRU eviction, shared by the recap, review-graph,
 * and review-status stores. `retain` decides whether a read result should be stored.
 */
export function createSessionStore<T>(input: {
  readonly stored: (sessionID: string) => string | undefined
  readonly read: (sessionID: string, location: SessionLocation) => Promise<T | null | undefined>
  readonly retain: (value: T | null | undefined) => value is T
}) {
  const [items, setItems] = createSignal<ReadonlyMap<string, T>>(new Map())
  const versions = new Map<string, number>()

  const location = (sessionID: string): SessionLocation => sessionLocation(input.stored(sessionID))
  const version = (sessionID: string) => versions.get(sessionID) ?? 0

  const apply = (sessionID: string, next: T | null | undefined) => {
    setItems((current) => {
      const value = input.retain(next) ? next : undefined
      const existing = current.get(sessionID)
      if (!value && !existing) return current
      const updated = new Map(current)
      updated.delete(sessionID)
      if (value) {
        updated.set(sessionID, value)
        if (updated.size > MAX_STORED_SESSIONS) {
          const oldest = updated.keys().next().value
          if (oldest !== undefined) {
            updated.delete(oldest)
            versions.delete(oldest)
          }
        }
      }
      return updated
    })
  }

  const begin = (sessionID: string) => {
    const next = version(sessionID) + 1
    versions.delete(sessionID)
    versions.set(sessionID, next)
    if (versions.size > MAX_STORED_SESSIONS) {
      const oldest = versions.keys().next().value
      if (oldest !== undefined && oldest !== sessionID) versions.delete(oldest)
    }
    return next
  }

  const set = (sessionID: string, value: T | null | undefined) => {
    begin(sessionID)
    apply(sessionID, value)
  }

  const load = (sessionID: string) => {
    const start = version(sessionID)
    return input.read(sessionID, location(sessionID)).then(
      (value) => {
        if (version(sessionID) === start) apply(sessionID, value)
      },
      () => undefined,
    )
  }

  return {
    get: (sessionID: string) => items().get(sessionID),
    set,
    load,
    apply,
    begin,
    version,
    location,
  }
}
