import { afterEach, expect, mock, spyOn } from "bun:test"
import { createHash } from "node:crypto"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Cause, Effect, Exit, Layer } from "effect"
import { existsSync } from "node:fs"
import path from "node:path"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { KiloSessions } from "../../src/kilo-sessions/kilo-sessions"
import { Instance } from "../../src/kilocode/instance"
import { serveAccount } from "../../src/kilocode/account/serve"
import { AccountError } from "../../src/kilocode/account/uts"
import { CloudSessionImportInProcess } from "../../src/kilocode/server/import-cloud-session-in-process"
import { readIngestOwner } from "../../src/kilocode/session/ingest-owner"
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
  mock.restore()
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
      const owner = createHash("sha256").update("fixture-owner").digest("hex")
      const storage = yield* Storage.Service
      const changedAccount = Object.assign(new Error("account changed"), { reason: "inactive" })
      const ownersBefore = (yield* storage.list(["session-ingest-owner"])).length
      let checks = 0
      const exit = yield* CloudSessionImportInProcess.importSession(
        data,
        null,
        () => {
          if (++checks === 2) throw changedAccount
        },
        owner,
      ).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(CloudSessionImportInProcess.AccountChanged)
      expect(checks).toBe(2)
      const { db } = yield* Database.Service
      for (const table of [SessionTable, MessageTable, PartTable]) {
        expect(yield* db.select().from(table).all().pipe(Effect.orDie)).toEqual([])
      }
      expect(existsSync(path.join(directory, "restored.txt"))).toBe(false)
      expect(yield* storage.list(["session-ingest-owner"])).toHaveLength(ownersBefore)

      checks = 0
      const changed = yield* CloudSessionImportInProcess.importSession(
        data,
        null,
        () => {
          if (++checks === 3) throw changedAccount
        },
        owner,
      ).pipe(Effect.flip)
      expect(changed).toBeInstanceOf(CloudSessionImportInProcess.AccountChanged)
      expect(checks).toBe(3)
      for (const table of [SessionTable, MessageTable, PartTable]) {
        expect(yield* db.select().from(table).all().pipe(Effect.orDie)).toEqual([])
      }
      expect(existsSync(path.join(directory, "restored.txt"))).toBe(false)
      expect(yield* storage.list(["session-ingest-owner"])).toHaveLength(ownersBefore)

      const seen: Array<{ id: string; dir: string }> = []
      const createDone = Promise.withResolvers<void>()
      spyOn(KiloSessions, "create").mockImplementation(async (sessionId) => {
        seen.push({ id: sessionId, dir: Instance.directory })
        createDone.resolve()
        return { id: sessionId, ingestPath: `/api/session/${sessionId}/ingest` }
      })

      const imported = yield* CloudSessionImportInProcess.importSession(data, null, () => {}, owner)
      expect(yield* db.select().from(SessionTable).all().pipe(Effect.orDie)).toMatchObject([{ id: imported.id }])
      expect(yield* db.select().from(PartTable).all().pipe(Effect.orDie)).toHaveLength(1)
      expect(existsSync(path.join(directory, "restored.txt"))).toBe(true)
      expect(yield* readIngestOwner(storage, imported.id)).toBe(owner)
      yield* Effect.promise(() => createDone.promise)
      expect(seen).toEqual([{ id: imported.id, dir: directory }])

      // Organization-scoped import must never bind a personal ingest owner or trigger personal bootstrap.
      const orgImported = yield* CloudSessionImportInProcess.importSession(
        data,
        "11111111-1111-4111-8111-111111111111",
        () => {},
        owner,
      )
      expect(yield* readIngestOwner(storage, orgImported.id)).toBeUndefined()
      expect(seen).toHaveLength(1)
    }),
  { git: true },
)

const ownerHash = createHash("sha256").update("managed-user").digest("hex")
const trpcExport = {
  result: {
    data: {
      json: {
        info: { id: "ses_remote_src", title: "Remote", slug: "remote", version: "1", time: { created: 1, updated: 2 } },
        messages: [
          {
            info: {
              id: "msg_001",
              sessionID: "ses_remote_src",
              role: "user",
              time: { created: 1 },
              agent: "code",
              model: { providerID: "kilo", modelID: "fixture" },
            },
            parts: [{ id: "prt_001", sessionID: "ses_remote_src", messageID: "msg_001", type: "text", text: "first" }],
          },
          {
            info: {
              id: "msg_002",
              sessionID: "ses_remote_src",
              role: "assistant",
              time: { created: 2 },
              parentID: "msg_001",
              agent: "code",
              providerID: "kilo",
              modelID: "fixture",
              mode: "code",
              path: { cwd: "/", root: "/" },
              cost: 0,
              tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            },
            parts: [{ id: "prt_002", sessionID: "ses_remote_src", messageID: "msg_002", type: "text", text: "second" }],
          },
        ],
      },
    },
  },
}
const trpcDiff = {
  result: {
    data: {
      json: {
        kind: "files",
        files: [
          {
            file: "cloned.txt",
            additions: 1,
            deletions: 0,
            patch:
              "diff --git a/cloned.txt b/cloned.txt\nnew file mode 100644\n--- /dev/null\n+++ b/cloned.txt\n@@ -0,0 +1 @@\n+cloned\n",
          },
        ],
      },
    },
  },
}

