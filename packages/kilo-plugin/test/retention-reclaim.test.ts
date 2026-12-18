import { expect, test } from "bun:test"
import { Database } from "@opencode/core/database/database"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { reclaim } from "../src/retention-reclaim"

test("an in-memory database is never vacuumed", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db.run("CREATE TABLE fixture (payload BLOB)")
      yield* db.run("INSERT INTO fixture VALUES (zeroblob(18 * 1024 * 1024))")
      yield* db.run("DELETE FROM fixture")
      expect(yield* reclaim(db)).toBeUndefined()
    }).pipe(Effect.provide(Database.layer().pipe(Layer.provide(Global.layerWith({}))))),
  )
})

test("reclaims a file only after free pages clear both thresholds", async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), "retention-reclaim-"))
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        expect(yield* reclaim(db)).toBeUndefined()
        yield* db.run("CREATE TABLE fixture (payload BLOB)")
        yield* db.run("INSERT INTO fixture VALUES (zeroblob(4 * 1024 * 1024))")
        yield* db.run("DELETE FROM fixture")
        expect(yield* reclaim(db)).toBeUndefined()
        yield* db.run("INSERT INTO fixture VALUES (zeroblob(18 * 1024 * 1024))")
        yield* db.run("DELETE FROM fixture")
        expect(yield* reclaim(db)).toBeGreaterThanOrEqual(16 * 1024 * 1024)
        expect(yield* reclaim(db)).toBeUndefined()
        // 18 MiB free beside 80 MiB of live data clears the size floor but not the 20% ratio.
        yield* db.run("CREATE TABLE live (payload BLOB)")
        yield* db.run("INSERT INTO live VALUES (zeroblob(80 * 1024 * 1024))")
        yield* db.run("INSERT INTO fixture VALUES (zeroblob(18 * 1024 * 1024))")
        yield* db.run("DELETE FROM fixture")
        expect(yield* reclaim(db)).toBeUndefined()
        yield* db.run("DELETE FROM live")
        expect(yield* reclaim(db)).toBeGreaterThanOrEqual(80 * 1024 * 1024)
      }).pipe(Effect.provide(Database.layer({ path: "test.db" }).pipe(Layer.provide(Global.layerWith({ data }))))),
    )
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})
