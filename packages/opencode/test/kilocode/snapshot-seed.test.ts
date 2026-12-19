import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { afterEach, expect, test } from "bun:test"
import { $ } from "bun"
import fs from "fs/promises"
import path from "path"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { AppProcess } from "@opencode-ai/core/process"
import { Hash } from "@opencode-ai/core/util/hash"
import { Snapshot } from "../../src/snapshot"
import { Instance } from "../../src/kilocode/instance"
import { Filesystem } from "../../src/util/filesystem"
import { KiloSnapshotMaterialize } from "../../src/kilocode/snapshot/materialize"
import { KiloSnapshotSeed } from "../../src/kilocode/snapshot/seed"
import { disposeAllInstances, provideInstance, testInstanceStoreLayer, tmpdir } from "../fixture/fixture"

const fwd = (...parts: string[]) => path.join(...parts).replaceAll("\\", "/")

async function waitFor(check: () => Promise<boolean>, message: string) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await check()) return
    await Bun.sleep(25)
  }
  throw new Error(message)
}

function durable(snapshot: Snapshot.Interface) {
  return Effect.gen(function* () {
    const hash = yield* snapshot.track()
    const gitdir = path.join(Global.Path.data, "snapshot", Instance.project.id, Hash.fast(Instance.worktree))
    const alt = path.join(gitdir, "objects", "info", "alternates")
    yield* Effect.promise(() =>
      waitFor(async () => {
        const pending = await Promise.all(
          [alt, `${alt}.materializing`].map((file) =>
            fs.access(file).then(
              () => true,
              () => false,
            ),
          ),
        )
        return !pending.some(Boolean)
      }, "snapshot alternate was not removed after materialization"),
    )
    return hash
  })
}

const infra = Layer.mergeAll(AppNodeBuilder.build(AppProcess.node), AppNodeBuilder.build(FSUtil.node))

function run<A>(dir: string, body: (snapshot: Snapshot.Interface) => Effect.Effect<A>) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const value = yield* body(snapshot)
      const gitdir = path.join(Global.Path.data, "snapshot", Instance.project.id, Hash.fast(Instance.worktree))
      return { value, gitdir }
    }).pipe(
      provideInstance(dir),
      Effect.provide(AppNodeBuilder.build(Snapshot.node)),
      Effect.provide(testInstanceStoreLayer),
    ),
  )
}

async function setup(dir: string) {
  await $`git config core.autocrlf false`.cwd(dir).quiet()
  await $`git config filter.snapshot-test.clean "tr a-z A-Z"`.cwd(dir).quiet()
  await $`git config filter.snapshot-test.smudge cat`.cwd(dir).quiet()
  await $`git config filter.snapshot-test.required true`.cwd(dir).quiet()
  await Filesystem.write(path.join(dir, "dirty.txt"), "committed dirty\n")
  await Filesystem.write(path.join(dir, "staged.txt"), "committed staged\n")
  await Filesystem.write(path.join(dir, "deleted.txt"), "committed deleted\n")
  await Filesystem.write(path.join(dir, "tracked.log"), "tracked but ignored\n")
  await Filesystem.write(path.join(dir, "filtered.flt"), "committed filtered\n")
  await Filesystem.write(path.join(dir, "assume.txt"), "committed assume\n")
  await Filesystem.write(path.join(dir, "skip.txt"), "committed skip\n")
  await Filesystem.write(path.join(dir, "script.sh"), "#!/bin/sh\nexit 0\n")
  await Filesystem.write(path.join(dir, "huge.bin"), new Uint8Array(2 * 1024 * 1024 + 1))
  await Filesystem.write(path.join(dir, ".gitattributes"), "*.flt filter=snapshot-test\n")
  await $`git add .`.cwd(dir).quiet()
  await $`git commit -m baseline`.cwd(dir).quiet()
  await Filesystem.write(path.join(dir, ".gitignore"), "*.log\n")
  await $`git add .gitignore`.cwd(dir).quiet()
  await $`git commit -m ignore`.cwd(dir).quiet()
}

