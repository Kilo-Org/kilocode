import { afterEach, expect, spyOn } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Cause, Effect, Exit, Layer } from "effect"
import { existsSync } from "node:fs"
import path from "node:path"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Identifier } from "../../src/id/id"
import { CloudSessionImportInProcess } from "../../src/kilocode/server/import-cloud-session-in-process"
import * as Visibility from "../../src/kilocode/session/visibility"
import { SessionID } from "../../src/session/schema"
import { Storage } from "../../src/storage/storage"
import { Session } from "../../src/session/session"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, seedProject, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    AppNodeBuilder.build(EventV2Bridge.node),
    AppNodeBuilder.build(Database.node),
    AppNodeBuilder.build(Storage.node),
    AppNodeBuilder.build(SessionProjector.node),
    AppNodeBuilder.build(Session.node),
  ),
)

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

const id = "ses_cloud_import_account_change"
const data = {
  info: { id, title: "Cloud", slug: "cloud", version: "1", time: { created: 1, updated: 1 } },
  messages: [{
    info: {
      id: "msg_cloud", sessionID: id, role: "user" as const, time: { created: 1 },
      agent: "code", model: { providerID: "kilo", modelID: "fixture" },
    },
    parts: [{ id: "prt_cloud", sessionID: id, messageID: "msg_cloud", type: "text", text: "private" }],
  }],
  sessionDiff: [{
    file: "restored.txt", additions: 1, deletions: 0,
    patch: "diff --git a/restored.txt b/restored.txt\nnew file mode 100644\n--- /dev/null\n+++ b/restored.txt\n@@ -0,0 +1 @@\n+restored\n",
  }],
}

it.instance(
  "an account change during or after persistence leaves no imported session and restores no files",
  () =>
    Effect.gen(function* () {
      yield* seedProject
      const { directory } = yield* TestInstance
      const changedAccount = Object.assign(new Error("account changed"), { reason: "inactive" })
      let checks = 0
      const exit = yield* CloudSessionImportInProcess.importSession(data, null, () => {
        if (++checks === 2) throw changedAccount
      }).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(CloudSessionImportInProcess.AccountChanged)
      expect(checks).toBe(2)
      const { db } = yield* Database.Service
      for (const table of [SessionTable, MessageTable, PartTable]) {
        expect(yield* db.select().from(table).all().pipe(Effect.orDie)).toEqual([])
      }
      expect(existsSync(path.join(directory, "restored.txt"))).toBe(false)

      checks = 0
      const changed = yield* CloudSessionImportInProcess.importSession(data, null, () => {
        if (++checks === 3) throw changedAccount
      }).pipe(Effect.flip)
      expect(changed).toBeInstanceOf(CloudSessionImportInProcess.AccountChanged)
      expect(checks).toBe(3)
      for (const table of [SessionTable, MessageTable, PartTable]) {
        expect(yield* db.select().from(table).all().pipe(Effect.orDie)).toEqual([])
      }
      expect(existsSync(path.join(directory, "restored.txt"))).toBe(false)

      const imported = yield* CloudSessionImportInProcess.importSession(data, null, () => {})
      expect(yield* db.select().from(SessionTable).all().pipe(Effect.orDie)).toMatchObject([{ id: imported.id }])
      expect(yield* db.select().from(PartTable).all().pipe(Effect.orDie)).toHaveLength(1)
      expect(existsSync(path.join(directory, "restored.txt"))).toBe(true)
    }),
  { git: true },
)

it.instance(
  "a duplicate cloud session import does not overwrite or clear an existing session's visibility marker",
  () =>
    Effect.gen(function* () {
      yield* seedProject
      const storage = yield* Storage.Service
      const org = "11111111-1111-4111-8111-111111111111"
      const imported = yield* CloudSessionImportInProcess.importSession(data, org, () => {})
      expect(yield* Visibility.organization(storage, SessionID.make(imported.id))).toBe(org)

      const spy = spyOn(Identifier, "descending").mockReturnValue(imported.id)
      try {
        const duplicate = yield* CloudSessionImportInProcess.importSession(data, null, () => {}).pipe(Effect.flip)
        expect(duplicate).toBeInstanceOf(CloudSessionImportInProcess.Internal)
        expect(yield* Visibility.organization(storage, SessionID.make(imported.id))).toBe(org)
      } finally {
        spy.mockRestore()
      }
    }),
  { git: true },
)
