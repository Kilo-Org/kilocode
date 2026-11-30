import { describe, expect, test } from "bun:test"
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

describe("review command registration", () => {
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
        // Input the deterministic parser rejects goes to the model.
        experimental: {
          ...host({}).experimental,
          generate: {
            ...host({}).experimental.generate,
            text: () => Effect.succeed({ text: '{"effort":"normal","guidance":"staged focus on auth"}' }),
          },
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
          text: generatePrompt({ target: "staged" }, { effort: "normal", guidance: "focus on auth $& $$" }),
          delivery: "steer",
          metadata: { kilo: { injected: { title: "/review staged focus on auth $& $$" } } },
        },
        {
          sessionID,
          text: generatePrompt({ target: "commit", ref: "HEAD" }, { effort: "normal", guidance: "" }),
          delivery: "steer",
          metadata: { kilo: { injected: { title: "/review" } } },
        },
        {
          sessionID,
          text: generatePrompt({ target: "commit", ref: "HEAD" }, { effort: "quick", guidance: "" }),
          delivery: "steer",
          metadata: { kilo: { injected: { title: "/review quick" } } },
        },
      ])
      expect(prompts[0].text).toContain("## User Guidance\n\nfocus on auth $&amp; $$\n")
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