async function dirty(dir: string) {
  await Filesystem.write(path.join(dir, "dirty.txt"), "user dirty\n")
  await Filesystem.write(path.join(dir, "staged.txt"), "user staged\n")
  await $`git add staged.txt`.cwd(dir).quiet()
  await Filesystem.write(path.join(dir, "staged.txt"), "user unstaged over staged\n")
  await fs.rm(path.join(dir, "deleted.txt"))
  await Filesystem.write(path.join(dir, "untracked.txt"), "user untracked\n")
  await Filesystem.write(path.join(dir, "filtered.flt"), "user filtered\n")
  await Filesystem.write(path.join(dir, "assume.txt"), "user hidden assume\n")
  await Filesystem.write(path.join(dir, "skip.txt"), "user hidden skip\n")
  await $`git update-index --assume-unchanged assume.txt`.cwd(dir).quiet()
  await $`git update-index --skip-worktree skip.txt`.cwd(dir).quiet()
  await Filesystem.write(path.join(dir, "debug.log"), "ignored untracked\n")
  if (process.platform !== "win32") await fs.chmod(path.join(dir, "script.sh"), 0o755)
}

afterEach(async () => {
  await disposeAllInstances()
})

test(
  "regular cold seed matches full snapshot and preserves first-turn reset",
  async () => {
    await using source = await tmpdir({
      git: true,
      init: setup,
    })
    await using root = await tmpdir()
    const seeded = path.join(root.path, "seeded")
    await $`git worktree add --quiet -b snapshot-seed-test ${seeded} HEAD`.cwd(source.path)
    await $`git config extensions.worktreeConfig true`.cwd(source.path).quiet()
    await $`git config --worktree core.sparseCheckout true`.cwd(source.path).quiet()

    await dirty(source.path)
    await dirty(seeded)

    const index = (await $`git rev-parse --path-format=absolute --git-path index`.cwd(seeded).text()).trim()
    const original = await fs.readFile(index)
    const cold = await run(source.path, (snapshot) => snapshot.track())
    const fast = await run(seeded, durable)

    expect(cold.value).toBeTruthy()
    expect(fast.value).toBe(cold.value)
    const tree = await $`git --git-dir=${fast.gitdir} ls-tree -r --name-only ${fast.value!}`.text()
    expect(tree).not.toContain("debug.log")
    expect(tree).not.toContain("huge.bin")
    expect(tree).not.toContain("tracked.log")
    await expect(fs.access(path.join(cold.gitdir, "objects", "info", "alternates"))).rejects.toThrow()
    const common = (await $`git rev-parse --path-format=absolute --git-common-dir`.cwd(seeded).text()).trim()
    expect(
      (
        await $`git --git-dir=${common} rev-parse --verify --quiet ${KiloSnapshotMaterialize.ref(fast.gitdir)}`
          .nothrow()
          .text()
      ).trim(),
    ).toBe("")
    const dirtyHash = (await $`git hash-object untracked.txt`.cwd(seeded).text()).trim()
    expect((await $`git --git-dir=${common} cat-file -e ${dirtyHash}`.nothrow()).exitCode).not.toBe(0)
    expect((await $`git --git-dir=${fast.gitdir} cat-file -e ${dirtyHash}`.nothrow()).exitCode).toBe(0)
    await expect(fs.access(path.join(fast.gitdir, "seed-objects"))).rejects.toThrow()
    expect(await fs.readFile(index)).toEqual(original)
    expect((await $`git stash create`.cwd(seeded).text()).trim()).toBeTruthy()

    expect((await run(seeded, (snapshot) => snapshot.patch(fast.value!))).value.files).toEqual([])

    await Filesystem.write(path.join(seeded, "dirty.txt"), "assistant dirty\n")
    await Filesystem.write(path.join(seeded, "staged.txt"), "assistant staged\n")
    await Filesystem.write(path.join(seeded, "assume.txt"), "assistant assume\n")
    await Filesystem.write(path.join(seeded, "skip.txt"), "assistant skip\n")
    await Filesystem.write(path.join(seeded, "untracked.txt"), "assistant untracked\n")
    await Filesystem.write(path.join(seeded, "created.txt"), "assistant created\n")
    const patch = (await run(seeded, (snapshot) => snapshot.patch(fast.value!))).value
    expect(patch.files).toEqual(
      expect.arrayContaining([
        fwd(seeded, "dirty.txt"),
        fwd(seeded, "staged.txt"),
        fwd(seeded, "assume.txt"),
        fwd(seeded, "skip.txt"),
        fwd(seeded, "untracked.txt"),
        fwd(seeded, "created.txt"),
      ]),
    )

    await run(seeded, (snapshot) => snapshot.revert([patch]))
    expect(await fs.readFile(path.join(seeded, "dirty.txt"), "utf8")).toBe("user dirty\n")
    expect(await fs.readFile(path.join(seeded, "staged.txt"), "utf8")).toBe("user unstaged over staged\n")
    expect(await fs.readFile(path.join(seeded, "assume.txt"), "utf8")).toBe("user hidden assume\n")
    expect(await fs.readFile(path.join(seeded, "skip.txt"), "utf8")).toBe("user hidden skip\n")
    expect(await fs.readFile(path.join(seeded, "untracked.txt"), "utf8")).toBe("user untracked\n")
    await expect(fs.access(path.join(seeded, "created.txt"))).rejects.toThrow()
    await expect(fs.access(path.join(seeded, "deleted.txt"))).rejects.toThrow()
  },
  { timeout: 35_000 },
)

