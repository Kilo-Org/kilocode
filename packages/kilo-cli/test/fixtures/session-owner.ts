import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Job } from "@opencode/core/job"
import { ProjectTable } from "@opencode/core/project/sql"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionRestart } from "@opencode/core/session/execution/restart"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionRunner } from "@opencode/core/session/runner/index"
import { SessionRunnerLLM } from "@opencode/core/session/runner/llm"
import { SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { SubagentJob } from "@opencode/core/session/subagent-job"
import { Project } from "@opencode/schema/project"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import path from "node:path"
import { tempGlobalLayer } from "../../../core/test/fixture/global"
import { offlineModels } from "../../../core/test/fixture/models"
import { SessionOwnership } from "../../src/session-ownership"

export const parent = Session.ID.make("ses_parent")
export const child = Session.ID.make("ses_child")
export const idle = Session.ID.make("ses_idle")

export function boot(root: string, drain: (id: Session.ID) => Effect.Effect<void>) {
  return Effect.gen(function* () {
    const context = yield* Layer.build(
      AppNodeBuilder.build(
        LayerNode.group([
          Database.node,
          SessionExecution.node,
          SessionRestart.node,
          SessionStore.node,
          Job.node,
          SessionProjector.node,
        ]),
        [
          ...SessionOwnership.overrides,
          offlineModels,
          Global.node.replace(tempGlobalLayer),
          Bus.node.replace(Bus.configured({ persist: true })),
          Database.node.replace(Database.configured({ path: path.join(root, "shared.db") })),
          SessionRunnerLLM.node.replace(
            Layer.succeed(SessionRunner.Service, {
              drain: ({ sessionID }) => drain(sessionID).pipe(Effect.as(SessionRunner.DrainResult.Complete())),
            }),
          ),
        ],
      ),
    )
    return {
      db: Context.get(context, Database.Service).db,
      execution: Context.get(context, SessionExecution.Service),
      restart: Context.get(context, SessionRestart.Service).resumeSuspendedSessions,
      store: Context.get(context, SessionStore.Service),
      jobs: Context.get(context, Job.Service),
    }
  })
}

export function seed(root: string, host: Effect.Success<ReturnType<typeof boot>>) {
  return Effect.gen(function* () {
    yield* host.db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make(root), sandboxes: [] })
      .run()
    yield* host.db
      .insert(SessionTable)
      .values(
        [parent, child, idle].map((id) => ({
          id,
          project_id: Project.ID.global,
          directory: root,
          slug: id,
          version: "test",
          parent_id: id === child ? parent : null,
        })),
      )
      .run()
  })
}

if (import.meta.main) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const root = process.argv[2]!
      const started = new Set<Session.ID>()
      const host = yield* boot(root, (id) =>
        Effect.gen(function* () {
          started.add(id)
          if (started.size === 2) process.send?.("ready")
          yield* Effect.never
        }),
      )
      yield* seed(root, host)
      yield* host.jobs.start({
        id: "image",
        type: "image",
        background: true,
        run: Effect.never,
        recovery: { kind: "image", sessionID: idle, path: "image.png", model: "fixture" },
      })
      yield* SubagentJob.start(host.jobs, host.execution, {
        kind: "subagent",
        childSessionID: child,
        parentSessionID: parent,
        agent: "fixture",
        description: "work",
      })
      yield* host.execution.resume(parent)
    }).pipe(Effect.scoped),
  )
}
