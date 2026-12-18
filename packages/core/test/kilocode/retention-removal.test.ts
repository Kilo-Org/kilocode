import { expect } from "bun:test"
import { Effect } from "effect"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { RetentionRemoval } from "@opencode/core/kilocode/session/retention-removal"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionEnvironment } from "@opencode/core/session/environment"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionEvent } from "@opencode/schema/session-event"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { sql } from "drizzle-orm"
import { testEffect } from "../lib/effect"
import { globalProjectNode } from "../lib/project"
import { offlineModels } from "../fixture/models"
import { tmpdirScoped } from "../fixture/tmpdir"

const graph = LayerNode.group([
  Bus.node,
  Database.node,
  Session.node,
  SessionProjector.node,
  SessionEnvironment.node,
  RetentionRemoval.node,
])
const overrides = [Project.node.replace(globalProjectNode), offlineModels]

testEffect(
  AppNodeBuilder.build(graph, [
    ...overrides,
    SessionProjector.node.replace(SessionProjector.node.mapLayer(RetentionRemoval.guardLayer)),
  ]),
).live("a deletion listener can admit work on a surviving sibling without losing it to cleanup", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const removal = yield* RetentionRemoval.Service
    const bus = yield* Bus.Service
    const environments = yield* SessionEnvironment.Service
    const { db } = yield* Database.Service
    const directory = AbsolutePath.make((yield* tmpdirScoped()).path)
    const root = yield* sessions.create({ location: { directory } })
    const first = yield* sessions.create({ parentID: root.id })
    const sibling = yield* sessions.create({ parentID: root.id })
    yield* environments.set(first.id, { GREETING: "hi" })
    const observed: string[] = []
    yield* bus.listen((event) =>
      Effect.gen(function* () {
        if (event.type !== SessionEvent.Deleted.type) return
        const { sessionID } = event.data as typeof SessionEvent.Deleted.Type.data
        observed.push(sessionID)
        if (sessionID === first.id)
          yield* sessions.prompt({ sessionID: sibling.id, text: "keep me", resume: false }).pipe(Effect.orDie)
      }),
    )
    const eligible = sessions.inbox(sibling.id).pipe(
      Effect.map((items) => items.length === 0),
      Effect.orDie,
    )
    expect(yield* removal.removeLeaf(root.id, eligible)).toBe(false)
    expect(yield* removal.removeLeaf(first.id, eligible)).toBe(true)
    expect(yield* removal.removeLeaf(sibling.id, eligible)).toBe(false)
    expect(yield* removal.removeLeaf(root.id, eligible)).toBe(false)
    expect(observed).toEqual([first.id])
    expect(yield* environments.get(first.id)).toBeUndefined()
    expect(yield* Bus.latestSequence(db, first.id)).toBe(-1)
    expect((yield* sessions.list()).data.map((info) => info.id).sort()).toEqual([sibling.id, root.id].sort())
    expect(yield* sessions.inbox(sibling.id)).toMatchObject([{ type: "user", payload: { text: "keep me" } }])
  }),
)

testEffect(
  AppNodeBuilder.build(graph, [
    ...overrides,
    SessionProjector.node.replace(SessionProjector.node.mapLayer(RetentionRemoval.guardLayer)),
  ]),
).live("a fork, a pending job row or an execution claim keeps the session regardless of eligibility", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const removal = yield* RetentionRemoval.Service
    const { db } = yield* Database.Service
    const directory = AbsolutePath.make((yield* tmpdirScoped()).path)
    const source = yield* sessions.create({ location: { directory } })
    // A native fork is projected as an independent root that links back through fork_session_id.
    const fork = yield* sessions.create({ location: { directory } })
    yield* db.run(sql`UPDATE session_v2 SET fork_session_id = ${source.id} WHERE id = ${fork.id}`)
    const owner = yield* sessions.create({ location: { directory } })
    const claimed = yield* sessions.create({ location: { directory } })
    yield* db.run(sql`INSERT INTO job (notification_id, id, session_id, kind, status, recovery, time_created, time_updated)
      VALUES ('msg_job', 'job', ${owner.id}, 'shell', 'completed', '{}', 1, 1)`)
    yield* db.run(sql`UPDATE session_v2 SET time_suspended = 1 WHERE id = ${claimed.id}`)
    const always = Effect.succeed(true)

    expect(yield* removal.removeLeaf(source.id, always)).toBe(false)
    expect(yield* removal.removeLeaf(owner.id, always)).toBe(false)
    expect(yield* removal.removeLeaf(claimed.id, always)).toBe(false)
    expect((yield* sessions.list()).data.map((info) => info.id).sort()).toEqual(
      [source.id, fork.id, owner.id, claimed.id].sort(),
    )
    expect(yield* removal.removeLeaf(fork.id, always)).toBe(true)
    expect(yield* removal.removeLeaf(source.id, always)).toBe(true)
  }),
)

testEffect(
  AppNodeBuilder.build(graph, [
    ...overrides,
    SessionProjector.node.replace(SessionProjector.node.mapLayer(RetentionRemoval.guardLayer)),
  ]),
).live("a session recreated under the same ID during notification keeps its state", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const removal = yield* RetentionRemoval.Service
    const bus = yield* Bus.Service
    const environments = yield* SessionEnvironment.Service
    const { db } = yield* Database.Service
    const directory = AbsolutePath.make((yield* tmpdirScoped()).path)
    const session = yield* sessions.create({ location: { directory } })
    yield* environments.set(session.id, { STALE: "1" })
    // Session.create would wait on the aggregate lock held during notification, so write the
    // reappearing row directly: cleanup must see that the ID exists again and leave its state alone.
    yield* bus.listen((event) =>
      Effect.gen(function* () {
        if (event.type !== SessionEvent.Deleted.type) return
        yield* db.run(sql`INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated)
          VALUES (${session.id}, ${session.projectID}, 'again', ${directory}, '0', 1, 1)`).pipe(Effect.orDie)
        yield* environments.set(session.id, { FRESH: "1" })
      }),
    )
    expect(yield* removal.removeLeaf(session.id, Effect.succeed(true))).toBe(true)
    expect((yield* sessions.get(session.id)).id).toBe(session.id)
    expect(yield* environments.get(session.id)).toEqual({ FRESH: "1" })
    expect(yield* Bus.latestSequence(db, session.id)).toBeGreaterThanOrEqual(0)
  }),
)

testEffect(AppNodeBuilder.build(graph, overrides)).live(
  "missing guard rolls back native projection and notification",
  () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const removal = yield* RetentionRemoval.Service
      const bus = yield* Bus.Service
      const { db } = yield* Database.Service
      const directory = AbsolutePath.make((yield* tmpdirScoped()).path)
      const session = yield* sessions.create({ location: { directory } })
      const seq = yield* Bus.latestSequence(db, session.id)
      const observed: string[] = []
      yield* bus.listen((event) =>
        Effect.sync(() => {
          observed.push(event.type)
        }),
      )
      expect((yield* removal.removeLeaf(session.id, Effect.succeed(true)).pipe(Effect.exit))._tag).toBe("Failure")
      expect((yield* sessions.get(session.id)).id).toBe(session.id)
      expect(yield* Bus.latestSequence(db, session.id)).toBe(seq)
      expect(observed).not.toContain(SessionEvent.Deleted.type)
    }),
)