test("regular seed preserves aged line endings and filtered worktree bytes", async () => {
  await using source = await tmpdir({
    git: true,
    init: async (dir) => {
      await $`git config core.autocrlf true`.cwd(dir).quiet()
      await $`git config filter.snapshot-bytes.clean "tr a-z A-Z"`.cwd(dir).quiet()
      await $`git config filter.snapshot-bytes.smudge "tr A-Z a-z"`.cwd(dir).quiet()
      await $`git config filter.snapshot-bytes.required true`.cwd(dir).quiet()
      await Filesystem.write(path.join(dir, ".gitattributes"), "crlf.txt text\nfiltered.flt filter=snapshot-bytes\n")
      await Filesystem.write(path.join(dir, "crlf.txt"), "one\r\ntwo\r\n")
      await Filesystem.write(path.join(dir, "filtered.flt"), "lower worktree\n")
      await $`git add .`.cwd(dir).quiet()
      await $`git commit -m bytes`.cwd(dir).quiet()
    },
  })
  await using root = await tmpdir()
  const seeded = path.join(root.path, "seeded-bytes")
  await $`git worktree add --quiet -b snapshot-seed-bytes ${seeded} HEAD`.cwd(source.path)
  await $`git config extensions.worktreeConfig true`.cwd(source.path).quiet()
  await $`git config --worktree core.sparseCheckout true`.cwd(source.path).quiet()

  const attrs = Buffer.from("crlf.txt text\nfiltered.flt filter=snapshot-bytes\n")
  const crlf = Buffer.from("one\r\ntwo\r\n")
  const filtered = Buffer.from("lower worktree\n")
  const age = new Date(Date.now() - 10_000)
  for (const dir of [source.path, seeded]) {
    await fs.writeFile(path.join(dir, ".gitattributes"), attrs)
    await fs.writeFile(path.join(dir, "crlf.txt"), crlf)
    await fs.writeFile(path.join(dir, "filtered.flt"), filtered)
    await fs.utimes(path.join(dir, ".gitattributes"), age, age)
    await fs.utimes(path.join(dir, "crlf.txt"), age, age)
    await fs.utimes(path.join(dir, "filtered.flt"), age, age)
    await $`git add .gitattributes crlf.txt filtered.flt`.cwd(dir).quiet()
    await $`git diff --cached --quiet HEAD`.cwd(dir).quiet()
  }

  const cold = await run(source.path, (snapshot) => snapshot.track())
  const fast = await run(seeded, (snapshot) => snapshot.track())
  expect(fast.value).toBe(cold.value)

  for (const dir of [source.path, seeded]) {
    await Filesystem.write(path.join(dir, "crlf.txt"), "assistant\n")
    await Filesystem.write(path.join(dir, "filtered.flt"), "assistant\n")
  }
  const coldPatch = (await run(source.path, (snapshot) => snapshot.patch(cold.value!))).value
  const fastPatch = (await run(seeded, (snapshot) => snapshot.patch(fast.value!))).value
  await run(source.path, (snapshot) => snapshot.revert([coldPatch]))
  await run(seeded, (snapshot) => snapshot.revert([fastPatch]))
  expect(await fs.readFile(path.join(seeded, "crlf.txt"))).toEqual(
    await fs.readFile(path.join(source.path, "crlf.txt")),
  )
  expect(await fs.readFile(path.join(seeded, "filtered.flt"))).toEqual(
    await fs.readFile(path.join(source.path, "filtered.flt")),
  )
})

