import { afterEach, expect, test } from "bun:test"
import { $ } from "bun"
import fs from "fs/promises"
import { existsSync } from "fs"
import path from "path"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppProcess } from "@opencode-ai/core/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { Hash } from "@opencode-ai/core/util/hash"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { createKiloClient } from "@kilocode/sdk/v2"
import { Snapshot } from "../../src/snapshot"
import { Session } from "../../src/session/session"
import { Server } from "../../src/server/server"
import { InstanceState } from "../../src/effect/instance-state"
import { InstanceStore } from "../../src/project/instance-store"
import { KiloSnapshotCleanup } from "../../src/kilocode/snapshot/cleanup"
import { KiloSnapshotPrepare } from "../../src/kilocode/snapshot/prepare"
import { KiloSnapshotMaterialize } from "../../src/kilocode/snapshot/materialize"
import {
  disposeAllInstances,
  provideInstance,
  reloadTestInstance,
  testInstanceStoreLayer,
  tmpdir,
  tmpdirScoped,
} from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { pollWithTimeout, testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

test("removing a prepared worktree that was never tracked releases only its seed pin", async () => {
  await using source = await tmpdir({
    git: true,
    init: async (dir) => {
      await Bun.write(path.join(dir, "note.txt"), "committed\n")
      await $`git add note.txt`.cwd(dir).quiet()
      await $`git commit -m baseline`.cwd(dir).quiet()
    },
  })
  const dir = path.join(source.path, ".kilo", "worktrees", "abandoned")
  await $`git worktree add --detach ${dir} HEAD`.cwd(source.path).quiet()
  const ctx = await reloadTestInstance({ directory: dir })
  const gitdir = path.join(Global.Path.data, "snapshot", ctx.project.id, Hash.fast(ctx.worktree))
  const pin = KiloSnapshotMaterialize.ref(gitdir)
  const other = KiloSnapshotMaterialize.ref(path.join(gitdir, "other"))
  const app = Server.Default().app

  const prepared = await app.request("/kilocode/snapshot/prepare", {
    method: "POST",
    headers: { "x-kilo-directory": dir },
  })
  expect(prepared.status).toBe(200)
  const hash = (await $`git rev-parse --verify ${pin}`.cwd(source.path).text()).trim()
  await $`git update-ref ${other} ${hash}`.cwd(source.path).quiet()

  await $`git worktree remove --force ${dir}`.cwd(source.path).quiet()
  await disposeAllInstances()
  const remove = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FSUtil.Service
        const flock = yield* EffectFlock.Service
        return yield* KiloSnapshotCleanup.remove({
          root: path.join(Global.Path.data, "snapshot"),
          project: ctx.project.id,
          directory: source.path,
          worktree: dir,
          fs,
          flock,
        })
      }).pipe(
        Effect.provide(
          LayerNode.compile(LayerNode.group([FSUtil.node, AppProcess.node, EffectFlock.node, CrossSpawnSpawner.node])),
        ),
      ),
    )
  const format = "%(refname)"
  const pins = async () =>
    (await $`git for-each-ref --format=${format} refs/kilo/materialize`.cwd(source.path).text()).trim()
  expect(await remove()).toBe(true)
  expect(existsSync(gitdir)).toBe(false)
  expect(await pins()).toBe(other)

  // A repository already removed by an interrupted earlier cleanup still releases its pin.
  await $`git update-ref ${pin} ${hash}`.cwd(source.path).quiet()
  expect(await remove()).toBe(true)
  expect(await pins()).toBe(other)
}, 30_000)

