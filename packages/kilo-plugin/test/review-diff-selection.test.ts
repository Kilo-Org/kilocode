import path from "node:path"
import { execFileSync } from "node:child_process"
import { chmodSync, unlinkSync } from "node:fs"
import { describe, expect } from "bun:test"
import { DateTime, Effect, Layer } from "effect"
import { Bus } from "@opencode/core/bus"
import { Command } from "@opencode/core/command"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Mcp } from "@opencode/core/mcp/index"
import { AbsolutePath } from "@opencode/core/schema"
import { Location as LocationSchema } from "@opencode/schema/location"
import { Session } from "@opencode/schema/session"
import { SessionInbox } from "@opencode/schema/session-inbox"
import { SessionMessage } from "@opencode/schema/session-message"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { location } from "../../core/test/fixture/location"
import { emptyMcpLayer } from "../../core/test/fixture/mcp"
import { withTempDir } from "../../core/test/fixture/tmpdir"
import { testEffect } from "../../core/test/lib/effect"
import { host } from "../../core/test/plugin/host"
import { KiloReview } from "../src/review"
import { initScope } from "../src/review/scope"

const directory = AbsolutePath.make("/repo")
const locationLayer = Layer.succeed(Location.Service, Location.Service.of(location({ directory })))
const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Command.node, Mcp.node, Bus.node]), [
    Mcp.node.replace(emptyMcpLayer),
    Location.node.replace(locationLayer),
  ]),
)

const unixEffect = process.platform === "win32" ? it.effect.skip : it.effect