test(
  "regular primary checkout materializes a durable split-index snapshot",
  async () => {
    await using tmp = await tmpdir({
      git: true,
      init: setup,
    })
    await dirty(tmp.path)
    await $`git update-index --split-index`.cwd(tmp.path).quiet()
    const index = (await $`git rev-parse --path-format=absolute --git-path index`.cwd(tmp.path).text()).trim()
    const original = await fs.readFile(index)

    const result = await run(tmp.path, durable)
    expect(result.value).toBeTruthy()
    const common = (await $`git rev-parse --path-format=absolute --git-common-dir`.cwd(tmp.path).text()).trim()
    const alt = path.join(result.gitdir, "objects", "info", "alternates")
    expect(await fs.readFile(index)).toEqual(original)

    await fs.writeFile(alt, `${path.join(common, "objects")}\n`)
    await fs.rename(alt, `${alt}.materializing`)
    const sourceRef = KiloSnapshotMaterialize.ref(result.gitdir)
    const sourceHash = (await $`git write-tree`.cwd(tmp.path).text()).trim()
    await $`git --git-dir=${common} update-ref ${sourceRef} ${sourceHash}`.quiet()
    await disposeAllInstances()
    await run(tmp.path, (snapshot) =>
      Effect.gen(function* () {
        yield* snapshot.init()
        yield* Effect.promise(() =>
          waitFor(async () => {
            const pending = await Promise.all(
              [alt, `${alt}.materializing`].map((file) =>
                fs.access(file).then(
                  () => true,
                  () => false,
                ),
              ),
            )
            const pinned = (
              await $`git --git-dir=${common} rev-parse --verify --quiet ${sourceRef}`.nothrow().text()
            ).trim()
            return !pending.some(Boolean) && !pinned
          }, "interrupted snapshot materialization did not resume"),
        )
      }),
    )
    expect((await $`git --git-dir=${common} rev-parse --verify --quiet ${sourceRef}`.nothrow().text()).trim()).toBe("")
    expect((await run(tmp.path, (snapshot) => snapshot.patch(result.value!))).value.files).toEqual([])

    const expired = `refs/kilo/snapshots/1/${result.value!}`
    await $`git --git-dir=${result.gitdir} update-ref ${expired} ${result.value!}`.quiet()
    await run(tmp.path, (snapshot) => snapshot.cleanup())
    expect(
      (await $`git --git-dir=${result.gitdir} rev-parse --verify --quiet ${expired}`.nothrow().text()).trim(),
    ).toBe("")
    expect((await $`git --git-dir=${result.gitdir} for-each-ref refs/kilo/snapshots`.text()).trim()).toContain(
      result.value!,
    )

    const locked = `refs/kilo/snapshots/2/${result.value!}`
    await $`git --git-dir=${result.gitdir} update-ref ${locked} ${result.value!}`.quiet()
    const lock = path.join(result.gitdir, `${locked}.lock`)
    await Filesystem.write(lock, "")
    const orphanFile = path.join(tmp.path, "orphan.txt")
    await Filesystem.write(orphanFile, "old orphan\n")
    const orphan = (await $`git --git-dir=${result.gitdir} hash-object -w ${orphanFile}`.text()).trim()
    const loose = path.join(result.gitdir, "objects", orphan.slice(0, 2), orphan.slice(2))
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    await fs.utimes(loose, old, old)
    try {
      await run(tmp.path, (snapshot) => snapshot.cleanup())
      expect((await $`git --git-dir=${result.gitdir} rev-parse --verify ${locked}`.text()).trim()).toBe(result.value!)
      expect((await $`git --git-dir=${result.gitdir} cat-file -e ${orphan}`.nothrow()).exitCode).not.toBe(0)
    } finally {
      await fs.rm(lock)
    }

    await $`git --git-dir=${result.gitdir} gc --prune=now`.quiet()
    const objects = path.join(common, "objects")
    const hidden = path.join(common, "objects.hidden")
    await fs.rename(objects, hidden)
    try {
      await $`git --git-dir=${result.gitdir} fsck --connectivity-only --no-dangling --no-reflogs`.quiet()
      await $`git --git-dir=${result.gitdir} cat-file -e ${result.value!}^{tree}`.quiet()
    } finally {
      await fs.rename(hidden, objects)
    }
  },
  { timeout: 35_000 },
)

