import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import { pathKey } from "../project/paths"
import { sessionMissing } from "../prune-subagents"
import { settleMove } from "../session-move"
import type { ChildSource } from "./release"

/** Subscribe before admission. A running agent cannot wait for its own step to end. */
export async function moveWorker(p: ChildSource, client: OpenCodeClient, session: SessionInfo, directory: string, self: boolean) {
  const sessionID = session.id
  const target = pathKey(directory)
  const landed = Promise.withResolvers<boolean>()
  const admission = Promise.withResolvers<void>()
  const reconcile = async () => {
    // An unrelated cancellation can arrive before our move is visible in the inbox.
    await admission.promise
    const api = await p.lifecycleHost.client()
    const pending = await api.session.inbox.list({ sessionID })
    if (pending.some((item) => item.type === "move" && pathKey(item.payload.location.directory) === target)) return
    const current = await api.session.get({ sessionID })
    landed.resolve(pathKey(current.location.directory) === target)
  }
  const refresh = (retry = true) => {
    void reconcile().catch((error) => {
      if (sessionMissing(error)) return landed.resolve(false)
      // The move may already have landed offline. Retry once, then keep listening.
      if (retry) return refresh(false)
      p.lifecycleHost.log(error)
    })
  }
  const stop = p.connection.onEvent((event) => {
    if (event.type === "session.moved" && event.data.sessionID === sessionID)
      landed.resolve(pathKey(event.data.location.directory) === target)
    if (event.type === "session.deleted" && event.data.sessionID === sessionID) landed.resolve(false)
    if (event.type === "session.inbox.cancelled" && event.data.sessionID === sessionID) refresh()
  })
  const reconnect = p.connection.onState((status) => {
    if (status === "connected") refresh()
  })
  const dispose = () => {
    stop()
    reconnect()
  }
  try {
    await client.session.move({ sessionID, directory })
    admission.resolve()
  } catch (error) {
    dispose()
    throw error
  }
  if (self || !(await settleMove(client, session, directory)).landed) return { landed: landed.promise, dispose }
  dispose()
}
