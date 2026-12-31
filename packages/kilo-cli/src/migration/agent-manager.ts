// The Agent Manager worktrees of a Kilo v1 machine, read from each known project's `.kilo/agent-manager.json`, the
// file v1 and v2 share (Decision, 2026-12-11). After the move, v2's Agent Manager drops every session the store doesn't
// have from that file, so a worktree whose sessions weren't moved keeps its files but loses their conversation
// (Decision, 2026-12-14). `inspect` counts those worktrees and the report names them. This only reads the files.
export * as MigrationAgentManager from "./agent-manager"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Schema } from "effect"
import { readFile } from "node:fs/promises"
import path from "node:path"

/** One Agent Manager worktree and the v1 sessions its project's file puts in it. */
export type Worktree = {
  readonly project: string
  readonly path: string
  readonly branch?: string
  readonly sessions: readonly string[]
}

/** A project's Agent Manager file. */
export function file(project: string) {
  return path.join(project, ".kilo", "agent-manager.json")
}

// Only what this reads; the rest of the file (sections, tabs, settings) is left to the Agent Manager.
const State = Schema.Struct({
  worktrees: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ path: Schema.String, branch: Schema.optional(Schema.String) })),
  ),
  sessions: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ worktreeId: Schema.optional(Schema.NullOr(Schema.String)) })),
  ),
})

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(State))

/**
 * The worktrees of `projects` that hold at least one session of `known` (the v1 store's sessions), in project order. A
 * file that is missing or can't be read counts as no worktrees: the Agent Manager can't load it either.
 */
export async function worktrees(projects: readonly string[], known: ReadonlySet<string>): Promise<Worktree[]> {
  const found: Worktree[] = []
  // A bounded number of projects at a time: a machine can know hundreds.
  for (let index = 0; index < projects.length; index += 32) {
    const batch = await Promise.all(projects.slice(index, index + 32).map((project) => read(project, known)))
    found.push(...batch.flat())
  }
  return found
}

async function read(project: string, known: ReadonlySet<string>): Promise<Worktree[]> {
  const text = await readFile(file(project), "utf8").catch(() => undefined)
  const state = text === undefined ? undefined : decode(text)
  if (state?._tag !== "Some") return []
  const sessions = Object.entries(state.value.sessions ?? {}).filter(([id]) => known.has(id))
  return Object.entries(state.value.worktrees ?? {}).flatMap(([id, worktree]) => {
    const inside = sessions.filter(([, session]) => session.worktreeId === id).map(([sessionID]) => sessionID)
    if (inside.length === 0) return []
    return [{ project, path: worktree.path, ...(worktree.branch ? { branch: worktree.branch } : {}), sessions: inside }]
  })
}

/** The worktrees with at least one session `moved` says wasn't moved, each with how many weren't. */
export function left(worktrees: readonly Worktree[], moved: (sessionID: string) => boolean): KiloMigrationRpc.LeftWorktree[] {
  return worktrees.flatMap((worktree) => {
    const behind = worktree.sessions.filter((id) => !moved(id)).length
    if (behind === 0) return []
    return [
      {
        project: worktree.project,
        path: worktree.path,
        ...(worktree.branch ? { branch: worktree.branch } : {}),
        sessions: behind,
      },
    ]
  })
}