test("interrupted seed removes borrowed state after source gc", async () => {
  await using source = await tmpdir({
    git: true,
    init: async (dir) => {
      await Filesystem.write(path.join(dir, "tracked.txt"), "tracked\n")
      await $`git add tracked.txt`.cwd(dir).quiet()
      await $`git commit -m tracked`.cwd(dir).quiet()
    },
  })
  await using root = await tmpdir()
  const gitdir = path.join(root.path, "snapshot.git")
  await $`git init --bare ${gitdir}`.quiet()
  const index = (await $`git rev-parse --path-format=absolute --git-path index`.cwd(source.path).text()).trim()
  const original = await fs.readFile(index)
  const ref = KiloSnapshotMaterialize.ref(gitdir)

  await Effect.runPromise(
    Effect.gen(function* () {
      const process = yield* AppProcess.Service
      const fsys = yield* FSUtil.Service
      const reached = yield* Deferred.make<void>()
      const raw = (cmd: string[], opts?: { cwd?: string; env?: Record<string, string>; stdin?: string }) =>
        process
          .run(ChildProcess.make("git", cmd, { cwd: opts?.cwd, env: opts?.env, extendEnv: true }), {
            stdin: opts?.stdin,
          })
          .pipe(
            Effect.map((result) => ({
              code: ChildProcessSpawner.ExitCode(result.exitCode),
              text: result.stdout.toString("utf8"),
              stderr: result.stderr.toString("utf8"),
            })),
            Effect.catch((err) =>
              Effect.succeed({
                code: ChildProcessSpawner.ExitCode(1),
                text: "",
                stderr: String(err),
              }),
            ),
          )
      const git = (cmd: string[], opts?: { cwd?: string; env?: Record<string, string>; stdin?: string }) => {
        // Hang the first snapshot-index command after the source pin: read-tree on the
        // cold path, or the entry listing when the seed reuses the source index.
        const read =
          cmd[cmd.indexOf("--git-dir") + 1] === gitdir &&
          ((cmd.includes("read-tree") && cmd.at(-1) !== "--empty") || cmd.includes("ls-files"))
        if (read) return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
        return raw(cmd, opts)
      }
      const fiber = yield* KiloSnapshotSeed.seed({
        dir: source.path,
        worktree: source.path,
        gitdir,
        limit: 2 * 1024 * 1024,
        git,
        fs: fsys,
      }).pipe(Effect.forkChild)
      yield* Deferred.await(reached)

      const hash = yield* Effect.promise(() => $`git --git-dir=${source.path}/.git rev-parse ${ref}`.text())
      yield* Effect.promise(() => $`git gc --prune=now`.cwd(source.path).quiet())
      yield* Effect.promise(() => $`git --git-dir=${source.path}/.git cat-file -e ${hash.trim()}^{tree}`.quiet())
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.provide(infra)),
  )

  expect(await fs.readFile(index)).toEqual(original)
  expect((await $`git --git-dir=${source.path}/.git rev-parse --verify --quiet ${ref}`.nothrow().text()).trim()).toBe(
    "",
  )
  for (const file of [
    path.join(gitdir, "seed.index"),
    path.join(gitdir, "seed.index.lock"),
    path.join(gitdir, "objects", "info", "alternates"),
    path.join(gitdir, "objects", "info", "alternates.seed"),
    path.join(gitdir, "seed-objects"),
  ]) {
    await expect(fs.access(file)).rejects.toThrow()
  }
})

test("regular seed keeps source stat data except for rewritten or flagged entries", async () => {
  const init = async (dir: string) => {
    // Git for Windows defaults to autocrlf=true, which takes the cold path.
    await $`git config core.autocrlf false`.cwd(dir).quiet()
    await $`git config filter.snapshot-keep.clean "tr a-z A-Z"`.cwd(dir).quiet()
    await $`git config filter.snapshot-keep.smudge cat`.cwd(dir).quiet()
    await Filesystem.write(path.join(dir, ".gitattributes"), "*.flt filter=snapshot-keep\n")
    await Filesystem.write(path.join(dir, "plain.txt"), "plain\n")
    await Filesystem.write(path.join(dir, "filtered.flt"), "filtered\n")
    await Filesystem.write(path.join(dir, "assume.txt"), "assume\n")
    await Filesystem.write(path.join(dir, "skip.txt"), "skip\n")
    await $`git add .`.cwd(dir).quiet()
    await $`git commit -m baseline`.cwd(dir).quiet()
    await $`git update-index --assume-unchanged assume.txt`.cwd(dir).quiet()
    await $`git update-index --skip-worktree skip.txt`.cwd(dir).quiet()
    await $`git status --porcelain`.cwd(dir).quiet()
  }
  const seed = (dir: string, gitdir: string, init = true) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const process = yield* AppProcess.Service
        const fsys = yield* FSUtil.Service
        const git = (cmd: string[], opts?: { cwd?: string; env?: Record<string, string>; stdin?: string }) =>
          process
            .run(ChildProcess.make("git", cmd, { cwd: opts?.cwd, env: opts?.env, extendEnv: true }), {
              stdin: opts?.stdin,
            })
            .pipe(
              Effect.map((result) => ({
                code: ChildProcessSpawner.ExitCode(result.exitCode),
                text: result.stdout.toString("utf8"),
                stderr: result.stderr.toString("utf8"),
              })),
              Effect.catch((err) =>
                Effect.succeed({ code: ChildProcessSpawner.ExitCode(1), text: "", stderr: String(err) }),
              ),
            )
        if (init) yield* Effect.promise(() => $`git init --bare ${gitdir}`.quiet())
        const out: KiloSnapshotSeed.Output = yield* KiloSnapshotSeed.seed({
          dir,
          worktree: dir,
          gitdir,
          limit: 2 * 1024 * 1024,
          git,
          fs: fsys,
        })
        return out
      }).pipe(Effect.provide(infra)),
    )
  const dirty = async (dir: string, gitdir: string) =>
    (await $`git --git-dir=${gitdir} --work-tree=${dir} diff-files --name-only -z`.text())
      .split("\0")
      .filter(Boolean)
      .sort()

  await using trusted = await tmpdir({ git: true, init })
  await using root = await tmpdir()
  const kept = path.join(root.path, "kept.git")
  expect((await seed(trusted.path, kept)).source).toBeTruthy()
  // Only entries a content driver rewrites or that hide worktree changes are stat-dirty.
  expect(await dirty(trusted.path, kept)).toEqual(["assume.txt", "filtered.flt", "skip.txt"])
  expect(
    (await $`git --git-dir=${kept} ls-files -v`.text()).split("\n").filter((line) => !line.startsWith("H ")),
  ).toEqual([""])

  // A driver the snapshot repository can also run (normally global LFS config) keeps its entries.
  await using shared = await tmpdir({ git: true, init })
  const same = path.join(root.path, "same.git")
  await $`git init --bare ${same}`.quiet()
  await $`git --git-dir=${same} config filter.snapshot-keep.clean "tr a-z A-Z"`.quiet()
  await $`git --git-dir=${same} config filter.snapshot-keep.smudge cat`.quiet()
  expect((await seed(shared.path, same, false)).source).toBeTruthy()
  expect(await dirty(shared.path, same)).toEqual(["assume.txt", "skip.txt"])

  // Line-ending conversion and repository-private attribute sources take the cold path.
  const everything = [".gitattributes", "assume.txt", "filtered.flt", "plain.txt", "skip.txt"]
  await using converted = await tmpdir({
    git: true,
    init: async (dir) => {
      await init(dir)
      await $`git config core.autocrlf true`.cwd(dir).quiet()
    },
  })
  const cold = path.join(root.path, "cold.git")
  expect((await seed(converted.path, cold)).source).toBeTruthy()
  expect(await dirty(converted.path, cold)).toEqual(everything)

  await using local = await tmpdir({
    git: true,
    init: async (dir) => {
      await init(dir)
      await Filesystem.write(path.join(dir, "local-attributes"), "plain.txt filter=snapshot-keep\n")
      await $`git add local-attributes`.cwd(dir).quiet()
      await $`git commit -m attributes`.cwd(dir).quiet()
      await $`git config core.attributesFile local-attributes`.cwd(dir).quiet()
    },
  })
  const hidden = path.join(root.path, "hidden.git")
  expect((await seed(local.path, hidden)).source).toBeTruthy()
  expect(await dirty(local.path, hidden)).toEqual([...everything, "local-attributes"].sort())
}, 35_000)

