// kilocode_change - new file
import { Server, type Listener } from "@/server/server"

/**
 * Owns the TUI worker's managed sign-in listener. Exactly one listener exists at a time: a start
 * stops the current one before it binds, and a listener becomes current only after its bind
 * succeeds. A failed bind therefore leaves nothing listening and nothing current, and reaches the
 * caller as a retryable failure instead of a stale URL.
 */
export function createManagedListener(listen: () => Promise<Listener> = () => Server.listenEphemeralLoopback()) {
  let current: Listener | undefined

  async function stop() {
    const previous = current
    current = undefined
    if (previous) await previous.stop(true)
  }

  return {
    async start() {
      await stop()
      const next = await listen()
      current = next
      return { url: next.url.toString() }
    },
    stop,
  }
}
