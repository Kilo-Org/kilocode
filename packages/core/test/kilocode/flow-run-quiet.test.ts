import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Session } from "@opencode/schema/session"
import { SessionCompactionSubagents } from "../../src/session/compaction-subagents"
import type { SessionStore } from "../../src/session/store"

const info = (id: string, parentID?: string) =>
  Schema.decodeUnknownSync(Session.Info)({
    id,
    ...(parentID === undefined ? {} : { parentID }),
    projectID: "proj_fixture",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 2 },
    location: { directory: "/workspace" },
  })

test("compaction does not list a Flow run child with the source session's subagents", () =>
  Effect.gen(function* () {
    const parent = info("ses_parent")
    const flowRun = info("ses_flow_run_1", parent.id)
    const subagent = info("ses_subagent", parent.id)
    const sessions = new Map([parent, flowRun, subagent].map((session) => [session.id, session]))
    const store: Pick<SessionStore.Interface, "get" | "list"> = {
      list: (input) =>
        Effect.succeed(
          [...sessions.values()].filter((session) =>
            input?.parentID === null
              ? session.parentID === undefined
              : input?.parentID === undefined || session.parentID === input.parentID,
          ),
        ),
      get: (sessionID) => Effect.succeed(sessions.get(sessionID)),
    }
    const jobs = { runningBackground: Effect.succeed([]) }
    const entries = yield* SessionCompactionSubagents.collect(store, jobs, parent.id)
    expect(entries.map((entry) => entry.id)).toEqual([subagent.id])
  }).pipe(Effect.runPromise),
)
