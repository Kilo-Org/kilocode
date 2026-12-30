import { describe, expect, spyOn, test } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { run } from "@kilocode/sandbox"
import { Cause, Effect, Exit, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import { Agent } from "@/agent/agent"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Env } from "@/env"
import { serveAccount } from "@/kilocode/account/serve"
import { MAX_KILO_EXA_RESULTS, type KiloExaParams, callKiloExa } from "@/kilocode/tool/websearch-kilo-exa"
import { MessageID, SessionID } from "@/session/schema"
import { Truncate } from "@/tool/truncate"
import { WebSearchTool } from "@/tool/websearch"
import { testEffect } from "../../lib/effect"

type Recorded = { body?: string }
const jsonResponse = (status: number, body: unknown) => Response.json(body, { status })
const okJson = (body: unknown) => Response.json(body)

async function runCall(params: KiloExaParams, respond: () => Response, recorded?: Recorded) {
  using account = spyOn(serveAccount, "exa").mockImplementation(async (body) => {
    if (recorded) recorded.body = body
    return respond()
  })
  return await Effect.runPromiseExit(callKiloExa(params, AbortSignal.any([]), true))
}

const it = testEffect(
  Layer.mergeAll(
    AppNodeBuilder.build(Truncate.node),
    AppNodeBuilder.build(Agent.node),
    AppNodeBuilder.build(Env.node),
    RuntimeFlags.layer(),
  ),
)

it.instance("uses managed Exa only after permission and keeps MCP fallback, override and BYOK distinct", () =>
  Effect.gen(function* () {
    const env = yield* Env.Service
    yield* env.set("KILO_WEBSEARCH_PROVIDER", "exa")
    yield* env.remove("EXA_API_KEY")
    yield* env.remove("PARALLEL_API_KEY")
    const requests: string[] = []
    const http = HttpClient.make((request) => {
      requests.push(request.url)
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({
            result: { content: [{ type: "text", text: "MCP answer" }] },
          }),
        ),
      )
    })
    let allowed = false
    let granted = false
    using account = spyOn(serveAccount, "exa").mockImplementation(async () => {
      expect(allowed).toBe(true)
      return granted ? Response.json({ results: [{ url: "https://example.invalid/managed" }] }) : undefined
    })
    const info = yield* WebSearchTool.pipe(Effect.provideService(HttpClient.HttpClient, http))
    const tool = yield* info.init()
    const ctx = {
      sessionID: SessionID.make("ses_search"),
      messageID: MessageID.make("msg_search"),
      agent: "build",
      abort: AbortSignal.any([]),
      messages: [],
      metadata: () => Effect.void,
      ask: () =>
        Effect.sync(() => {
          allowed = true
        }),
    }
    const search = tool.execute({ query: "drone" }, ctx)
    const fallback = yield* search
    expect(fallback.metadata.transport).toBe("mcp-exa-unauth")
    expect(fallback.output).toBe("MCP answer")
    expect(requests).toEqual(["https://mcp.exa.ai/mcp"])
    granted = true
    const hosted = yield* search
    expect(hosted.metadata.transport).toBe("kilo-rest")
    expect(hosted.output).toContain("https://example.invalid/managed")
    yield* env.set("EXA_API_KEY", "byok")
    expect((yield* search).metadata.transport).toBe("mcp-exa-byok")
    yield* env.set("KILO_WEBSEARCH_PROVIDER", "parallel")
    expect((yield* search).metadata.transport).toBe("mcp-parallel")
    expect(account).toHaveBeenCalledTimes(2)
    yield* env.set("KILO_WEBSEARCH_PROVIDER", "kilo-exa")
    expect((yield* search).metadata.transport).toBe("kilo-rest")
    granted = false
    const missing = yield* Effect.exit(search)
    if (Exit.isSuccess(missing)) throw new Error("forced managed search fell back to MCP")
    expect(Cause.pretty(missing.cause)).toContain("requires Kilo search access")
    expect(requests).toEqual([
      "https://mcp.exa.ai/mcp",
      "https://mcp.exa.ai/mcp?exaApiKey=byok",
      "https://search.parallel.ai/mcp",
    ])
  }),
)

test("a restricted sandbox never sends a query over the managed account transport", async () => {
  using account = spyOn(serveAccount, "exa").mockResolvedValue(Response.json({ results: [] }))
  const denied = {
    filesystem: { allowWrite: [], denyWrite: [], denyNames: [] },
    network: { mode: "deny" as const, allowedHosts: [] },
    environment: { deny: [], set: {} },
  }
  const exit = await Effect.runPromiseExit(run(denied, callKiloExa({ query: "private" }, AbortSignal.any([]), true)))
  if (Exit.isSuccess(exit)) throw new Error("sandboxed network request succeeded")
  expect(Cause.pretty(exit.cause)).toContain("Sandbox denied outbound network access")
  expect(account).not.toHaveBeenCalled()
})

