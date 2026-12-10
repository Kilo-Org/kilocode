import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DateTime, Deferred, Effect, Fiber, Layer } from "effect"
import { Bus } from "@opencode/core/bus"
import { Command } from "@opencode/core/command"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Mcp } from "@opencode/core/mcp/index"
import { Model } from "@opencode/core/model"
import { CommandPlugin } from "@opencode/core/plugin/command"
import { AbsolutePath } from "@opencode/core/schema"
import { Provider } from "@opencode/schema/provider"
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

/** The review harness resolves a subagent agent and asks the session's rules before creating children. */
function spawnHost() {
  const base = host({})
  return {
    agent: {
      ...base.agent,
      list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] } as never),
      get: (input: { agentID: string }) =>
        Effect.succeed({ data: { id: input.agentID, mode: "subagent", permissions: [] } } as never),
    },
    permission: { ...base.permission, assert: () => Effect.void as never },
  }
}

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
        command: { list: () => Effect.die(new Error("unused")), transform: command.transform, reload: command.reload },
        vcs: { ...host({}).vcs, get: () => Effect.die(new Error("unexpected vcs.get")) },
        session: { prompt: () => Effect.die(new Error("unexpected session.prompt")) },
      })
      yield* KiloReview.Plugin.effect(context)
      yield* command.execute({ name: "review", invocation: { sessionID: Session.ID.make("ses_review_help"), prompt: { text: "--help" }, delivery: "steer" } })
      expect(notices).toHaveLength(1)
      expect(notices[0]).toContain("Usage: /review")
      expect(notices[0]).toContain("--worktree")
      expect(notices[0]).toContain("Delegation is automatic")
      expect(notices[0]).toContain("--attn")
      expect(notices[0]).toContain("--inherit-model")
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
          list: () => Effect.die(new Error("unused command.list")),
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
      for (const text of [`  --staged --attn "focus on auth $& $$"  `, ""])
        yield* command.execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
      expect(prompts).toEqual([
        {
          sessionID,
          text: generatePrompt(
            { guidance: "focus on auth $& $$" },
            { target: "staged", context: { upstream: undefined } },
          ),
          delivery: "steer",
          metadata: { kilo: { injected: { title: `/review --staged --attn "focus on auth $& $$"` } } },
        },
        {
          sessionID,
          text: generatePrompt(
            { guidance: "" },
            { target: "commit", ref: "HEAD", context: { upstream: undefined } },
          ),
          delivery: "steer",
          metadata: { kilo: { injected: { title: "/review" } } },
        },
      ])
      expect(prompts[0].text).toContain("## User Guidance\n\n<user-guidance>\nfocus on auth $&amp; $$\n</user-guidance>")
    }),
  )

  it.effect("fails without prompting when a flag is invalid or removed", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () => Effect.die(new Error("unexpected vcs.get")),
          branch: { list: () => Effect.die(new Error("unexpected vcs.branch.list")) },
        },
        command: {
          list: () => Effect.die(new Error("unused command.list")),
          transform: command.transform,
          reload: command.reload,
        },
        session: { prompt: () => Effect.die(new Error("unexpected session.prompt")) },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_invalid_flags")
      // Review depth follows input size and model context, so the removed effort flags are unknown options now.
      for (const text of ["--quick", "--deep", "--effort 5", "--staged --effort 0"]) {
        const error = yield* command
          .execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
          .pipe(Effect.flip)
        expect(String(error)).toContain("Use `--help` to see supported `/review` flags.")
      }
      // Bare words, free text, and single-dash flags are rejected as positionals or unknown options, never as a
      // defect from a later step (which would still be truthy and hide a regression).
      for (const text of ["staged", "focus on tests", "-q", "-b main", "base main"]) {
        const error = yield* command
          .execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
          .pipe(Effect.flip)
        expect(String(error)).toMatch(/must use `--flag` syntax|Use `--help` to see supported `\/review` flags/)
      }
      void publicLocation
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
          branch: { list: () => Effect.die(new Error("unexpected vcs.branch.list")) },
          diff: (input) =>
            Effect.sync(() => attempted.push(input.base)).pipe(Effect.andThen(Effect.fail(new Error("invalid base")))),
        },
        command: {
          list: () => Effect.die(new Error("unused command.list")),
          transform: command.transform,
          reload: command.reload,
        },
        session: { prompt: () => Effect.die(new Error("unexpected session.prompt")) },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_invalid_base")
      const forms = [
        "--base nonexistent",
        "--branch --base nonexistent",
        "--branch --base=nonexistent",
        `--branch --attn "focus on auth" --base=nonexistent`,
        "--branch --parallelism 4 --base=nonexistent",
      ]
      for (const text of forms) {
        const error = yield* command
          .execute({ name: "review", invocation: { sessionID, prompt: { text }, delivery: "steer" } })
          .pipe(Effect.flip)
        expect(String(error)).toContain("The base ref `nonexistent` was not found or has no common history")
      }
      expect(attempted).toEqual(forms.map(() => "nonexistent"))
      for (const text of ["--base=--output=x", "--branch --base=--output=x"]) {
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
          status: () => Effect.die(new Error("unexpected vcs.status")),
          base: () => Effect.succeed({ location: publicLocation, data: null }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "feature"] }) },
          diff: (input) =>
            Effect.sync(() => {
              attempted.push(input.base)
              return { location: publicLocation, data: [changed] }
            }),
        },
        command: { list: () => Effect.die(new Error("unused command.list")), transform: command.transform, reload: command.reload },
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
        invocation: { sessionID: Session.ID.make("ses_review_default"), prompt: { text: "--branch" }, delivery: "steer" },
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
          rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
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
          list: () => Effect.die(new Error("unused command.list")),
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
      for (const text of ["--branch --base main", "--staged", "--unpushed", `--commit ${published}`, "--pr 42"]) {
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

      yield* run("--unpushed")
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
      yield* run("--staged")
      expect(prompts).toHaveLength(count + 1)
      expect(notices.at(-1)).toContain("has no authenticated accounts")
      const failure = yield* run("--pr 42").pipe(Effect.flip)
      expect(String(failure)).toContain("is required to review a pull request")
      expect(prompts).toHaveLength(count + 1)
      rmSync(path.join(bin, "gh"))
      process.env.PATH = bin
      yield* KiloReview.Plugin.effect(context)
      const missing = yield* run("--pr 42").pipe(Effect.flip)
      expect(String(missing)).toContain("is required to review a pull request")
      expect(prompts).toHaveLength(count + 1)
    }),
    30_000,
  )

  it.live("detects REVIEW.md at the project root on every review and instructs the model to read it", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(path.join(os.tmpdir(), "review-policy-command-"))),
        (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })),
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
      const run = (text = "--staged") =>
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
      yield* run("--staged --local-policy")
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
      yield* run("--staged --local-policy")
      expect(prompts.at(-1)).toContain("the only permitted review topics")
      expect(toasts.at(-1)).toContain("2000 characters")

      rmSync(path.join(root, "REVIEW.md"))
      yield* run("--staged --local-policy")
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
          list: () => Effect.die(new Error("unused command.list")),
          transform: command.transform,
          reload: command.reload,
        },
        session: { prompt: () => Effect.die(new Error("unexpected session.prompt")) },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_empty")
      const error = yield* command
        .execute({ name: "review", invocation: { sessionID, prompt: { text: "--uncommitted" }, delivery: "steer" } })
        .pipe(Effect.flip)
      expect(String(error)).toContain("No changes to review.")
    }),
  )

  it.effect("manual /review publishes a preparing notice before resolving the change scope", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const bus = yield* Bus.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      // A fresh gate per scope read: the first run must resume after its release, the next one must not block.
      const gates: Deferred.Deferred<void>[] = []
      const started = yield* Deferred.make<void>()
      const notices: { sessionID?: string; description?: string; text: string; metadata?: Record<string, unknown> }[] = []
      const unsubscribe = yield* bus.listen((event) =>
        Effect.sync(() => {
          if (event.type === "session.synthetic") {
            notices.push(
              event.data as { sessionID: string; description?: string; text: string; metadata?: Record<string, unknown> },
            )
          }
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      const prompts: string[] = []
      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.gen(function* () {
              const gate = yield* Deferred.make<void>()
              gates.push(gate)
              yield* Deferred.succeed(started, undefined)
              yield* Deferred.await(gate)
              return { location: publicLocation, data: { provider: "git", branch: { current: "main" } } }
            }),
          status: () => Effect.succeed({ location: publicLocation, data: [] }),
          base: () => Effect.succeed({ location: publicLocation, data: null }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main"] }) },
        },
        command: { list: () => Effect.die(new Error("unused command.list")), transform: command.transform, reload: command.reload },
        session: {
          prompt: (input) =>
            Effect.sync(() => {
              prompts.push(input.text)
              return {} as never
            }),
        },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_preparing")
      const review = yield* command
        .execute({ name: "review", invocation: { sessionID, prompt: { text: "" }, delivery: "steer" } })
        .pipe(Effect.forkScoped({ startImmediately: true }))
      // The scope read blocks here, so the notice has to be published before it starts.
      yield* Deferred.await(started)
      expect(notices).toEqual([
        {
          sessionID,
          text: "",
          description: "Preparing /review: gathering changes...",
          metadata: { source: "kilo.review.graph", uiOnly: true },
        },
      ])
      yield* Deferred.succeed(gates[0]!, undefined)
      yield* Fiber.join(review)
      expect(prompts).toHaveLength(1)
    }),
  )

  it.effect("manual /review refuses a second run for a session that is already reviewing", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const bus = yield* Bus.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const gates: Deferred.Deferred<void>[] = []
      const started = yield* Deferred.make<void>()
      const restarted = yield* Deferred.make<void>()
      const notices: { sessionID?: string; description?: string; text: string; metadata?: Record<string, unknown> }[] = []
      const unsubscribe = yield* bus.listen((event) =>
        Effect.sync(() => {
          if (event.type === "session.synthetic") {
            notices.push(
              event.data as { sessionID: string; description?: string; text: string; metadata?: Record<string, unknown> },
            )
          }
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      const prompts: string[] = []
      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.gen(function* () {
              const gate = yield* Deferred.make<void>()
              gates.push(gate)
              yield* Deferred.succeed(gates.length === 1 ? started : restarted, undefined)
              yield* Deferred.await(gate)
              return { location: publicLocation, data: { provider: "git", branch: { current: "main" } } }
            }),
          status: () => Effect.succeed({ location: publicLocation, data: [] }),
          base: () => Effect.succeed({ location: publicLocation, data: null }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main"] }) },
        },
        command: { list: () => Effect.die(new Error("unused command.list")), transform: command.transform, reload: command.reload },
        session: {
          prompt: (input) =>
            Effect.sync(() => {
              prompts.push(input.text)
              return {} as never
            }),
        },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_in_flight")
      const invocation = { sessionID, prompt: { text: "" }, delivery: "steer" as const }
      const first = yield* command
        .execute({ name: "review", invocation })
        .pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Deferred.await(started)

      // Repeated submissions while the first run is still preparing must not start another review.
      for (let i = 0; i < 2; i++) {
        yield* command.execute({ name: "review", invocation })
      }
      expect(prompts).toHaveLength(0)
      expect(notices.filter((notice) => notice.description?.startsWith("A /review is already running"))).toHaveLength(2)

      yield* Deferred.succeed(gates[0]!, undefined)
      yield* Fiber.join(first)
      expect(prompts).toHaveLength(1)

      // The claim is released once the run finishes, so the next /review is accepted.
      const second = yield* command
        .execute({ name: "review", invocation })
        .pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Deferred.await(restarted)
      yield* Deferred.succeed(gates[1]!, undefined)
      yield* Fiber.join(second)
      expect(prompts).toHaveLength(2)
    }),
  )

  it.live("manual /review publishes tracked harness graphs and display-only repository-policy graphs", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const bus = yield* Bus.Service
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(path.join(os.tmpdir(), "review-policy-graph-"))),
        (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })),
      )
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args],
          { cwd: root },
        )
      git("init", "--quiet")
      const projectLocation = location({ directory: AbsolutePath.make(root) })
      const publicLocation = LocationSchema.PublicRef.make(projectLocation)
      const syntheticEvents: Array<{ text: string; description?: string; metadata?: Record<string, unknown> }> = []
      const unsubscribe = yield* bus.listen((event) =>
        Effect.sync(() => {
          if (event.type === "session.synthetic") {
            syntheticEvents.push(event.data as { text: string; description?: string; metadata?: Record<string, unknown> })
          }
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      const rpcHandlers = new Map<string, (input: unknown) => Effect.Effect<unknown>>()
      const rpcEvents: Array<{ name: string; payload: unknown }> = []
      const sessionHooks = new Map<string, (draft: { messages: Array<{ content: string; metadata?: Record<string, unknown> }> }) => Effect.Effect<void>>()
      const pad = (prefix: string, len: number) => `${prefix}_${"x".repeat(Math.max(0, len - prefix.length - 1))}`
      const makeLargePatch = (file: string, sym: string) =>
        `--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,3 @@\n-export const ${sym} = 0\n+export const ${sym} = 1\n+// ${pad("a", 6500)}\n+// ${pad("b", 6500)}\n`

      const patches = [
        { file: "src/a.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/a.ts", "alpha") },
        { file: "src/b.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/b.ts", "beta") },
      ]

      let childSeq = 0
      const parentPrompts: string[] = []
      const sessionID = Session.ID.make("ses_review_fanout")
      const context = host({
        ...spawnHost(),
        location: projectLocation,
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "feature", default: "main" } } }),
          status: () =>
            Effect.succeed({
              location: publicLocation,
              data: patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
            }),
          diff: () => Effect.succeed({ location: publicLocation, data: patches }),
          base: () => Effect.succeed({ location: publicLocation, data: { name: "main", ref: "main", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "feature"] }) },
        },
        rpc: Object.assign(
          () => {
            throw new Error("unused rpc.client")
          },
          {
            register: (
              definition: { id: string },
              handlers: Record<string, (input: unknown) => Effect.Effect<unknown>>,
            ) =>
              Effect.sync(() => {
                for (const [method, fn] of Object.entries(handlers)) {
                  rpcHandlers.set(`${definition.id}.${method}`, fn)
                }
                return {
                  events: {
                    emit: (name: string, payload: unknown) =>
                      Effect.sync(() => {
                        rpcEvents.push({ name, payload })
                      }),
                  },
                } as never
              }),
          },
        ) as never,
        command: {
          list: () => Effect.die(new Error("unused command.list")),
          transform: command.transform,
          reload: command.reload,
        },
        session: {
          hook: ((name: string, fn: (draft: { messages: Array<{ content: string; metadata?: Record<string, unknown> }> }) => Effect.Effect<void>) =>
            Effect.sync(() => {
              sessionHooks.set(name, fn)
            })) as never,
          context: () => Effect.succeed([]),
          create: (() =>
            Effect.sync(() => ({
              id: Session.ID.make(`ses_child_${++childSeq}`),
            }))) as never,
          wait: (() => Effect.void) as never,
          prompt: (input) => Effect.sync(() => {
            if (input.sessionID === sessionID) parentPrompts.push(input.text!)
            return {} as never
          }),
        },
      })
      yield* KiloReview.Plugin.effect(context)

      yield* command.execute({
        name: "review",
        invocation: { sessionID, prompt: { text: "--branch" }, delivery: "steer" },
      })

      // RPC graphUpdated emitted & queryable via getGraph
      expect(rpcEvents.some((e) => e.name === "graphUpdated")).toBe(true)
      const getGraph = rpcHandlers.get("kilocode.review.getGraph")!
      const stored = (yield* getGraph({ sessionID })) as { reviewId: string; markdown: string; mermaid: string; batches?: unknown[]; stats: { batches: number } } | null
      expect(stored).not.toBeNull()
      expect(stored!.mermaid).toContain("flowchart TD")
      expect(stored!.markdown).toContain("```mermaid")
      expect(stored!.stats.batches).toBeGreaterThanOrEqual(2)
      expect(parentPrompts).toHaveLength(1)
      expect(parentPrompts[0]).toContain("Do NOT call the `subagent` tool")
      expect(parentPrompts[0]).not.toContain("review_submit_batch")
      expect(parentPrompts[0]).not.toContain("reviewId=")

      // Start notice carries empty text + description + markdown metadata
      const startNotice = syntheticEvents.find((e) => e.description?.startsWith("Running /review:"))
      expect(startNotice).toBeDefined()
      expect(startNotice!.text).toBe("")
      expect(startNotice!.metadata?.uiOnly).toBe(true)
      expect(startNotice!.metadata?.markdown).toContain("```mermaid")

      // All 4 model-request hooks strip the UI-only notice so it never reaches LLM context
      for (const hookName of ["context", "compaction", "generate", "title"]) {
        const hook = sessionHooks.get(hookName)!
        expect(hook).toBeDefined()
        const draft = {
          messages: [
            { content: "user prompt" },
            { content: startNotice!.text, metadata: startNotice!.metadata },
          ],
        }
        yield* hook(draft)
        expect(draft.messages).toHaveLength(1)
        expect(draft.messages[0]!.content).toBe("user prompt")
      }

      writeFileSync(path.join(root, "REVIEW.md"), "Check for incorrect results.\n")
      git("add", "REVIEW.md")
      git("commit", "--quiet", "-m", "Add repository review policy")
      const childrenBeforePolicy = childSeq
      yield* command.execute({
        name: "review",
        invocation: { sessionID, prompt: { text: "--uncommitted" }, delivery: "steer" },
      })
      const preview = (yield* getGraph({ sessionID })) as NonNullable<typeof stored>
      expect(preview.reviewId).not.toBe(stored!.reviewId)
      expect(preview.markdown).toContain("src/a.ts")
      expect(preview.batches).toBeUndefined()
      expect(rpcEvents.filter((event) => event.name === "graphUpdated")).toHaveLength(2)
      expect(syntheticEvents.find((event) => event.metadata?.reviewId === preview.reviewId)?.metadata?.uiOnly).toBe(true)
      expect(childSeq).toBe(childrenBeforePolicy)
      expect(parentPrompts.at(-1)).toContain("REVIEW.md")
      expect(parentPrompts.at(-1)).toContain("Group the review policy into")
      expect(parentPrompts.at(-1)).not.toContain("review_get_")
      expect(parentPrompts.at(-1)).not.toContain("review_submit_batch")
    }),
  )

  it.effect("cancels an in-progress /review during preparation before any sub-agent is allocated", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const bus = yield* Bus.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const syntheticEvents: Array<{ description?: string }> = []
      const unsubscribe = yield* bus.listen((event) =>
        Effect.sync(() => {
          if (event.type === "session.synthetic") {
            syntheticEvents.push(event.data as { description?: string })
          }
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      const started = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      const createdChildren: string[] = []
      const prompts: string[] = []
      const statusEvents: Array<{ active: boolean; phase: string | null }> = []
      const rpcHandlers = new Map<string, (input: unknown) => Effect.Effect<unknown>>()

      const context = host({
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "feature", default: "main" } } }),
          status: () => Effect.succeed({ location: publicLocation, data: [] }),
          diff: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined)
              yield* Deferred.await(gate)
              return { location: publicLocation, data: [] }
            }),
          base: () => Effect.succeed({ location: publicLocation, data: { name: "main", ref: "main", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "feature"] }) },
        },
        rpc: Object.assign(
          () => {
            throw new Error("unused rpc.client")
          },
          {
            register: (
              definition: { id: string },
              handlers: Record<string, (input: unknown) => Effect.Effect<unknown>>,
            ) =>
              Effect.sync(() => {
                for (const [method, fn] of Object.entries(handlers)) {
                  rpcHandlers.set(`${definition.id}.${method}`, fn)
                }
                return {
                  events: {
                    emit: (name: string, payload: unknown) =>
                      Effect.sync(() => {
                        if (name === "statusUpdated") {
                          const data = payload as { status: { active: boolean; phase: string | null } }
                          statusEvents.push(data.status)
                        }
                      }),
                  },
                } as never
              }),
          },
        ) as never,
        command: {
          list: () => Effect.die(new Error("unused command.list")),
          transform: command.transform,
          reload: command.reload,
        },
        session: {
          hook: (() => Effect.void) as never,
          context: () => Effect.succeed([]),
          create: (() =>
            Effect.sync(() => {
              const id = Session.ID.make(`ses_prep_child_${createdChildren.length + 1}`)
              createdChildren.push(id)
              return { id }
            })) as never,
          wait: (() => Effect.void) as never,
          prompt: (input: { text: string }) =>
            Effect.sync(() => {
              prompts.push(input.text)
              return {} as never
            }),
        },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_cancel_prep")
      const fiber = yield* command
        .execute({
          name: "review",
          invocation: { sessionID, prompt: { text: "--branch" }, delivery: "steer" },
        })
        .pipe(Effect.forkScoped({ startImmediately: true }))

      yield* Deferred.await(started)
      const getStatus = rpcHandlers.get("kilocode.review.getStatus")!
      expect(yield* getStatus({ sessionID })).toMatchObject({ active: true, kind: "manual", phase: "preparing" })

      // Cancel via `/review --cancel` while still gathering diff (zero sub-agents created yet).
      yield* command.execute({
        name: "review",
        invocation: { sessionID, prompt: { text: "--cancel" }, delivery: "steer" },
      })
      yield* Fiber.join(fiber)

      expect(createdChildren).toEqual([])
      expect(prompts).toEqual([])
      expect(syntheticEvents.some((e) => e.description === "Review cancelled.")).toBe(true)
      expect(yield* getStatus({ sessionID })).toMatchObject({ active: false, phase: null })
      expect(statusEvents.some((s) => s.active && s.phase === "preparing")).toBe(true)
      expect(statusEvents.at(-1)?.active).toBe(false)
    }),
  )

  it.effect("cancels an in-progress /review mid-fanout before later chunks allocate sub-agents and interrupts active children", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const bus = yield* Bus.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const syntheticEvents: Array<{ description?: string }> = []
      const unsubscribe = yield* bus.listen((event) =>
        Effect.sync(() => {
          if (event.type === "session.synthetic") {
            syntheticEvents.push(event.data as { description?: string })
          }
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      const pad = (prefix: string, len: number) => `${prefix}_${"x".repeat(Math.max(0, len - prefix.length - 1))}`
      const makeLargePatch = (file: string, sym: string) =>
        `--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,3 @@\n-export const ${sym} = 0\n+export const ${sym} = 1\n+// ${pad("a", 6500)}\n+// ${pad("b", 6500)}\n`

      // 4 separate batches; with `--parallelism 2`, only wave 1 (2 sub-agents) is allocated initially.
      const patches = [
        { file: "src/a.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/a.ts", "alpha") },
        { file: "src/b.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/b.ts", "beta") },
        { file: "src/c.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/c.ts", "gamma") },
        { file: "src/d.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/d.ts", "delta") },
      ]

      const createdChildren: string[] = []
      const interruptedChildren: string[] = []
      const parentPrompts: string[] = []
      const wave1Ready = yield* Deferred.make<void>()
      const rpcHandlers = new Map<string, (input: unknown) => Effect.Effect<unknown>>()

      const context = host({
        ...spawnHost(),
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "feature", default: "main" } } }),
          status: () =>
            Effect.succeed({
              location: publicLocation,
              data: patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
            }),
          diff: () => Effect.succeed({ location: publicLocation, data: patches }),
          base: () => Effect.succeed({ location: publicLocation, data: { name: "main", ref: "main", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ location: publicLocation, data: ["main", "feature"] }) },
        },
        rpc: Object.assign(
          () => {
            throw new Error("unused rpc.client")
          },
          {
            register: (
              definition: { id: string },
              handlers: Record<string, (input: unknown) => Effect.Effect<unknown>>,
            ) =>
              Effect.sync(() => {
                for (const [method, fn] of Object.entries(handlers)) {
                  rpcHandlers.set(`${definition.id}.${method}`, fn)
                }
                return {
                  events: {
                    emit: () => Effect.void,
                  },
                } as never
              }),
          },
        ) as never,
        command: {
          list: () => Effect.die(new Error("unused command.list")),
          transform: command.transform,
          reload: command.reload,
        },
        session: {
          get: (() => Effect.succeed({ id: Session.ID.make("ses_review_cancel_wave") })) as never,
          hook: (() => Effect.void) as never,
          context: () => Effect.succeed([]),
          create: (() =>
            Effect.sync(() => {
              const id = Session.ID.make(`ses_wave_child_${createdChildren.length + 1}`)
              createdChildren.push(id)
              return { id }
            })) as never,
          prompt: (input: { sessionID: string; text: string }) =>
            Effect.gen(function* () {
              if (!input.sessionID.startsWith("ses_wave_child_")) {
                parentPrompts.push(input.text)
                return {} as never
              }
              if (createdChildren.length >= 2) yield* Deferred.succeed(wave1Ready, undefined)
              return {} as never
            }),
          wait: (() => Effect.never) as never,
          interrupt: ((input: { sessionID: string }) =>
            Effect.sync(() => {
              interruptedChildren.push(input.sessionID)
              return { interrupted: true }
            })) as never,
        },
      })
      yield* KiloReview.Plugin.effect(context)

      const sessionID = Session.ID.make("ses_review_cancel_wave")
      const fiber = yield* command
        .execute({
          name: "review",
          invocation: { sessionID, prompt: { text: "--branch --parallelism 2" }, delivery: "steer" },
        })
        .pipe(Effect.forkScoped({ startImmediately: true }))

      yield* Deferred.await(wave1Ready)
      expect(createdChildren).toHaveLength(2)

      // Cancel via RPC before chunks 3 and 4 have allocated any sub-agents.
      const cancelRpc = rpcHandlers.get("kilocode.review.cancel")!
      expect(yield* cancelRpc({ sessionID })).toEqual({ cancelled: true })
      // Second cancel call is an idempotent no-op.
      expect(yield* cancelRpc({ sessionID })).toEqual({ cancelled: false })

      yield* Fiber.join(fiber)

      // Only the 2 wave-1 children were ever created, both were interrupted, and chunks 3-4 never spawned.
      expect(createdChildren).toHaveLength(2)
      expect(interruptedChildren.sort()).toEqual([...createdChildren].sort())
      // Cancelled review never falls back to standard prompt or synthesis.
      expect(parentPrompts).toEqual([])
      expect(syntheticEvents.some((e) => e.description === "Review cancelled.")).toBe(true)
      expect(syntheticEvents.some((e) => e.description?.includes("no results"))).toBe(false)

      const getGraph = rpcHandlers.get("kilocode.review.getGraph")!
      const graph = (yield* getGraph({ sessionID })) as { batches: Array<{ status: string }> } | null
      expect(graph).not.toBeNull()
      expect(graph!.batches.length).toBeGreaterThanOrEqual(4)
      expect(graph!.batches.every((b) => b.status === "cancelled")).toBe(true)
    }),
  )

  it.effect("--inherit-model, --model, --variant, and --attn override sub-agent execution for a single run without mutating settings", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const publicLocation = LocationSchema.PublicRef.make(location({ directory }))
      const pad = (prefix: string, len: number) => `${prefix}_${"x".repeat(Math.max(0, len - prefix.length - 1))}`
      const makeLargePatch = (file: string, sym: string) =>
        `--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,3 @@\n-export const ${sym} = 0\n+export const ${sym} = 1\n+// ${pad("a", 6500)}\n+// ${pad("b", 6500)}\n`

      const patches = [
        { file: "src/a.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/a.ts", "alpha") },
        { file: "src/b.ts", additions: 3, deletions: 1, status: "modified" as const, patch: makeLargePatch("src/b.ts", "beta") },
      ]

      const storedReviewModel = Model.Ref.make({
        providerID: Provider.ID.make("openai"),
        id: Model.ID.make("gpt-5-mini"),
      })
      const topLevelModel = Model.Ref.make({
        providerID: Provider.ID.make("anthropic"),
        id: Model.ID.make("claude-opus-4"),
        variant: Model.VariantID.make("high"),
      })
      const overrideModel = Model.Ref.make({
        providerID: Provider.ID.make("google"),
        id: Model.ID.make("gemini-2-5-pro"),
        variant: Model.VariantID.make("medium"),
      })

      const store = new Map<string, { readonly providerID: string; readonly id: string }>([
        ["review/model", { providerID: storedReviewModel.providerID, id: storedReviewModel.id }],
      ])
      const createdModels: Array<Model.Ref | undefined> = []
      const childPrompts: string[] = []
      const parentPrompts: string[] = []
      let childSeq = 0

      const context = host({
        ...spawnHost(),
        storage: {
          get: (key) => Effect.succeed(store.get(key)),
          set: (key, value) =>
            Effect.sync(() => void store.set(key, value as { readonly providerID: string; readonly id: string })),
          remove: (key) => Effect.sync(() => void store.delete(key)),
          scan: () => Effect.succeed({ entries: [] }),
        },
        vcs: {
          ...host({}).vcs,
          get: () =>
            Effect.succeed({ location: publicLocation, data: { provider: "git", branch: { current: "feature", default: "main" } } }),
          status: () =>
            Effect.succeed({
              location: publicLocation,
              data: patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
            }),
          diff: () => Effect.succeed({ location: publicLocation, data: patches }),
          base: () => Effect.succeed({ location: publicLocation, data: { name: "main", ref: "main", source: "default" as const } }),
        },
        command: { list: () => Effect.die(new Error("unused")), transform: command.transform, reload: command.reload },
        session: {
          hook: (() => Effect.void) as never,
          context: () => Effect.succeed([]),
          get: (() => Effect.succeed({ id: Session.ID.make("ses_top"), model: topLevelModel })) as never,
          create: ((input: { model?: Model.Ref }) =>
            Effect.sync(() => {
              createdModels.push(input.model)
              return { id: Session.ID.make(`ses_inherit_child_${++childSeq}`) }
            })) as never,
          prompt: ((input: { sessionID: string; text: string }) =>
            Effect.sync(() => {
              if (input.sessionID.startsWith("ses_inherit_child_")) childPrompts.push(input.text)
              else parentPrompts.push(input.text)
              return {} as never
            })) as never,
          wait: (() => Effect.void) as never,
        },
      })
      yield* KiloReview.Plugin.effect(context)
      const sessionID = Session.ID.make("ses_top")

      // 1. Default run uses configured review/model
      yield* command.execute({ name: "review", invocation: { sessionID, prompt: { text: "--branch" }, delivery: "steer" } })
      expect(createdModels.length).toBeGreaterThanOrEqual(2)
      expect(createdModels.every((m) => m?.providerID === "openai" && m?.id === "gpt-5-mini")).toBe(true)

      // 2. --inherit-model runs all sub-agents with the top-level session model + variant and passes --attn to batch prompts
      createdModels.length = 0
      childPrompts.length = 0
      yield* command.execute({
        name: "review",
        invocation: {
          sessionID,
          prompt: { text: `--branch --inherit-model --attn "check token expiry"` },
          delivery: "steer",
        },
      })
      expect(createdModels.length).toBeGreaterThanOrEqual(2)
      expect(createdModels.every((m) => m?.providerID === "anthropic" && m?.id === "claude-opus-4" && m?.variant === "high")).toBe(true)
      expect(childPrompts.every((p) => p.includes("<user-guidance>\ncheck token expiry\n</user-guidance>"))).toBe(true)

      // 3. --model + --variant overrides for this run only without modifying stored review/model
      createdModels.length = 0
      yield* command.execute({
        name: "review",
        invocation: {
          sessionID,
          prompt: { text: "--branch --model google/gemini-2-5-pro --variant medium" },
          delivery: "steer",
        },
      })
      expect(createdModels.length).toBeGreaterThanOrEqual(2)
      expect(createdModels.every((m) => m?.providerID === overrideModel.providerID && m?.id === overrideModel.id && m?.variant === "medium")).toBe(true)
      expect(store.get("review/model")).toEqual(storedReviewModel)

      // 4. Prompt-driven path (--staged --inherit-model --parallelism 2) instructs subagent calls with inherited model+variant and parallelism cap
      parentPrompts.length = 0
      yield* command.execute({
        name: "review",
        invocation: {
          sessionID,
          prompt: { text: "--staged --inherit-model --parallelism 2" },
          delivery: "steer",
        },
      })
      expect(parentPrompts).toHaveLength(1)
      expect(parentPrompts[0]).toContain('Pass `model: "anthropic/claude-opus-4#high"` to every `subagent` call.')
      expect(parentPrompts[0]).toContain("in parallel waves of at most 2 at a time")
    }),
  )

  it.effect("fails fast when --model or --variant is unavailable in Model.Service", () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const context = host({
        vcs: { ...host({}).vcs, get: () => Effect.die(new Error("unexpected vcs.get")) },
        command: { list: () => Effect.die(new Error("unused")), transform: command.transform, reload: command.reload },
        session: {
          get: (() =>
            Effect.succeed({
              id: Session.ID.make("ses_validate"),
              model: Model.Ref.make({ providerID: Provider.ID.make("anthropic"), id: Model.ID.make("claude-sonnet-4") }),
            })) as never,
          prompt: () => Effect.die(new Error("unexpected session.prompt")),
        },
      })
      yield* KiloReview.Plugin.effect(context)

      const fakeModelService = {
        available: () =>
          Effect.succeed([
            {
              providerID: Provider.ID.make("anthropic"),
              id: Model.ID.make("claude-sonnet-4"),
              variants: [{ id: Model.VariantID.make("low") }, { id: Model.VariantID.make("high") }],
            },
          ] as unknown as readonly Model.Info[]),
        default: () => Effect.succeed(undefined),
        small: () => Effect.succeed(undefined),
      } as unknown as Model.Interface

      const sessionID = Session.ID.make("ses_validate")
      const missingModel = yield* command
        .execute({ name: "review", invocation: { sessionID, prompt: { text: "--model openai/does-not-exist" }, delivery: "steer" } })
        .pipe(Effect.provideService(Model.Service, fakeModelService), Effect.flip)
      expect(String(missingModel)).toContain('Model "openai/does-not-exist" is not available.')

      const badVariant = yield* command
        .execute({
          name: "review",
          invocation: { sessionID, prompt: { text: "--model anthropic/claude-sonnet-4#ultra" }, delivery: "steer" },
        })
        .pipe(Effect.provideService(Model.Service, fakeModelService), Effect.flip)
      expect(String(badVariant)).toContain('Variant "ultra" is not available for "anthropic/claude-sonnet-4"')

      const badStandaloneVariant = yield* command
        .execute({
          name: "review",
          invocation: { sessionID, prompt: { text: "--inherit-model --variant ultra" }, delivery: "steer" },
        })
        .pipe(Effect.provideService(Model.Service, fakeModelService), Effect.flip)
      expect(String(badStandaloneVariant)).toContain('Variant "ultra" is not available for "anthropic/claude-sonnet-4"')
    }),
  )
})
