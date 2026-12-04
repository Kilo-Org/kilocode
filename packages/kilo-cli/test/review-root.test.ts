import { expect, test } from "bun:test"
import { Command } from "@opencode/core/command"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { Vcs } from "@opencode/core/vcs"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpServer } from "effect/http"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"

async function git(directory: string, ...args: string[]) {
  const child = Bun.spawn(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`)
  return stdout.trim()
}

async function commit(directory: string, message: string) {
  await git(directory, "-c", "user.name=Review Test", "-c", "user.email=review@example.test", "commit", "-m", message)
}

// The host ignores the VCS `location` argument, so `ctx.vcs` sees only the session's subdirectory. The review must not
// act on that partial view as if it were complete: no false "No changes", no inline diff claimed complete.
test("review from a nested linked worktree falls back to reading the checkout from its root", async () => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "kilo-review-root-")))
  const main = path.join(temp, "repo")
  const worktree = path.join(temp, "linked")
  const nested = path.join(worktree, "inside", "deeper")
  try {
    await fs.mkdir(path.join(main, "inside", "deeper"), { recursive: true })
    await fs.mkdir(path.join(main, "outside"))
    await fs.writeFile(path.join(main, "inside", "deeper", "keep.txt"), "nested\n")
    await fs.writeFile(path.join(main, "outside", "tracked.txt"), "base\n")
    await git(main, "init", "-b", "main")
    // Windows runners set core.autocrlf, which would check the linked worktree out with CRLF and dirty it.
    await git(main, "config", "core.autocrlf", "false")
    await git(main, "add", ".")
    await commit(main, "base")
    await git(main, "worktree", "add", "-b", "feature", worktree, "main")
    const admin = await git(worktree, "rev-parse", "--absolute-git-dir")
    await fs.writeFile(path.join(admin, "kilo-agent-manager-metadata.json"), JSON.stringify({ parentBranch: "main" }))
    await fs.writeFile(path.join(main, "main-only.txt"), "not in linked worktree\n")
    await fs.writeFile(path.join(worktree, "outside", "tracked.txt"), "base\ncommitted sibling\n")
    await git(worktree, "add", "outside/tracked.txt")
    await commit(worktree, "committed change")
    await fs.writeFile(path.join(worktree, "outside", "tracked.txt"), "base\ncommitted sibling\nunstaged sibling\n")
    await fs.writeFile(path.join(worktree, "outside", "staged.txt"), "staged sibling\n")
    await git(worktree, "add", "outside/staged.txt")
    await fs.writeFile(path.join(worktree, "outside", "untracked.txt"), "untracked sibling\n")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createRoutes(
              {
                database: { path: ":memory:" },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: { directory: path.join(temp, "config"), project: false },
              },
              () => [],
              [...KiloHost.overrides, SessionExecution.node.replace(SessionExecution.noopLayer)],
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          const locations = Context.get(context, LocationServiceMap.Service)
          const sessions = Context.get(context, Session.Service)
          const ref = Location.Ref.make({ directory: AbsolutePath.make(nested) })
          yield* Effect.gen(function* () {
            yield* Plugin.awaitActivation
            const location = yield* Location.Service
            const vcs = yield* Vcs.Service
            const commands = yield* Command.Service
            expect(location.project.directory).toBe(AbsolutePath.make(worktree))
            expect(location.project.canonical).toBe(AbsolutePath.make(main))
            expect((yield* commands.get("review"))?.description).toContain("--help")
            // The original Location-scoped VCS deliberately sees no sibling changes.
            expect(yield* vcs.status()).toEqual([])
          }).pipe(Effect.provide(locations.get(ref)))

          const session = yield* sessions.create({ location: ref })
          const review = (text: string) =>
            Effect.gen(function* () {
              yield* sessions.command({ sessionID: session.id, command: "review", text })
              const item = (yield* sessions.inbox(session.id)).at(-1)
              if (item?.type !== "user") throw new Error("review prompt was not admitted")
              return item.payload.text
            })

          // The session's view is clean (every change is a sibling), so bare /review picks the branch, read from the
          // root, which covers the sibling work in progress too; explicit `--uncommitted` keeps the working tree.
          expect(yield* review("")).toContain("target: branch")
          for (const text of ["", "--uncommitted"]) {
            const prompt = yield* review(text)
            expect(prompt).toContain(text === "" ? "target: branch" : "target: uncommitted")
            expect(prompt).toContain("visible: only `inside/deeper`")
            expect(prompt).not.toContain("The complete diff is below")
            expect(prompt).toContain(text === "" ? "`git diff <merge-base>`" : "`git diff HEAD`")
            expect(prompt).toContain("Run the Git commands below with the worktree root as their working directory")
          }

          const dirty = yield* review("--worktree")
          expect(dirty).toContain("target: worktree")
          expect(dirty).toContain("base: main (from worktree)")
          expect(dirty).toContain("visible: only `inside/deeper`")
          expect(dirty).not.toContain("The complete diff is below")
          expect(dirty).toContain("`git diff <merge-base>`")

          yield* Effect.promise(async () => {
            await git(worktree, "reset", "--hard", "HEAD")
            await fs.rm(path.join(worktree, "outside", "untracked.txt"))
          })
          // Every change is outside the session's directory, so its view is clean: still no "No changes" failure.
          for (const text of ["--base main", ""]) {
            const prompt = yield* review(text)
            expect(prompt).toContain("target: branch")
            expect(prompt).toContain("visible: only `inside/deeper`")
            expect(prompt).not.toContain("The complete diff is below")
          }
          const uncommitted = yield* review("--uncommitted")
          expect(uncommitted).toContain("target: uncommitted")

          yield* Effect.promise(async () => {
            await fs.rm(path.join(admin, "kilo-agent-manager-metadata.json"))
            await fs.mkdir(path.join(worktree, ".kilo"))
            await fs.writeFile(path.join(worktree, ".kilo", "metadata.json"), JSON.stringify({ parentBranch: "main" }))
          })
          const legacy = yield* review("--worktree")
          expect(legacy).toContain("base: main (from worktree)")
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
    )
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}, 30_000)