test("regular seed falls back for subdirectory sessions", async () => {
  await using tmp = await tmpdir({
    git: true,
    init: async (dir) => {
      await Filesystem.write(path.join(dir, "root.txt"), "root\n")
      await Filesystem.write(path.join(dir, "nested/tracked.txt"), "nested\n")
      await $`git add .`.cwd(dir).quiet()
      await $`git commit -m tracked`.cwd(dir).quiet()
    },
  })
  const dir = path.join(tmp.path, "nested")
  const result = await run(dir, (snapshot) => snapshot.track())
  expect(result.value).toBeTruthy()
  await expect(fs.access(path.join(result.gitdir, "objects", "info", "alternates"))).rejects.toThrow()
  expect((await run(dir, (snapshot) => snapshot.patch(result.value!))).value.files).toEqual([])
})

test("regular seed falls back for unmerged indexes", async () => {
  await using tmp = await tmpdir({
    git: true,
    init: async (dir) => {
      await Filesystem.write(path.join(dir, "conflict.txt"), "base\n")
      await $`git add conflict.txt`.cwd(dir).quiet()
      await $`git commit -m base`.cwd(dir).quiet()
      await $`git checkout -b other`.cwd(dir).quiet()
      await Filesystem.write(path.join(dir, "conflict.txt"), "other\n")
      await $`git commit -am other`.cwd(dir).quiet()
      await $`git checkout -`.cwd(dir).quiet()
      await Filesystem.write(path.join(dir, "conflict.txt"), "current\n")
      await $`git commit -am current`.cwd(dir).quiet()
      await $`git merge other`.cwd(dir).nothrow().quiet()
    },
  })
  const before = await $`git ls-files --unmerged`.cwd(tmp.path).text()
  expect(before).not.toBe("")

  const result = await run(tmp.path, (snapshot) => snapshot.track())
  expect(result.value).toBeTruthy()
  await expect(fs.access(path.join(result.gitdir, "objects", "info", "alternates"))).rejects.toThrow()
  expect(await $`git ls-files --unmerged`.cwd(tmp.path).text()).toBe(before)

  const file = path.join(tmp.path, "conflict.txt")
  const baseline = await fs.readFile(file, "utf8")
  await Filesystem.write(file, "assistant\n")
  const patch = (await run(tmp.path, (snapshot) => snapshot.patch(result.value!))).value
  await run(tmp.path, (snapshot) => snapshot.revert([patch]))
  expect(await fs.readFile(file, "utf8")).toBe(baseline)
})

