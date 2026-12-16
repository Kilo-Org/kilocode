import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DateTime, Effect, Layer, Schema } from "effect"
import { Bus } from "@opencode/core/bus"
import { Command } from "@opencode/core/command"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Mcp } from "@opencode/core/mcp/index"
import { CommandPlugin } from "@opencode/core/plugin/command"
import { AbsolutePath } from "@opencode/core/schema"
import { QuestionTool } from "@opencode/core/tool/plugin/question"
import { Session } from "@opencode/schema/session"
import { SessionInbox } from "@opencode/schema/session-inbox"
import { SessionMessage } from "@opencode/schema/session-message"
import { Location as LocationSchema } from "@opencode/schema/location"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { location } from "../../core/test/fixture/location"
import { emptyMcpLayer } from "../../core/test/fixture/mcp"
import { testEffect } from "../../core/test/lib/effect"
import { host } from "../../core/test/plugin/host"
import { KiloReview } from "../src/review"
import { generatePrompt } from "../src/review/prompt"

const directory = AbsolutePath.make("/repo")
const locationLayer = Layer.succeed(Location.Service, Location.Service.of(location({ directory })))
const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Command.node, Mcp.node, Bus.node]), [
    Mcp.node.replace(emptyMcpLayer),
    Location.node.replace(locationLayer),
  ]),
)

const unixLive = process.platform === "win32" ? it.live.skip : it.live