describe("callKiloExa request shape", () => {
  test("sends highlights-only contents to the managed account", async () => {
    const recorded: Recorded = {}
    const exit = await runCall({ query: "drone" }, () => okJson({ results: [] }), recorded)
    expect(Exit.isSuccess(exit)).toBe(true)
    const parsed = JSON.parse(recorded.body!)
    expect(parsed.query).toBe("drone")
    expect(parsed.type).toBe("auto")
    expect(parsed.numResults).toBe(MAX_KILO_EXA_RESULTS)
    expect(parsed.contents).toEqual({ highlights: true })
  })

  test("uses caller numResults when below cap", async () => {
    const recorded: Recorded = {}
    await runCall({ query: "x", numResults: 3 }, () => okJson({ results: [] }), recorded)
    expect(JSON.parse(recorded.body!).numResults).toBe(3)
  })

  test("clamps numResults at MAX_KILO_EXA_RESULTS", async () => {
    const recorded: Recorded = {}
    await runCall({ query: "x", numResults: 25 }, () => okJson({ results: [] }), recorded)
    expect(JSON.parse(recorded.body!).numResults).toBe(MAX_KILO_EXA_RESULTS)
  })

  test("passes through caller type", async () => {
    const recorded: Recorded = {}
    await runCall({ query: "x", type: "deep" }, () => okJson({ results: [] }), recorded)
    expect(JSON.parse(recorded.body!).type).toBe("deep")
  })
})

describe("callKiloExa response formatting", () => {
  const okValue = <E>(exit: Exit.Exit<string | undefined, E>): string => {
    if (Exit.isFailure(exit) || exit.value === undefined) throw new Error("expected a hosted response")
    return exit.value
  }

  test("formats results with title, url, date and highlights", async () => {
    const exit = await runCall({ query: "x" }, () =>
      okJson({
        results: [
          {
            title: "A drone",
            url: "https://example.com/a",
            publishedDate: "2025-01-02T00:00:00.000Z",
            highlights: ["first", "second"],
          },
        ],
      }),
    )
    const text = okValue(exit)
    expect(text).toContain("[1] A drone")
    expect(text).toContain("https://example.com/a")
    expect(text).toContain("(2025-01-02T00:00:00.000Z)")
    expect(text).toContain("> first")
    expect(text).toContain("> second")
  })

  test("falls back to url when title is missing", async () => {
    const exit = await runCall({ query: "x" }, () => okJson({ results: [{ url: "https://example.com/no-title" }] }))
    expect(okValue(exit)).toContain("[1] https://example.com/no-title")
  })

  test("returns NO_RESULTS message on empty results", async () => {
    const exit = await runCall({ query: "x" }, () => okJson({ results: [] }))
    expect(okValue(exit)).toBe("No search results found. Please try a different query.")
  })

  test("ignores costDollars on the response (cost accounting out of scope)", async () => {
    const exit = await runCall({ query: "x" }, () =>
      okJson({
        results: [{ url: "https://example.com" }],
        costDollars: { total: 0.007, search: { neural: 0.007 } },
        requestId: "req-123",
      }),
    )
    expect(Exit.isSuccess(exit)).toBe(true)
  })
})

describe("callKiloExa error handling", () => {
  test.each([401, 403])("explains how to reconnect the managed account on %d", async (status) => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(status, {}))
    if (Exit.isSuccess(exit)) throw new Error("expected an authorization error")
    expect(Cause.pretty(exit.cause)).toContain(
      `unauthorized (${status}); run \`kilo account logout\` then \`kilo account login\``,
    )
  })

  test("dies with status code on other non-2xx", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(500, { error: "boom" }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    expect(String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)).toContain("500")
  })

  test("dies when response body is not valid ExaResponse shape", async () => {
    const exit = await runCall({ query: "x" }, () => okJson({ nope: true }))
    expect(Exit.isFailure(exit)).toBe(true)
  })
})

describe("Kilo Exa on a KILO_API_KEY run", () => {
  test("never uses the saved login and says why", async () => {
    const prior = process.env.KILO_API_KEY
    process.env.KILO_API_KEY = "kilo_pat_SECRETsecretSECRETsecretKW4w"
    const exa = spyOn(serveAccount, "exa")
    try {
      const optional = await Effect.runPromiseExit(callKiloExa({ query: "q" }, AbortSignal.any([]), false))
      expect(Exit.isSuccess(optional) && optional.value).toBeUndefined()
      const required = await Effect.runPromiseExit(callKiloExa({ query: "q" }, AbortSignal.any([]), true))
      expect(Exit.isFailure(required) ? Cause.pretty(required.cause) : "").toContain(
        "Kilo web search needs a signed-in Kilo account. Unset KILO_API_KEY",
      )
      expect(exa).not.toHaveBeenCalled()
    } finally {
      exa.mockRestore()
      if (prior === undefined) delete process.env.KILO_API_KEY
      else process.env.KILO_API_KEY = prior
    }
  })
})
