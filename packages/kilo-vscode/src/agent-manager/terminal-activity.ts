import { KiloTerminalActivityRpc } from "@opencode/schema/kilocode/terminal-activity"
import type { AgentManagerConnection } from "./connection"
import { getErrorMessage } from "./errors"

export function terminalActivity(input: {
  connection: AgentManagerConnection
  ptyFor: (id: string) => { ptyID: string; directory: string } | undefined
  post: (states: Record<string, KiloTerminalActivityRpc.State>) => void
  log: (message: string) => void
}) {
  let pending = false
  let failure: string | undefined
  return async (ids: string[]) => {
    if (pending) return
    const targets = ids.flatMap((id) => {
      const pty = input.ptyFor(id)
      return pty ? [{ id, ...pty }] : []
    })
    const first = targets[0]
    if (!first) return input.post({})
    pending = true
    try {
      const client = await input.connection.client()
      const result = await client
        .rpc(KiloTerminalActivityRpc.Definition)
        .snapshot(
          { ids: targets.map(({ ptyID }) => ptyID) },
          { location: { directory: first.directory }, signal: AbortSignal.timeout(3_000) },
        )
      failure = undefined
      // An in-flight snapshot for an old PTY never labels its replacement.
      input.post(
        Object.fromEntries(
          targets.flatMap(({ id, ptyID }) => {
            const state = result[ptyID]
            return state && input.ptyFor(id)?.ptyID === ptyID ? [[id, state]] : []
          }),
        ),
      )
    } catch (error) {
      // Cold or older servers may not have the activity plugin. Never hold the last status on failure.
      const message = getErrorMessage(error)
      if (message !== failure) input.log(`Terminal activity snapshot unavailable: ${message}`)
      failure = message
      input.post({})
    } finally {
      pending = false
    }
  }
}