test("prepares a routed worktree once without tracking, then tracks current content without reseeding", async () => {
  await using source = await tmpdir({
    git: true,
    init: async (dir) => {
      await Bun.write(path.join(dir, "note.txt"), "committed\n")
      await $`git add note.txt`.cwd(dir).quiet()
      await $`git commit -m baseline`.cwd(dir).quiet()
    },
  })
  await using root = await tmpdir()
  const dir = path.join(root.path, "worktree")
  await $`git worktree add --detach ${dir} HEAD`.cwd(source.path).quiet()
  const ctx = await reloadTestInstance({ directory: dir })
  const gitdir = path.join(Global.Path.data, "snapshot", ctx.project.id, Hash.fast(ctx.worktree))
  const app = Server.Default().app
  const headers = { "x-kilo-directory": dir }
  const route = "/kilocode/snapshot/prepare"
  expect(existsSync(gitdir)).toBe(false)

  const first = await app.request(route, { method: "POST", headers })
  expect(first.status).toBe(200)
  expect(await first.json()).toEqual({ prepared: true, durationMs: expect.any(Number) })
  expect(existsSync(path.join(gitdir, "HEAD"))).toBe(true)
  const index = await fs.readFile(path.join(gitdir, "index"))
  const stat = await fs.stat(path.join(gitdir, "index"))
  expect((await $`git --git-dir=${gitdir} ls-files`.text()).trim()).toBe("note.txt")
  expect((await $`git --git-dir=${gitdir} for-each-ref`.text()).trim()).toBe("")
  const sessions = await app.request("/session", { headers })
  expect(await sessions.json()).toEqual([])

  // A private config sentinel detects gitdir reinitialization without replacing the seed implementation.
  await $`git --git-dir=${gitdir} config core.autocrlf input`.quiet()
  const second = await Effect.runPromise(
    EffectFlock.Service.use((flock) =>
      flock.withLock(
        Effect.promise(async () => app.request(`${route}?directory=${encodeURIComponent(dir)}`, { method: "POST" })),
        `snapshot:${gitdir}`,
      ),
    ).pipe(Effect.timeout("5 seconds"), Effect.provide(AppNodeBuilder.build(EffectFlock.node))),
  )
  expect(second.status).toBe(200)
  expect(await second.json()).toEqual({ prepared: false, durationMs: expect.any(Number) })
  expect(await fs.readFile(path.join(gitdir, "index"))).toEqual(index)
  expect((await fs.stat(path.join(gitdir, "index"))).mtimeMs).toBe(stat.mtimeMs)
  expect((await $`git --git-dir=${gitdir} for-each-ref`.text()).trim()).toBe("")

  // Reload must not materialize a prepared index or manufacture a tracking ref.
  await reloadTestInstance({ directory: dir })
  const listener = await Server.listen({ hostname: "127.0.0.1", port: 0 })
  try {
    const client = createKiloClient({ baseUrl: listener.url.toString() })
    const third = await client.kilocode.snapshot.prepare({ directory: dir }, { throwOnError: true })
    expect(third.response.status).toBe(200)
    expect(third.data).toEqual({ prepared: false, durationMs: expect.any(Number) })
  } finally {
    await listener.stop(true)
  }
  expect((await $`git --git-dir=${gitdir} for-each-ref`.text()).trim()).toBe("")

  await Bun.write(path.join(dir, "note.txt"), "changed after preparation\n")
  await Bun.write(path.join(dir, "new.txt"), "new file\n")
  const trace = path.join(root.path, "git-trace.jsonl")
  const previous = process.env.GIT_TRACE2_EVENT
  process.env.GIT_TRACE2_EVENT = trace
  const hash = await Effect.runPromise(
    Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const session = yield* (yield* Session.Service).create({ title: "prepared snapshot" })
      return yield* snapshot.track({ sessionID: session.id })
    }).pipe(
      provideInstance(dir),
      Effect.provide(Layer.mergeAll(AppNodeBuilder.build(Snapshot.node), AppNodeBuilder.build(Session.node))),
      Effect.provide(testInstanceStoreLayer),
    ),
  ).finally(() => {
    if (previous === undefined) delete process.env.GIT_TRACE2_EVENT
    if (previous !== undefined) process.env.GIT_TRACE2_EVENT = previous
  })
  expect(hash).toBeTruthy()
  expect(await $`git --git-dir=${gitdir} show ${hash!}:note.txt`.text()).toBe("changed after preparation\n")
  expect(await $`git --git-dir=${gitdir} show ${hash!}:new.txt`.text()).toBe("new file\n")
  expect((await $`git --git-dir=${gitdir} config core.autocrlf`.text()).trim()).toBe("input")
  expect((await $`git --git-dir=${gitdir} for-each-ref refs/kilo/snapshots`.text()).trim()).not.toBe("")
  expect(await Bun.file(trace).text()).not.toContain("--no-split-index")
  const alt = path.join(gitdir, "objects", "info", "alternates")
  await Effect.runPromise(
    pollWithTimeout(
      Effect.sync(() => (!existsSync(alt) && !existsSync(`${alt}.materializing`) ? true : undefined)),
      "snapshot materialization did not finish before fixture cleanup",
      "10 seconds",
    ),
  )
}, 30_000)