describe("review command registration", () => {
  it.effect("shows help without a repository or model", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const bus = yield* Bus.Service
      const notices: string[] = []
      const unsubscribe = yield* bus.listen((event) => Effect.sync(() => {
        if (event.type === "session.synthetic") notices.push((event.data as { text: string }).text)
      }))
      yield* Effect.addFinalizer(() => unsubscribe)
      const context = host({
        command: { list: () => Effect.die("unused"), transform: command.transform, reload: command.reload },
        vcs: { ...host({}).vcs, get: () => Effect.die("unexpected vcs.get") },
        session: { prompt: () => Effect.die("unexpected session.prompt") },
      })
      yield* KiloReview.Plugin.effect(context)
      yield* command.execute({ name: "review", invocation: { sessionID: Session.ID.make("ses_review_help"), prompt: { text: "--help" }, delivery: "steer" } })
      expect(notices).toHaveLength(1)
      expect(notices[0]).toContain("Usage: /review")
      expect(notices[0]).toContain("worktree")
      expect(notices[0]).toContain("--effort <1-10>")
    }),
  )

  it.effect("replaces the built-in review and prompts the invoking session with the Kilo prompt", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const prompts: { sessionID: string; text: string; delivery?: string; metadata?: Record<string, unknown> }[] = []
      const context = host({
        // A clean default branch: nothing to review locally, so the injection never needs the working tree.
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "main" } } }),
          status: () => Effect.succeed({ location: publicLocation, data: [] }),
          base: () => Effect.succeed({ location: publicLocation, data: null }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main"] }) },
        },
        command: {
          list: () => Effect.die("unused command.list"),
          transform: command.transform,
          reload: command.reload,
        },
        session: {
          prompt: (input) =>
            Effect.sync(() => {
              prompts.push({
                sessionID: input.sessionID,
                text: input.text,
                delivery: input.delivery,
                metadata: input.metadata,
              })
              return SessionInbox.User.make({
                id: SessionMessage.ID.make("msg_review_test"),
                sessionID: input.sessionID,
                time: { created: DateTime.makeUnsafe(0) },
                type: "user",
                payload: { text: input.text },
                delivery: input.delivery ?? "steer",
              })
            }),
        },
      })
      // The built-in plugins run before the Kilo plugins.
      yield* CommandPlugin.Plugin.effect(context).pipe(Effect.provide(locationLayer))
      expect((yield* command.get("review"))?.description).toBe(
        "review changes [commit|branch|pr], defaults to uncommitted",
      )
      yield* KiloReview.Plugin.effect(context)

      expect(yield* command.get("review")).toEqual({
        name: "review",
        description: KiloReview.description,
      })
      expect((yield* command.list()).filter((item) => item.name === "review")).toHaveLength(1)
      expect((yield* command.get("review"))?.description).not.toContain("worktree")

      const sessionID = Session.ID.make("ses_review_test")
      for (const text of ["  staged focus on auth $& $$  ", "", "quick"])
        yield* command.execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
      expect(prompts).toEqual([
        {
          sessionID,
          text: generatePrompt({
            args: { effort: "normal", guidance: "focus on auth $& $$" },
            scope: { target: "staged", context: { upstream: undefined } },
          }),
          delivery: "steer",
          metadata: { kilo: { injected: { title: "/review staged focus on auth $& $$" } } },
        },
        {
          sessionID,
          text: generatePrompt({
            args: { effort: "normal", guidance: "" },
            scope: { target: "commit", ref: "HEAD", context: { upstream: undefined } },
          }),
          delivery: "steer",
          metadata: { kilo: { injected: { title: "/review" } } },
        },
        {
          sessionID,
          text: generatePrompt({
            args: { effort: "quick", guidance: "" },
            scope: { target: "commit", ref: "HEAD", context: { upstream: undefined } },
          }),
          delivery: "steer",
          metadata: { kilo: { injected: { title: "/review quick" } } },
        },
      ])
      expect(prompts[0].text).toContain("## User Guidance\n\n<user-guidance>\nfocus on auth $&amp; $$\n</user-guidance>")
    }),
  )

  it.effect("fails without prompting when the effort is invalid", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () => Effect.die("unexpected vcs.get"),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main"] }) },
        },
        command: {
          list: () => Effect.die("unused command.list"),
          transform: command.transform,
          reload: command.reload,
        },
        session: { prompt: () => Effect.die("unexpected session.prompt") },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_invalid_effort")
      for (const text of ["--effort", "--effort 11", "--effort 1234567", "staged --effort 0"]) {
        const error = yield* command
          .execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
          .pipe(Effect.flip)
        expect(String(error)).toContain("`--effort` takes a number from 1 to 10.")
      }
    }),
  )

  it.effect("fails without prompting when an explicitly named base does not resolve", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const attempted: (string | undefined)[] = []
      let inferred = 0
      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "feature" } } }),
          status: () => Effect.succeed({ location: publicLocation, data: [] }),
          base: () =>
            Effect.sync(() => {
              inferred++
              return { location: publicLocation, data: { name: "main", ref: "main", source: "default" as const } }
            }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "feature"] }) },
          diff: (input) =>
            Effect.sync(() => attempted.push(input.base)).pipe(Effect.andThen(Effect.fail(new Error("invalid base")))),
        },
        command: {
          list: () => Effect.die("unused command.list"),
          transform: command.transform,
          reload: command.reload,
        },
        session: { prompt: () => Effect.die("unexpected session.prompt") },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_invalid_base")
      const forms = [
        "branch against nonexistent",
        "branch base nonexistent",
        "branch vs nonexistent",
        "branch compare to nonexistent",
        "branch base=nonexistent",
        "branch focus on auth base=nonexistent",
        "branch quick base=nonexistent",
        "base=nonexistent",
      ]
      for (const text of forms) {
        const error = yield* command
          .execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
          .pipe(Effect.flip)
        expect(String(error)).toContain("The base ref `nonexistent` was not found or has no common history")
      }
      expect(attempted).toEqual(forms.map(() => "nonexistent"))
      for (const text of ["branch base=--output=x", "branch against --output=x", "branch focus base=--output=x"]) {
        const error = yield* command
          .execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
          .pipe(Effect.flip)
        expect(String(error)).toContain("A base ref cannot start with `-`.")
      }
      expect(attempted).toHaveLength(forms.length)
      expect(inferred).toBe(0)
    }),
  )

  it.effect("an explicit branch review falls back to the default branch when no reflog base is found", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const attempted: (string | undefined)[] = []
      const prompts: string[] = []
      const changed = { file: "a.ts", additions: 1, deletions: 0, status: "modified" as const, patch: "" }
      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({
              location: publicLocation,
              data: { provider: "git", branch: { current: "feature", default: "main" } },
            }),
          status: () => Effect.die("unexpected vcs.status"),
          base: () => Effect.succeed({ location: publicLocation, data: null }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "feature"] }) },
          diff: (input) =>
            Effect.sync(() => {
              attempted.push(input.base)
              return { location: publicLocation, data: [changed] }
            }),
        },
        command: { list: () => Effect.die("unused command.list"), transform: command.transform, reload: command.reload },
        session: {
          prompt: (input) =>
            Effect.sync(() => {
              prompts.push(input.text)
              return {} as never
            }),
        },
      })
      yield* KiloReview.Plugin.effect(context)
      yield* command.execute({
        name: "review",
        invocation: { sessionID: Session.ID.make("ses_review_default"), prompt: { text: "branch" }, delivery: "steer" },
      })
      expect(attempted).toEqual(["main"])
      expect(prompts[0]).toContain("base: main (from default)")
    }),
  )

  // The fixture fakes `gh`/`git` with `#!/bin/sh` scripts on a `:`-joined PATH, which Windows cannot run.
  unixLive("resolves a PR base for published and local commits and preserves divergent histories", () =>
    Effect.gen(function* () {
      const originalPath = process.env.PATH
      const originalRepo = process.env.GH_REPO
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(path.join(os.tmpdir(), "review-command-"))),
        (dir) => Effect.sync(() => {
          process.env.PATH = originalPath
          if (originalRepo === undefined) delete process.env.GH_REPO
          else process.env.GH_REPO = originalRepo
          rmSync(dir, { recursive: true, force: true })
        }),
      )
      const repo = path.join(root, "repo")
      const bin = path.join(root, "bin")
      mkdirSync(repo)
      mkdirSync(bin)
      const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim()
      const commit = (message: string) => {
        git("add", ".")
        git("commit", "--allow-empty", "-m", message)
      }
      const file = (name: string, text: string) => writeFileSync(path.join(repo, name), text)
      git("init", "-b", "main")
      // CI runners have no global git identity, so give the temp repo one for every commit it makes.
      git("config", "user.name", "Test")
      git("config", "user.email", "test@example.test")
      git("config", "commit.gpgsign", "false")
      git("config", "core.hooksPath", "/dev/null")
      file("initial.txt", "initial\n")
      commit("initial")
      git("checkout", "-b", "release/2")
      file("release.txt", "release\n")
      commit("release")
      const base = git("rev-parse", "HEAD")
      git("checkout", "main")
      file("default-only.txt", "default\n")
      commit("default")
      git("checkout", "-b", "feature", "release/2")
      file("published.txt", "published\n")
      commit("published")
      const published = git("rev-parse", "HEAD")
      git("remote", "add", "fork", "https://github.com/fork/project.git")
      git("update-ref", "refs/remotes/fork/feature", published)
      git("branch", "--set-upstream-to=fork/feature")
      file("local.txt", "local\n")
      commit("local")
      const prURL = "https://github.enterprise.test/base/project/pull/42"
      const authCalls = path.join(root, "gh-auth")
      process.env.GH_REPO = "github.enterprise.test/base/project"
      const gh = (head: string, baseRefOid = base) => {
        const response = { number: 42, state: "OPEN", baseRefName: "release/2", baseRefOid, headRefOid: head, url: prURL }
        writeFileSync(path.join(bin, "gh"), `#!/bin/sh
if [ "$1" = auth ]; then
  printf 'auth\\n' >> '${authCalls}'
  printf '%s\\n' '{"hosts":{"github.enterprise.test":[{"state":"success"}]}}'
  exit 0
fi
[ "$GH_REPO" = 'github.enterprise.test/base/project' ] && [ "$#" = 4 ] || exit 1
printf '%s\\n' '${JSON.stringify(response)}'
`)
        chmodSync(path.join(bin, "gh"), 0o755)
      }
      gh(published)
      process.env.PATH = `${bin}${path.delimiter}${originalPath}`
      const command = yield* Command.Service
      const bus = yield* Bus.Service
      const notices: string[] = []
      const unsubscribe = yield* bus.listen((event) => Effect.sync(() => {
        if (event.type === "tui.toast.show") notices.push((event.data as { message: string }).message)
      }))
      yield* Effect.addFinalizer(() => unsubscribe)
      const projectDirectory = AbsolutePath.make(repo)
      const projectLocation = location({ directory: projectDirectory })
      const publicLocation = LocationSchema.PublicRef.make(projectLocation)
      const prompts: string[] = []
      const bases: (string | undefined)[] = []
      const context = host({
        location: projectLocation,
        vcs: {
          ...host({}).vcs,
          get: () => Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "feature", default: "main" } } }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "release/2", "feature"] }) },
          base: () => Effect.succeed({ location: publicLocation, data: { name: "main", ref: "main", source: "default" as const } }),
          status: () => Effect.sync(() => ({
            location: publicLocation,
            data: git("status", "--porcelain") ? [{ file: "published.txt", additions: 1, deletions: 1, status: "modified" as const }] : [],
          })),
          diff: (input) => Effect.sync(() => {
            if (input.mode === "branch") bases.push(input.base)
            const from = input.mode === "branch" && input.base ? git("merge-base", "HEAD", input.base) : "HEAD"
            const stats = git("diff", "--numstat", from)
            return {
              location: publicLocation,
              data: stats ? stats.split("\n").map((line) => {
                const [additions, deletions, name] = line.split("\t")
                return { file: name, additions: Number(additions), deletions: Number(deletions), status: "modified" as const, patch: git("diff", from, "--", name) }
              }) : [],
            }
          }),
        },
        command: {
          list: () => Effect.die("unused command.list"),
          transform: command.transform,
          reload: command.reload,
        },
        session: {
          prompt: (input) => Effect.sync(() => {
            prompts.push(input.text)
            return SessionInbox.User.make({
              id: SessionMessage.ID.make("msg_review_pr"),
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
      const sessionID = Session.ID.make("ses_review_pr")
      const run = (text: string) => command.execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })

      yield* run("")
      expect(bases.at(-1)).toBe(base)
      expect(prompts.at(-1)).toContain("target: pull-request and local commits")
      expect(prompts.at(-1)).toContain("gh pr diff '" + prURL + "'`")
      expect(prompts.at(-1)).toContain(`git diff '${published}' HEAD`)

      const ghCalled = path.join(root, "gh-called")
      writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nif [ "$1" = auth ]; then exit 0; fi\ntouch '${ghCalled}'\nexit 1\n`)
      for (const text of ["branch against main", "staged", "unpushed", published, "42"]) {
        yield* run(text)
        expect(existsSync(ghCalled)).toBe(false)
      }
      expect(bases.at(-1)).toBe("main")
      expect(prompts.at(-5)).toContain("base: main (from argument)")
      file("published.txt", "uncommitted\n")
      yield* run("")
      expect(existsSync(ghCalled)).toBe(false)
      expect(prompts.at(-1)).toContain("target: uncommitted")
      expect(prompts.at(-1)).toContain("+uncommitted")
      file("published.txt", "published\n")

      const metadata = path.join(".git", "kilo-agent-manager-metadata.json")
      file(metadata, JSON.stringify({ parentBranch: "release/2" }))
      yield* run("quick")
      expect(prompts.at(-1)).toContain("target: worktree")
      expect(prompts.at(-1)).toContain("base: release/2 (from worktree)")
      expect(prompts.at(-1)).toContain("+published")
      expect(prompts.at(-1)).toContain("+local")
      expect(prompts.at(-1)).not.toContain("+release")
      expect(prompts.at(-1)).toContain("Quick review: do NOT spawn sub-agents")
      file("staged.txt", "staged\n")
      git("add", "staged.txt")
      file("initial.txt", "unstaged\n")
      yield* run("--quick")
      for (const change of ["+published", "+local", "+staged", "+unstaged"]) expect(prompts.at(-1)).toContain(change)
      expect(existsSync(ghCalled)).toBe(false)
      yield* run("staged quick")
      expect(prompts.at(-1)).toContain("target: staged")
      yield* run("uncommitted quick")
      expect(prompts.at(-1)).toContain("target: uncommitted")
      expect(prompts.at(-1)).not.toContain("+published")
      file("staged.txt", "")
      yield* run("quick")
      expect(prompts.at(-1)).toContain("target: worktree")
      expect(prompts.at(-1)).toContain('staged and unstaged: "staged.txt"')
      expect(prompts.at(-1)).toContain("git diff --cached -- <file>")
      expect(prompts.at(-1)).not.toContain("The complete diff is below")
      git("restore", "--staged", "--worktree", "initial.txt", "staged.txt")
      rmSync(path.join(repo, metadata))

      gh(published, "f".repeat(40))
      yield* run("")
      expect(prompts.at(-1)).toContain("target: pull-request and local commits")
      expect(prompts.at(-1)).toContain("gh pr diff '" + prURL + "'`")
      expect(prompts.at(-1)).toContain(`git diff '${published}' HEAD`)

      git("checkout", "-b", "published", published)
      file("remote.txt", "remote-only\n")
      commit("remote")
      const remoteHead = git("rev-parse", "HEAD")
      git("update-ref", "refs/remotes/fork/feature", remoteHead)
      git("checkout", "feature")
      gh(remoteHead)
      yield* run("")
      expect(prompts.at(-1)).toContain("target: pull-request and local commits")
      expect(prompts.at(-1)).toContain("gh pr diff '" + prURL + "'`")
      expect(prompts.at(-1)).toContain(`git diff '${published}' HEAD`)
      expect(prompts.at(-1)).toContain(`git log '${remoteHead}'..HEAD`)
      expect(git("diff", published, "HEAD")).toContain("+local")
      expect(git("diff", published, "HEAD")).not.toContain("remote-only")
      expect(git("diff", base, remoteHead)).toContain("+remote-only")

      yield* run("unpushed")
      expect(prompts.at(-1)).toContain("git merge-base @{u} HEAD")
      expect(prompts.at(-1)).toContain("git diff <merge-base> HEAD")
      expect(prompts.at(-1)).not.toContain("git diff @{u}..HEAD")
      expect(git("merge-base", "@{u}", "HEAD")).toBe(published)
      expect(git("diff", git("merge-base", "@{u}", "HEAD"), "HEAD")).not.toContain("remote-only")

      git("revert", "--no-edit", published)
      yield* run("")
      expect(prompts.at(-1)).toContain("target: pull-request and local commits")
      expect(prompts.at(-1)).toContain("gh pr diff '" + prURL + "'`")
      expect(prompts.at(-1)).toContain(`git diff '${published}' HEAD`)

      gh("e".repeat(40))
      const error = yield* run("").pipe(Effect.flip)
      expect(String(error)).toContain("head cannot be compared with local commits")

      expect(readFileSync(authCalls, "utf8")).toBe("auth\n")
      writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' '{"hosts":{}}'\n`)
      yield* KiloReview.Plugin.effect(context)
      const count = prompts.length
      yield* run("staged")
      expect(prompts).toHaveLength(count + 1)
      expect(notices.at(-1)).toContain("has no authenticated accounts")
      const failure = yield* run("42").pipe(Effect.flip)
      expect(String(failure)).toContain("is required to review a pull request")
      expect(prompts).toHaveLength(count + 1)
      rmSync(path.join(bin, "gh"))
      process.env.PATH = bin
      yield* KiloReview.Plugin.effect(context)
      const missing = yield* run("42").pipe(Effect.flip)
      expect(String(missing)).toContain("is required to review a pull request")
      expect(prompts).toHaveLength(count + 1)
    }),
    30_000,
  )

  it.live("detects REVIEW.md at the project root on every review and instructs the model to read it", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(path.join(os.tmpdir(), "review-policy-command-"))),
        (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      )
      // The session sits in a subdirectory: the policy still comes from the project root.
      mkdirSync(path.join(root, "packages"))
      const command = yield* Command.Service
      const projectLocation = location(
        { directory: AbsolutePath.make(path.join(root, "packages")) },
        { projectDirectory: AbsolutePath.make(root) },
      )
      const publicLocation = LocationSchema.PublicRef.make(projectLocation)
      const prompts: string[] = []
      const context = host({
        location: projectLocation,
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "main" } } }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main"] }) },
        },
        command: { list: () => Effect.die("unused command.list"), transform: command.transform, reload: command.reload },
        session: {
          prompt: (input) =>
            Effect.sync(() => {
              prompts.push(input.text)
              return {} as never
            }),
        },
      })
      yield* KiloReview.Plugin.effect(context)
      const run = (text = "staged") =>
        command.execute({
          name: "review",
          invocation: { sessionID: Session.ID.make("ses_review_policy"), prompt: { text }, delivery: "steer" },
        })

      yield* run()
      expect(prompts.at(-1)).toContain("the only permitted review topics")
      expect(prompts.at(-1)).not.toContain("with the `read` tool")

      // Without --local-policy, an uncommitted REVIEW.md in a non-git directory is ignored (falls back to built-in).
      writeFileSync(path.join(root, "REVIEW.md"), "Flag AGENTS.md style violations.\n")
      yield* run()
      expect(prompts.at(-1)).toContain("the only permitted review topics")

      // With --local-policy, REVIEW.md is detected at execute time and read via the read tool (never injected). The
      // read targets the exact root file the harness validated, not a path relative to the session subdirectory.
      yield* run("staged --local-policy")
      expect(prompts.at(-1)).toContain(
        `Read it with the \`read\` tool using these exact arguments: \`${JSON.stringify({ path: path.join(root, "REVIEW.md") })}\`.`,
      )
      expect(prompts.at(-1)).not.toContain("Flag AGENTS.md style violations.")
      expect(prompts.at(-1)).not.toContain("the only permitted review topics")

      // An invalid local policy (e.g. a line over 2,000 chars) falls back to built-in policy and notifies the user.
      const bus = yield* Bus.Service
      const toasts: string[] = []
      const unsubscribe = yield* bus.listen((event) =>
        Effect.sync(() => {
          if (event.type === "tui.toast.show") toasts.push((event.data as { message: string }).message)
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)
      writeFileSync(path.join(root, "REVIEW.md"), "x".repeat(2001))
      yield* run("staged --local-policy")
      expect(prompts.at(-1)).toContain("the only permitted review topics")
      expect(toasts.at(-1)).toContain("2000 characters")

      rmSync(path.join(root, "REVIEW.md"))
      yield* run("staged --local-policy")
      expect(prompts.at(-1)).toBe(prompts[0])
    }),
  )

  it.effect("fails without prompting when there is nothing to review", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "main" } } }),
          status: () => Effect.succeed({ location: publicLocation, data: [] }),
          base: () => Effect.succeed({ location: publicLocation, data: null }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main"] }) },
        },
        command: {
          list: () => Effect.die("unused command.list"),
          transform: command.transform,
          reload: command.reload,
        },
        session: { prompt: () => Effect.die("unexpected session.prompt") },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_empty")
      const error = yield* command
        .execute({ name: "review", invocation: { sessionID, prompt: { text: "uncommitted" }, delivery: "steer" } })
        .pipe(Effect.flip)
      expect(String(error)).toContain("No changes to review.")
    }),
  )
})
