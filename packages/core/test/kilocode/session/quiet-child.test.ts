import type { FileSystem } from "@opencode/core/filesystem"
import { Agent } from "@opencode/core/agent"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { KiloQuietChild } from "@opencode/core/kilocode/session/quiet-child"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import type { LocationServices } from "@opencode/core/location-services"
import { Model } from "@opencode/core/model"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionRunner } from "@opencode/core/session/runner/index"
import { SessionSchema } from "@opencode/core/session/schema"
import { SessionMessageTable, SessionTable } from "@opencode/core/session/sql"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { describe, expect, test } from "bun:test"
import { DateTime, Effect, Layer, LayerMap, Schema } from "effect"
import { testEffect } from "../../lib/effect"

const locationsLayer = () => {
  const runner = Layer.succeed(
    SessionRunner.Service,
    SessionRunner.Service.of({
      drain: () => Effect.succeed(SessionRunner.DrainResult.Complete()),
    }),
  )
  return Layer.effect(
    LocationServiceMap.Service,
    LayerMap.make(
      () =>
        // SAFETY: SessionExecution only reads SessionRunner.Service from the resolved location graph.
        runner as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
    ),
  )
}

const unhosted = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, SessionProjector.node, SessionExecution.node]), [
    LocationServiceMap.node.replace(locationsLayer()),
  ]),
)

const hosted = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, SessionProjector.node, SessionExecution.node]), [
    LocationServiceMap.node.replace(locationsLayer()),
    KiloQuietChild.override,
  ]),
)

const encodeMessage = Schema.encodeSync(SessionMessage.Info)

function seedSession(
  database: Database.Service["Service"],
  id: SessionSchema.ID,
  parentID?: SessionSchema.ID,
) {
  return Effect.gen(function* () {
    yield* database.db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* database.db
      .insert(SessionTable)
      .values({
        id,
        project_id: Project.ID.global,
        slug: id,
        directory: "/project",
        title: id,
        version: "test",
        ...(parentID ? { parent_id: parentID, agent: Agent.ID.make("explore") } : {}),
      })
      .run()
      .pipe(Effect.orDie)
  })
}

function seedAssistant(database: Database.Service["Service"], sessionID: SessionSchema.ID, seq: number, text: string) {
  const id = SessionMessage.ID.make(`msg_seed_${sessionID}_${seq}`)
  const encoded = encodeMessage(
    SessionMessage.Assistant.make({
      id,
      type: "assistant",
      agent: Agent.ID.make("build"),
      model: { id: Model.ID.make("model"), providerID: Provider.ID.make("provider") },
      content: [SessionMessage.AssistantText.make({ type: "text", text })],
      time: { created: DateTime.makeUnsafe(0), completed: DateTime.makeUnsafe(1) },
    }),
  )
  const { id: _id, type, ...data } = encoded
  return database.db
    .insert(SessionMessageTable)
    .values({ id, session_id: sessionID, type, seq, time_created: 0, data })
    .run()
    .pipe(Effect.orDie)
}

describe("KiloQuietChild", () => {
  test("creates prefixed session IDs recognized only by isQuiet", () => {
    const quiet = KiloQuietChild.createSessionID()
    const normal = SessionSchema.ID.create()
    expect(quiet.startsWith(KiloQuietChild.QUIET_SESSION_PREFIX)).toBe(true)
    expect(KiloQuietChild.isQuiet(quiet)).toBe(true)
    expect(KiloQuietChild.isQuiet(normal)).toBe(false)
  })

  unhosted.effect("leaves upstream subagent reporting unchanged without the host override", () =>
    Effect.gen(function* () {
      const database = yield* Database.Service
      const execution = yield* SessionExecution.Service
      const parent = SessionSchema.ID.make("ses_unhosted_parent")
      const child = KiloQuietChild.createSessionID()
      yield* seedSession(database, parent)
      yield* seedSession(database, child, parent)
      yield* seedAssistant(database, child, 100, "Batch review done")

      yield* execution.wake(child)
      yield* execution.awaitIdle(child)
      yield* execution.awaitIdle(parent)

      const reports = yield* SessionInbox.list(database.db, parent)
      expect(reports).toHaveLength(1)
    }),
  )

  hosted.effect("suppresses parent reports for quiet children while still reporting normal children", () =>
    Effect.gen(function* () {
      const database = yield* Database.Service
      const execution = yield* SessionExecution.Service
      const parent = SessionSchema.ID.make("ses_hosted_parent")
      const quietChild = KiloQuietChild.createSessionID()
      const normalChild = SessionSchema.ID.make("ses_hosted_normal_child")
      yield* seedSession(database, parent)
      yield* seedSession(database, quietChild, parent)
      yield* seedSession(database, normalChild, parent)
      yield* seedAssistant(database, quietChild, 100, "Quiet batch result")
      yield* seedAssistant(database, normalChild, 100, "Normal subagent result")

      yield* execution.wake(quietChild)
      yield* execution.awaitIdle(quietChild)
      yield* execution.awaitIdle(parent)
      expect(yield* SessionInbox.list(database.db, parent)).toEqual([])

      yield* execution.wake(normalChild)
      yield* execution.awaitIdle(normalChild)
      yield* execution.awaitIdle(parent)
      const reports = yield* SessionInbox.list(database.db, parent)
      expect(reports).toHaveLength(1)
    }),
  )
})