describe("review diff selection", () => {
  // The fixture fakes `gh`/`git` with `#!/bin/sh` scripts on a `:`-joined PATH, which Windows cannot run.
  unixEffect("gathers only the selected target's diff", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const originalPath = process.env.PATH
        yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const gh = path.join(tmp.path, "gh")
            await Bun.write(gh, "#!/bin/sh\nexit 0\n")
            chmodSync(gh, 0o755)
            execFileSync("git", ["init"], { cwd: tmp.path, stdio: "pipe" })
            execFileSync("git", ["remote", "add", "origin", "https://github.com/basicx/example.git"], {
              cwd: tmp.path,
              stdio: "pipe",
            })
            process.env.PATH = `${tmp.path}${path.delimiter}${originalPath}`
          }),
          () => Effect.sync(() => { process.env.PATH = originalPath }),
        )
        yield* Effect.promise(() =>
          Bun.write(path.join(tmp.path, ".kilo", "metadata.json"), '{"parentBranch":"main","remote":"origin"}'),
        )
        const command = yield* Command.Service
        const reviewLocation = location({ directory: AbsolutePath.make(tmp.path) })
        const publicLocation = LocationSchema.PublicRef.make(reviewLocation)
        const calls: string[] = []
        const prompts: string[] = []
        const changed = { file: "working.ts", additions: 1, deletions: 0, status: "modified" as const }
        const patch = { ...changed, patch: "@@ -0,0 +1 @@\n+working patch" }
        let dirty = true
        let failDiff = false
        let current: string | undefined = "feature"
        const context = host({
          location: reviewLocation,
          vcs: {
            ...host({}).vcs,
            get: () => Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current } } }),
            branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "feature"] }) },
            status: () =>
              Effect.sync(() => {
                calls.push("status")
                return { location: publicLocation, data: dirty ? [changed] : [] }
              }),
            base: () =>
              Effect.sync(() => {
                calls.push("base")
                return { location: publicLocation, data: { name: "main", ref: "main", source: "default" as const } }
              }),
            diff: (input) =>
              Effect.gen(function* () {
                calls.push(`${input.mode}:${input.base ?? ""}`)
                if (failDiff) return yield* Effect.fail(new Error("diff failed"))
                return { location: publicLocation, data: [patch] }
              }),
          },
          command: { list: () => Effect.die("unused"), transform: command.transform, reload: command.reload },
          session: {
            prompt: (input) =>
              Effect.sync(() => {
                prompts.push(input.text)
                return SessionInbox.User.make({
                  id: SessionMessage.ID.make("msg_review_diff"),
                  sessionID: input.sessionID,
                  time: { created: DateTime.makeUnsafe(0) },
                  type: "user",
                  payload: { text: input.text },
                  delivery: input.delivery ?? "steer",
                })
              }),
          },
        })
        yield* KiloReview.Plugin.effect(context)
        const sessionID = Session.ID.make("ses_review_diff")
        for (const [text, target] of [
          ["staged", "staged"],
          ["unpushed", "unpushed"],
          ["abc1234", "commit"],
          ["123", "pull-request"],
        ]) {
          yield* command.execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text } } })
          expect(calls.splice(0)).toEqual([])
          expect(prompts.at(-1)).toContain(`target: ${target}`)
        }
        yield* command.execute({
          name: "review",
          invocation: { sessionID, delivery: "steer", prompt: { text: "uncommitted" } },
        })
        expect(calls.splice(0)).toEqual(["status", "working:"])
        expect(prompts.at(-1)).toContain("working patch")
        yield* command.execute({
          name: "review",
          invocation: { sessionID, delivery: "steer", prompt: { text: "branch main" } },
        })
        expect(calls.splice(0)).toEqual(["branch:main"])
        expect(prompts.at(-1)).toContain("working patch")
        yield* command.execute({
          name: "review",
          invocation: { sessionID, delivery: "steer", prompt: { text: "branch" } },
        })
        expect(calls.splice(0)).toEqual(["base", "branch:main"])
        yield* command.execute({
          name: "review",
          invocation: { sessionID, delivery: "steer", prompt: { text: "worktree" } },
        })
        expect(calls.splice(0)).toEqual(["branch:origin/main"])
        expect(prompts.at(-1)).toContain("target: worktree")
        for (const text of ["quick", "", "deep"]) {
          yield* command.execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text } } })
          expect(calls.splice(0)).toEqual(["branch:origin/main"])
          expect(prompts.at(-1)).toContain("target: worktree")
        }
        unlinkSync(path.join(tmp.path, ".kilo", "metadata.json"))
        // A linked checkout without Agent Manager metadata can still use the Git branch base.
        const linked = {
          directory: tmp.path,
          location: { ...reviewLocation, project: { ...reviewLocation.project, canonical: directory } },
          vcs: context.vcs,
          githubRepos: new Set<string>(),
        }
        const quick = { effort: "quick" as const, guidance: "" }
        expect(yield* initScope(quick, linked)).toMatchObject({ target: "branch", base: { ref: "main" } })
        expect(calls.splice(0)).toEqual(["status", "base", "branch:main"])
        yield* command.execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "" } } })
        expect(calls.splice(0)).toEqual(["status", "working:"])
        dirty = false
        yield* command.execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "" } } })
        expect(calls.splice(0)).toEqual(["status", "base", "branch:main"])
        failDiff = true
        yield* command.execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "" } } })
        expect(calls.splice(0)).toEqual(["status", "base", "branch:main"])
        expect(prompts.at(-1)).toContain("target: commit\ncommit: HEAD")
        const error = yield* command
          .execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "branch main" } } })
          .pipe(Effect.flip)
        expect(calls.splice(0)).toEqual(["branch:main"])
        expect(String(error)).toContain("no common history")
        dirty = true
        expect(yield* initScope(quick, linked)).toMatchObject({ target: "uncommitted" })
        expect(calls.splice(0)).toEqual(["status", "base", "branch:main", "working:"])
        yield* command.execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "" } } })
        expect(calls.splice(0)).toEqual(["status", "working:"])
        expect(prompts.at(-1)).toContain("target: uncommitted")
        expect(prompts.at(-1)).not.toContain("working patch")
        dirty = false
        const empty = yield* command
          .execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "uncommitted" } } })
          .pipe(Effect.flip)
        expect(calls.splice(0)).toEqual(["status"])
        expect(String(empty)).toContain("No changes to review")
        current = undefined
        yield* command.execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "" } } })
        expect(calls.splice(0)).toEqual(["status"])
        expect(prompts.at(-1)).toContain("target: commit\ncommit: HEAD")
        const detached = yield* command
          .execute({ name: "review", invocation: { sessionID, delivery: "steer", prompt: { text: "branch main" } } })
          .pipe(Effect.flip)
        expect(calls.splice(0)).toEqual([])
        expect(String(detached)).toContain("detached")
      }),
    ),
  )
})