const it = testEffect(
  Layer.mergeAll(AppNodeBuilder.build(Snapshot.node), testInstanceStoreLayer).pipe(
    Layer.provideMerge(AppNodeBuilder.build(CrossSpawnSpawner.node)),
  ),
)

it.live(
  "does not prepare a worktree that no longer exists",
  () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped()
      const worktree = path.join(root, "gone")
      const gitdir = path.join(root, "snapshot")

      const result = yield* FSUtil.Service.use((fs) =>
        KiloSnapshotPrepare.initialize(
          {
            dir: worktree,
            worktree,
            gitdir,
            limit: 1024,
            git: () => Effect.die(new Error("preparation must not run git for a missing worktree")),
            fs,
          },
          true,
        ),
      ).pipe(Effect.provide(AppNodeBuilder.build(FSUtil.node)))

      expect(result).toBeUndefined()
      expect(existsSync(gitdir)).toBe(false)
    }),
  30_000,
)

it.live(
  "prepared objects survive source pruning and later materialization preserves index-only recovery",
  () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({
        git: true,
        init: (dir) =>
          Effect.promise(async () => {
            await Bun.write(path.join(dir, "staged.txt"), "committed\n")
            await $`git add .`.cwd(dir).quiet()
            await $`git commit -m baseline`.cwd(dir).quiet()
            await Bun.write(path.join(dir, "staged.txt"), "staged dirty content\n")
            await $`git add staged.txt`.cwd(dir).quiet()
          }),
      })
      const git = (cmd: string[]) => Effect.promise(() => $`git ${cmd}`.cwd(dir).quiet().text())
      yield* Effect.gen(function* () {
        const snapshot = yield* Snapshot.Service
        const ctx = yield* InstanceState.context
        const gitdir = path.join(Global.Path.data, "snapshot", ctx.project.id, Hash.fast(ctx.worktree))
        const common = (yield* git(["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim()
        const ref = KiloSnapshotMaterialize.ref(gitdir)
        const alt = path.join(gitdir, "objects", "info", "alternates")
        const staging = path.join(gitdir, "seed-objects")
        const staged = (yield* git(["rev-parse", ":staged.txt"])).trim()

        expect(yield* KiloSnapshotPrepare.run(snapshot)).toBe(true)
        expect((yield* git(["--git-dir", gitdir, "for-each-ref"])).trim()).toBe("")
        const seed = (yield* git(["rev-parse", ref])).trim()

        // Keep one index entry exclusively in the snapshot-owned staging alternate.
        const file = path.join(dir, "private.txt")
        yield* Effect.promise(() => Bun.write(file, "quarantined content\n"))
        const privateHash = (yield* Effect.promise(() =>
          $`git --git-dir=${gitdir} hash-object -w ${file}`
            .env({ ...process.env, GIT_OBJECT_DIRECTORY: staging })
            .quiet()
            .text(),
        )).trim()
        yield* git(["--git-dir", gitdir, "update-index", "--add", "--cacheinfo", `100644,${privateHash},private.txt`])
        expect(existsSync(path.join(common, "objects", privateHash.slice(0, 2), privateHash.slice(2)))).toBe(false)

        // Remove the dirty blob from the source index, leaving only the seed pin to protect it.
        yield* git(["read-tree", "HEAD"])
        yield* git(["reflog", "expire", "--expire=now", "--all"])
        yield* git(["gc", "--prune=now"])
        yield* git(["prune", "--expire=now"])
        expect((yield* git(["rev-parse", `${ref}:staged.txt`])).trim()).toBe(staged)
        expect(yield* git(["--git-dir", gitdir, "show", `${seed}:staged.txt`])).toBe("staged dirty content\n")
        expect(yield* git(["--git-dir", gitdir, "cat-file", "blob", privateHash])).toBe("quarantined content\n")

        yield* (yield* InstanceStore.Service).dispose(ctx)
        yield* snapshot.init().pipe(provideInstance(dir))
        expect(yield* KiloSnapshotPrepare.run(snapshot).pipe(provideInstance(dir))).toBe(false)
        expect((yield* git(["--git-dir", gitdir, "for-each-ref"])).trim()).toBe("")
        expect(yield* git(["--git-dir", gitdir, "cat-file", "blob", privateHash])).toBe("quarantined content\n")

        const hash = yield* snapshot.track().pipe(provideInstance(dir))
        expect(hash).toBeTruthy()
        // Materialization releases the source pin, then removes the alternate and the staging
        // directory. The connectivity check renames the alternate away and back before that,
        // so checking the files alone can observe a window where neither name exists yet.
        // Waiting for the pin release as well makes the poll independent of that window.
        const wait = pollWithTimeout(
          Effect.gen(function* () {
            if (existsSync(alt) || existsSync(`${alt}.materializing`) || existsSync(staging)) return
            if ((yield* git(["for-each-ref", ref])).trim()) return
            return true
          }),
          "snapshot materialization did not finish",
          "5 seconds",
        )
        yield* wait
        expect(existsSync(staging)).toBe(false)
        expect((yield* git(["for-each-ref", ref])).trim()).toBe("")
        expect(yield* git(["--git-dir", gitdir, "show", `${hash}:staged.txt`])).toBe("staged dirty content\n")
        expect(yield* git(["--git-dir", gitdir, "show", `${hash}:private.txt`])).toBe("quarantined content\n")
        yield* git(["--git-dir", gitdir, "fsck", "--connectivity-only", "--no-dangling", "--no-reflogs"])

        // Existing index-only repositories must still use the materializer's fallback pin.
        const refs = (yield* git(["--git-dir", gitdir, "for-each-ref", "--format=%(refname)"])).trim().split("\n")
        for (const ref of refs) yield* git(["--git-dir", gitdir, "update-ref", "-d", ref])
        yield* Effect.promise(() => fs.writeFile(alt, `${path.join(common, "objects")}\n`))
        yield* git(["update-ref", ref, seed])
        const current = yield* InstanceState.context.pipe(provideInstance(dir))
        yield* (yield* InstanceStore.Service).dispose(current)
        yield* snapshot.init().pipe(provideInstance(dir))
        yield* wait
        expect((yield* git(["--git-dir", gitdir, "for-each-ref", "refs/kilo/snapshots"])).trim()).not.toBe("")
        expect((yield* git(["for-each-ref", ref])).trim()).toBe("")
      }).pipe(provideInstance(dir))
    }),
  30_000,
)

it.live(
  "materialization waits for a quiet snapshot repository and restarts the wait on every snapshot",
  () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({
        git: true,
        init: (dir) =>
          Effect.promise(async () => {
            await Bun.write(path.join(dir, "note.txt"), "committed\n")
            await $`git add .`.cwd(dir).quiet()
            await $`git commit -m baseline`.cwd(dir).quiet()
          }),
      })
      const previous = process.env["KILO_SNAPSHOT_MATERIALIZE_IDLE_MS"]
      // The quiet period has to outlast the gap between the two snapshots with room to
      // spare. The second snapshot must land while the first wait is still pending (a
      // materialization that has already started is not restarted), and the "restarted"
      // check must land after the first wait's deadline but before the second's. The old
      // 1.5s period left a 500ms margin there, so a loaded CI host that spent longer than
      // that tracking the second snapshot failed this test.
      const idle = 4500
      process.env["KILO_SNAPSHOT_MATERIALIZE_IDLE_MS"] = String(idle)
      yield* Effect.gen(function* () {
        const snapshot = yield* Snapshot.Service
        const ctx = yield* InstanceState.context
        const gitdir = path.join(Global.Path.data, "snapshot", ctx.project.id, Hash.fast(ctx.worktree))
        const alt = path.join(gitdir, "objects", "info", "alternates")
        const first = yield* snapshot.track()
        expect(first).toBeTruthy()
        // Snapshot operations during the quiet period are not blocked behind the repack.
        yield* Effect.sleep("2 seconds")
        expect(existsSync(alt)).toBe(true)
        yield* Effect.promise(() => Bun.write(path.join(dir, "note.txt"), "changed\n"))
        const second = yield* snapshot.track()
        expect(second).toBeTruthy()
        expect(second).not.toBe(first)
        // The second snapshot restarted the quiet period: the first wait's deadline has
        // passed by now, so had it survived the second snapshot the repack would be done.
        yield* Effect.sleep("3 seconds")
        expect(existsSync(alt)).toBe(true)
        yield* pollWithTimeout(
          Effect.sync(() => (!existsSync(alt) && !existsSync(`${alt}.materializing`) ? true : undefined)),
          "snapshot materialization did not run after the quiet period",
          "10 seconds",
        )
        expect(
          (yield* Effect.promise(() => $`git --git-dir=${gitdir} cat-file -e ${second}^{tree}`.nothrow())).exitCode,
        ).toBe(0)
      }).pipe(
        provideInstance(dir),
        Effect.ensuring(
          Effect.sync(() => {
            if (previous === undefined) delete process.env["KILO_SNAPSHOT_MATERIALIZE_IDLE_MS"]
            if (previous !== undefined) process.env["KILO_SNAPSHOT_MATERIALIZE_IDLE_MS"] = previous
          }),
        ),
      )
    }),
  30_000,
)

