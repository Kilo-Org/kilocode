import { KiloTerminalActivityRpc } from "@opencode/schema/kilocode/terminal-activity"
import type { AgentManagerConnection } from "./connection"
import { getErrorMessage } from "./errors"

export function terminalActivity(input: {
  connection: Pick<AgentManagerConnection, "client">
  ptyFor: (id: string) => { ptyID: string; directory: string } | undefined
  post: (states: Record<string, KiloTerminalActivityRpc.State>) => void
  log: (message: string) => void
}) {
  let pending = false
  let failures = new Set<string>()
  return async (ids: string[]) => {
    if (pending) return
    const targets = ids.flatMap((id) => {
      const pty = input.ptyFor(id)
      return pty ? [{ id, ...pty }] : []
    })
    if (targets.length === 0) return input.post({})
    const groups = new Map<string, typeof targets>()
    for (const target of targets) {
      const group = groups.get(target.directory)
      if (group) group.push(target)
      else groups.set(target.directory, [target])
    }
    pending = true
    const errors = new Set<string>()
    const failed = (error: unknown) => {
      const message = getErrorMessage(error)
      if (!failures.has(message) && !errors.has(message))
        input.log(`Terminal activity snapshot unavailable: ${message}`)
      errors.add(message)
    }
    try {
      const client = await input.connection.client()
      const rpc = client.rpc(KiloTerminalActivityRpc.Definition)
      const signal = AbortSignal.timeout(3_000)
      const batches = Array.from(groups).flatMap(([directory, targets]) =>
        Array.from({ length: Math.ceil(targets.length / 100) }, (_, i) => ({
          directory,
          group: targets.slice(i * 100, i * 100 + 100),
        })),
      )
      const snapshots = await Promise.all(
        batches.map(async ({ directory, group }) => {
          const result = await rpc
            .snapshot({ ids: group.map(({ ptyID }) => ptyID) }, { location: { directory }, signal })
            .catch(failed)
          if (!result) return []
          return group.flatMap(({ id, ptyID }) => {
            const state = result[ptyID]
            return state ? [{ id, ptyID, directory, state }] : []
          })
        }),
      )
      // An in-flight snapshot for an old PTY never labels its replacement.
      input.post(
        Object.fromEntries(
          snapshots.flat().flatMap(({ id, ptyID, directory, state }) => {
            const current = input.ptyFor(id)
            return current?.ptyID === ptyID && current.directory === directory ? [[id, state]] : []
          }),
        ),
      )
    } catch (error) {
      failed(error)
      input.post({})
    } finally {
      failures = errors
      pending = false
    }
  }
}
