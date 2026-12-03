import { describe, expect, spyOn, test } from "bun:test"
import { Effect, Schema } from "effect"
import * as AccountMode from "@opencode-ai/core/kilocode/managed-account-mode"
import * as BranchName from "../../src/kilocode/branch-name"
import { messages, parse } from "../../src/kilocode/branch-name"
import { MessageV2 } from "../../src/session/message-v2"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "../server/httpapi-layer"
import { profile, profilePath } from "./fixture/client-context"

const it = testEffect(httpApiLayer)

function user(text: string, synthetic = false): MessageV2.WithParts {
  const sessionID = SessionID.make("ses_branch_name_test")
  const messageID = MessageID.ascending()
  return {
    info: {
      id: messageID,
      sessionID,
      role: "user",
      time: { created: Date.now() },
      agent: "code",
      model: {
        providerID: ProviderV2.ID.make("kilo"),
        modelID: ModelV2.ID.make("kilo-auto/small"),
      },
    },
    parts: [
      {
        id: PartID.ascending(),
        sessionID,
        messageID,
        type: "text",
        text,
        synthetic,
      },
    ],
  }
}

describe("branch name generation helpers", () => {
  test("sanitizes model output into a safe branch segment", () => {
    expect(parse("fix-token-refresh-race")).toBe("fix-token-refresh-race")
    expect(parse("Fix OAuth / Token Refresh!")).toBe("fix-oauth-token-refresh")
    expect(parse("feature")).toBe("feature")
    expect(parse("null")).toBeNull()
    expect(parse("!!!")).toBeNull()
  })

  test("removes reasoning wrappers before parsing", () => {
    expect(parse("<think>Choose a durable outcome</think>\nadd-health-check-endpoint")).toBe(
      "add-health-check-endpoint",
    )
    expect(parse("<THINK>Choose a durable outcome</THINK>\nadd-health-check-endpoint")).toBe(
      "add-health-check-endpoint",
    )
  })

  test("uses recent real user messages and appends the pending prompt once", () => {
    const history = [user("hi"), user("internal", true), user("Can you inspect auth?")]
    expect(messages(history, "Fix the token refresh race")).toEqual([
      "hi",
      "Can you inspect auth?",
      "Fix the token refresh race",
    ])
    expect(messages([...history, user("Fix the token refresh race")], "Fix the token refresh race")).toEqual([
      "hi",
      "Can you inspect auth?",
      "Fix the token refresh race",
    ])
    expect(messages([...history, user("Fix   the token refresh race")], "Fix the token refresh race")).toEqual([
      "hi",
      "Can you inspect auth?",
      "Fix   the token refresh race",
    ])
  })

  test("keeps only the latest four user messages", () => {
    const history = [user("one"), user("two"), user("three"), user("four"), user("five")]
    expect(messages(history, "six")).toEqual(["three", "four", "five", "six"])
  })

  test("truncates large messages before generation", () => {
    const big = "x".repeat(2_000)

    expect(messages([user(big)], big)).toEqual(["x".repeat(1_000)])
  })
})

it.live("branch name generation denies a switched account or organization without sending the transcript", () =>
  Effect.gen(function* () {
    const org = "ebf924cf-aa07-4bbf-9f7f-4e9668419f79"
    const other = "91f05bf0-7319-4e22-8479-a1e26ba370af"
    const seen: unknown[] = []
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(AccountMode, "usesManagedKiloAccount").mockReturnValue(false)),
      (mode) => Effect.sync(() => mode.mockRestore()),
    )
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            const url = new URL(request.url)
            if (url.pathname + url.search === profilePath) {
              return profile(request.headers.get("authorization") === "Bearer second" ? "second" : "first", [
                { id: org, managed: false },
                { id: other, managed: false },
              ])
            }
            if (url.pathname !== "/v1/chat/completions") return new Response(null, { status: 404 })
            seen.push(await request.json())
            const chunk = (delta: object, finish_reason?: string) =>
              `data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta, finish_reason }] })}\n\n`
            return new Response(
              chunk({ role: "assistant", content: "fix-branch-naming" }) + chunk({}, "stop") + "data: [DONE]\n\n",
              { headers: { "content-type": "text/event-stream" } },
            )
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        Object.entries({
          KILO_API_URL: server.url.origin,
          KILO_API_KEY: "first",
          KILO_ORG_ID: org,
          KILO_AUTH_CONTENT: "{}",
          KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace",
        }).map(([key, value]) => {
          const old = process.env[key]
          process.env[key] = value
          return [key, old] as const
        }),
      ),
      (previous) =>
        Effect.sync(() => {
          for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
          }
        }),
    )
    const dir = yield* tmpdirScoped({
      config: {
        model: "test/model",
        enabled_providers: ["test"],
        provider: {
          test: {
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: `${server.url.origin}/v1`, apiKey: "test-key" },
            models: { model: { name: "Test", limit: { context: 100000, output: 10000 } } },
          },
        },
      },
    })
    const post = (route: string, body: object) =>
      requestInDirectory(route, dir, {
        headers: { "content-type": "application/json" },
        method: "POST",
        body: JSON.stringify(body),
      })
    const created = yield* post("/session", {})
    expect(created.status).toBe(200)
    const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(yield* created.json)
    const text = "Fix the existing branch name workflow"
    const stored = yield* post(`/session/${id}/message`, { noReply: true, parts: [{ type: "text", text }] })
    expect(stored.status).toBe(200)

    const branch = (id: string) =>
      post(`/session/${id}/branch-name`, { prompt: "Apply the patch", providerID: "test", modelID: "model" })
    expect((yield* branch("ses_missing")).status).toBe(404)
    process.env.KILO_API_KEY = "second"
    const account = yield* branch(id)
    expect(account.status).toBe(409)
    expect(yield* account.json).toMatchObject({ reason: "session_scope_changed" })
    process.env.KILO_API_KEY = "first"
    process.env.KILO_ORG_ID = other
    const scope = yield* branch(id)
    expect(scope.status).toBe(409)
    expect(yield* scope.json).toMatchObject({ reason: "session_scope_changed" })
    expect(seen).toEqual([])

    process.env.KILO_ORG_ID = org
    const allowed = yield* branch(id)
    expect(allowed.status).toBe(200)
    expect(yield* allowed.json).toEqual({ branch: "fix-branch-naming" })
    expect(seen).toHaveLength(1)
    expect(JSON.stringify(seen)).toContain(text)

    const build = messages
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        spyOn(BranchName, "messages").mockImplementation((history, prompt) => {
          process.env.KILO_API_KEY = "second"
          return build(history, prompt)
        }),
      ),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const stale = yield* branch(id)
    expect(stale.status).toBe(409)
    expect(yield* stale.json).toMatchObject({ reason: "session_scope_changed" })
    expect(seen).toHaveLength(1)
  }),
)