it.instance(
  "importSessionWithoutRestore uses managed UTS readSessions, binds ingest owner, supports cut, and maps auth/404 errors",
  () =>
    Effect.gen(function* () {
      yield* seedProject
      const storage = yield* Storage.Service
      const { db } = yield* Database.Service

      // 1. Happy path: managed UTS read succeeds without any legacy auth.json entry and binds ingest owner.
      spyOn(serveAccount, "readSessions").mockResolvedValueOnce({
        results: [
          { status: 200, data: trpcExport },
          { status: 200, data: trpcDiff },
        ],
        organization: null,
        owner: ownerHash,
        check: () => {},
      })
      const full = yield* CloudSessionImportInProcess.importSessionWithoutRestore("ses_remote_src")
      expect(yield* readIngestOwner(storage, full.session.id)).toBe(ownerHash)
      expect(full.diffs).toHaveLength(1)
      expect(yield* db.select().from(MessageTable).all().pipe(Effect.orDie)).toHaveLength(2)

      // 2. Cut path: keeps messages up to cut, drops sessionDiff, and fails CutNotFound when cut is absent.
      spyOn(serveAccount, "readSessions").mockResolvedValueOnce({
        results: [{ status: 200, data: trpcExport }],
        organization: null,
        owner: ownerHash,
        check: () => {},
      })
      const cut = yield* CloudSessionImportInProcess.importSessionWithoutRestore("ses_remote_src", {
        upToMessageId: "msg_001",
      })
      expect(yield* readIngestOwner(storage, cut.session.id)).toBe(ownerHash)
      expect(cut.diffs).toEqual([])
      const cutMessages = (yield* db.select().from(MessageTable).all().pipe(Effect.orDie)).filter(
        (row) => row.session_id === cut.session.id,
      )
      expect(cutMessages).toHaveLength(1)

      spyOn(serveAccount, "readSessions").mockResolvedValueOnce({
        results: [{ status: 200, data: trpcExport }],
        organization: null,
        owner: ownerHash,
        check: () => {},
      })
      const missingCut = yield* CloudSessionImportInProcess.importSessionWithoutRestore("ses_remote_src", {
        upToMessageId: "msg_999",
      }).pipe(Effect.flip)
      expect(missingCut).toBeInstanceOf(CloudSessionImportInProcess.CutNotFound)

      // 3. Managed account auth refusals -> Unauthorized; org-scoped read -> Upstream(403); upstream 404 -> Upstream(404).
      for (const reason of [
        "inactive",
        "reconnect_required",
        "organization_access_blocked",
        "account_mismatch",
      ] as const) {
        spyOn(serveAccount, "readSessions").mockRejectedValueOnce(new AccountError("Refused", reason))
        const err = yield* CloudSessionImportInProcess.importSessionWithoutRestore("ses_remote_src").pipe(Effect.flip)
        expect(err).toBeInstanceOf(CloudSessionImportInProcess.Unauthorized)
      }

      const sessionsBeforeOrg = (yield* db.select().from(SessionTable).all().pipe(Effect.orDie)).length
      spyOn(serveAccount, "readSessions").mockResolvedValueOnce({
        results: [
          { status: 200, data: trpcExport },
          { status: 200, data: trpcDiff },
        ],
        organization: "11111111-1111-4111-8111-111111111111",
        owner: ownerHash,
        check: () => {},
      })
      const orgRefused = yield* CloudSessionImportInProcess.importSessionWithoutRestore("ses_remote_src").pipe(
        Effect.flip,
      )
      expect(orgRefused).toBeInstanceOf(CloudSessionImportInProcess.Upstream)
      if (orgRefused instanceof CloudSessionImportInProcess.Upstream) {
        expect(orgRefused.status).toBe(403)
      }
      expect(yield* db.select().from(SessionTable).all().pipe(Effect.orDie)).toHaveLength(sessionsBeforeOrg)

      // 4. Post-commit AccountChanged rolls back both session row and ingest owner record.
      const ownersBeforeRollback = (yield* storage.list(["session-ingest-owner"])).length
      let checks = 0
      spyOn(serveAccount, "readSessions").mockResolvedValueOnce({
        results: [
          { status: 200, data: trpcExport },
          { status: 200, data: trpcDiff },
        ],
        organization: null,
        owner: ownerHash,
        check: () => {
          if (++checks === 3) throw new AccountError("Switched", "inactive")
        },
      })
      const rolledBack = yield* CloudSessionImportInProcess.importSessionWithoutRestore("ses_remote_src").pipe(
        Effect.flip,
      )
      expect(rolledBack).toBeInstanceOf(CloudSessionImportInProcess.AccountChanged)
      expect(yield* db.select().from(SessionTable).all().pipe(Effect.orDie)).toHaveLength(sessionsBeforeOrg)
      expect(yield* storage.list(["session-ingest-owner"])).toHaveLength(ownersBeforeRollback)

      spyOn(serveAccount, "readSessions").mockResolvedValueOnce({
        results: [
          { status: 404, data: { error: { json: { message: "Not found" } } } },
          { status: 404, data: { error: { json: { message: "Not found" } } } },
        ],
        organization: null,
        owner: ownerHash,
        check: () => {},
      })
      const notFound = yield* CloudSessionImportInProcess.importSessionWithoutRestore("ses_missing").pipe(Effect.flip)
      expect(notFound).toBeInstanceOf(CloudSessionImportInProcess.Upstream)
      if (notFound instanceof CloudSessionImportInProcess.Upstream) {
        expect(notFound.status).toBe(404)
      }
    }),
  { git: true },
)