test("does not prepare disabled snapshots or directories outside git", async () => {
  for (const opts of [{ git: true, config: { snapshot: false } }, {}]) {
    await using tmp = await tmpdir(opts)
    const ctx = await reloadTestInstance({ directory: tmp.path })
    const response = await Server.Default().app.request("/kilocode/snapshot/prepare", {
      method: "POST",
      headers: { "x-kilo-directory": tmp.path },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ prepared: false, durationMs: expect.any(Number) })
    expect(existsSync(path.join(Global.Path.data, "snapshot", ctx.project.id, Hash.fast(ctx.worktree)))).toBe(false)
  }
}, 30_000)

test("snapshot pin reuses a recent pin and drops older pins for the same hash", async () => {
  const hash = "a".repeat(40)
  const now = Date.now()
  const recent = `refs/kilo/snapshots/${now - 60_000}/${hash}`
  const older = `refs/kilo/snapshots/${now - 2 * 24 * 60 * 60 * 1000}/${hash}`
  const calls: { cmd: string[]; stdin?: string }[] = []
  const git = (cmd: string[], opts?: { stdin?: string }) =>
    Effect.sync(() => {
      calls.push({ cmd, stdin: opts?.stdin })
      return { code: 0, stderr: "", text: cmd.includes("for-each-ref") ? `${recent}\n${older}\n` : "" }
    })

  const ok = await Effect.runPromise(
    KiloSnapshotMaterialize.pin({ gitdir: "/tmp/snapshot", git, fs: undefined as never }, hash),
  )

  expect(ok).toBe(true)
  expect(calls.some((call) => call.cmd.includes("update-ref") && !call.cmd.includes("--stdin"))).toBe(false)
  expect(calls.find((call) => call.cmd.includes("--stdin"))?.stdin).toBe(`delete ${older}\n`)
})

test("snapshot pin refreshes a stale pin and drops the old one", async () => {
  const hash = "b".repeat(40)
  const stale = `refs/kilo/snapshots/${Date.now() - 2 * 24 * 60 * 60 * 1000}/${hash}`
  const calls: { cmd: string[]; stdin?: string }[] = []
  const git = (cmd: string[], opts?: { stdin?: string }) =>
    Effect.sync(() => {
      calls.push({ cmd, stdin: opts?.stdin })
      return { code: 0, stderr: "", text: cmd.includes("for-each-ref") ? `${stale}\n` : "" }
    })

  const ok = await Effect.runPromise(
    KiloSnapshotMaterialize.pin({ gitdir: "/tmp/snapshot", git, fs: undefined as never }, hash),
  )

  expect(ok).toBe(true)
  const created = calls.find((call) => call.cmd.includes("update-ref") && !call.cmd.includes("--stdin"))
  expect(created?.cmd.at(-1)).toBe(hash)
  expect(created?.cmd.at(-2)).toMatch(new RegExp(`^refs/kilo/snapshots/\\d+/${hash}$`))
  expect(calls.find((call) => call.cmd.includes("--stdin"))?.stdin).toBe(`delete ${stale}\n`)
})