test("regular seed falls back for sparse checkouts", async () => {
  await using tmp = await tmpdir({
    git: true,
    init: async (dir) => {
      await Filesystem.write(path.join(dir, "inside/tracked.txt"), "tracked\n")
      await Filesystem.write(path.join(dir, "outside/tracked.txt"), "outside\n")
      await $`git add .`.cwd(dir).quiet()
      await $`git commit -m tracked`.cwd(dir).quiet()
      await $`git sparse-checkout set --cone --sparse-index inside`.cwd(dir).quiet()
    },
  })

  const result = await run(tmp.path, (snapshot) => snapshot.track())
  expect(result.value).toBeTruthy()
  await expect(fs.access(path.join(result.gitdir, "objects", "info", "alternates"))).rejects.toThrow()

  const file = path.join(tmp.path, "inside/tracked.txt")
  await Filesystem.write(file, "assistant change\n")
  const patch = (await run(tmp.path, (snapshot) => snapshot.patch(result.value!))).value
  expect(patch.files).toEqual([fwd(file)])
  await run(tmp.path, (snapshot) => snapshot.revert([patch]))
  expect(await fs.readFile(file, "utf8")).toBe("tracked\n")
})

test.skipIf(process.platform === "win32")(
  "regular seed does not run the worktree fsmonitor command or git hooks",
  async () => {
    await using tmp = await tmpdir({
      git: true,
      init: async (dir) => {
        await $`git config core.autocrlf false`.cwd(dir).quiet()
        await Filesystem.write(path.join(dir, "tracked.txt"), "tracked\n")
        await $`git add tracked.txt`.cwd(dir).quiet()
        await $`git commit -m tracked`.cwd(dir).quiet()
      },
    })
    const monitor = path.join(tmp.path, "fsmonitor-ran")
    const hooked = path.join(tmp.path, "hook-ran")
    const hooks = path.join(tmp.path, "hooks")
    await Filesystem.write(path.join(hooks, "reference-transaction"), `#!/bin/sh\ntouch '${hooked}'\n`)
    await fs.chmod(path.join(hooks, "reference-transaction"), 0o755)
    // Files the agent could write with edit access; set last so setup git calls do not trigger them.
    await $`git config core.hooksPath ${hooks}`.cwd(tmp.path).quiet()
    await $`git config core.fsmonitor ${`touch '${monitor}' #`}`.cwd(tmp.path).quiet()

    const result = await run(tmp.path, (snapshot) => snapshot.track())
    expect(result.value).toBeTruthy()
    await expect(fs.access(monitor)).rejects.toThrow()
    await expect(fs.access(hooked)).rejects.toThrow()
  },
)
