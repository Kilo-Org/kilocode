import { Context, Effect } from "effect"
import type { State } from "@/mcp"
import { release } from "./cleanup"

// Internal to the ACP adapter and its local server. No header means a normal workspace registration.
export const header = "x-kilo-acp-session"
export const Current = Context.Reference<string | undefined>("~kilo/McpSession", {
  defaultValue: () => undefined,
})

export function registration(workspace: State, id?: string): State {
  if (!id) return workspace
  const sessions = (workspace.sessions ??= new Map())
  const existing = sessions.get(id)
  if (existing) return existing
  const state: State = { config: {}, status: {}, clients: {}, defs: {}, instructions: {} }
  sessions.set(id, state)
  return state
}

// Overlay only at read time. Even a failed session registration must shadow a
// same-named workspace server, otherwise a call could use the wrong credentials.
export function view(workspace: State, id?: string): State {
  const local = id && workspace.sessions?.get(id)
  if (!local) return workspace
  const merge = <T>(shared: Record<string, T>, own: Record<string, T>) => {
    const result = { ...shared }
    for (const name of Object.keys(local.config)) delete result[name]
    return { ...result, ...own }
  }
  return {
    sessionConfig: local.config,
    config: merge(workspace.config, local.config),
    status: merge(workspace.status, local.status),
    clients: merge(workspace.clients, local.clients),
    defs: merge(workspace.defs, local.defs),
    instructions: merge(workspace.instructions, local.instructions),
  }
}

export function disconnect(
  workspace: State,
  id: string,
  name: string,
  descendants: (pid: number) => Effect.Effect<number[]>,
) {
  const local = workspace.sessions?.get(id)
  if (!local) return Effect.void
  const client = local.clients[name]
  delete local.clients[name]
  delete local.config[name]
  delete local.defs[name]
  delete local.status[name]
  delete local.instructions[name]
  if (!Object.keys(local.config).length) workspace.sessions?.delete(id)
  return client ? release({ clients: { [name]: client } }, descendants) : Effect.void
}

export function dispose(workspace: State, descendants: (pid: number) => Effect.Effect<number[]>) {
  const sessions = workspace.sessions
  delete workspace.sessions
  return Effect.forEach(sessions?.values() ?? [], (state) => release(state, descendants), { discard: true })
}
