import { describe, expect, test } from "bun:test"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { LanguageModelV3 } from "@ai-sdk/provider"
import { APICallError } from "ai"
import { Effect } from "effect"
import { ModelNotFoundError, type Provider } from "../../../src/provider/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import type { MessageV2 } from "../../../src/session/message-v2"
import { MessageID, PartID, SessionID } from "../../../src/session/schema"
import type { Session } from "../../../src/session/session"
import type { SessionSummary } from "../../../src/session/summary"
import type { Snapshot } from "../../../src/snapshot"
import { MemoryModel, MemorySession } from "../../../src/kilocode/memory/ports"
import { MemoryTurn } from "../../../src/kilocode/memory/turn"
import { installMemoryRuntime } from "../../../src/kilocode/memory/runtime"
import { AccountContextError } from "../../../src/kilocode/permission/account-context-wire"
import { Current, type SessionPin } from "../../../src/kilocode/permission/managed-context"
import { InstanceRef } from "../../../src/effect/instance-ref"
import { KiloMemory } from "@kilocode/kilo-memory/effect"
import { MemoryPaths } from "@kilocode/kilo-memory/effect/paths"
import { MemoryService } from "@kilocode/kilo-memory/effect/service"
import { MemoryTimers } from "@kilocode/kilo-memory/effect/timers"
import { Global } from "@opencode-ai/core/global"
import { ProjectV2 } from "@opencode-ai/core/project"
import type { InstanceContext } from "../../../src/project/instance-context"
import path from "path"
import { tmpdir } from "../../fixture/fixture"

const pid = ProviderV2.ID.make("test")
const mid = ModelV2.ID.make("fake-memory-model")

function mdl(id = mid, npm = "test-provider", providerID = pid): Provider.Model {
  return {
    id,
    providerID,
    api: { id, npm, url: "" },
    limit: { context: 100_000, output: 4_000 },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
  } as unknown as Provider.Model
}

function lang(outputs: (string | Error)[] = ["{}"], calls?: unknown[], hang?: boolean): LanguageModelV3 {
  let idx = 0
  const next = () => {
    const item = outputs[idx++] ?? outputs.at(-1) ?? "{}"
    if (item instanceof Error) throw item
    return item
  }
  return {
    specificationVersion: "v3",
    provider: "test",
    modelId: "fake-memory-model",
    supportedUrls: {},
    doGenerate: async (...args: Parameters<LanguageModelV3["doGenerate"]>) => {
      calls?.push(args[0])
      if (hang) return new Promise(() => {})
      const text = next()
      return {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop" },
        usage: {
          inputTokens: { total: 12 },
          outputTokens: { total: 8 },
          raw: {},
        },
        warnings: [],
        providerMetadata: {},
        request: {},
        response: {},
      }
    },
  } as unknown as LanguageModelV3
}

function provider(
  input: {
    outputs?: (string | Error)[]
    seen?: string[]
    calls?: unknown[]
    hang?: boolean
    npm?: string
    providerID?: ProviderV2.ID
    broken?: Effect.Effect<never, ModelNotFoundError>
  } = {},
): Provider.Interface {
  const providerID = input.providerID ?? pid
  const base = mdl(mid, input.npm, providerID)
  const mem = mdl(ModelV2.ID.make("memory-config-model"), input.npm, providerID)
  const info = {
    id: providerID,
    name: "Test",
    source: "config",
    env: [],
    options: {},
    models: { [base.id]: base, [mem.id]: mem },
  } satisfies Provider.Info
  return {
    list: () => Effect.succeed({ [providerID]: info }),
    getProvider: () => Effect.succeed(info),
    getModel: (providerID, modelID) => {
      const found = info.models[modelID]
      if (found) return Effect.succeed(found)
      return Effect.fail(new ModelNotFoundError({ providerID, modelID }))
    },
    getLanguage: (model) => {
      input.seen?.push(model.id)
      if (input.broken && model.id === mem.id) return input.broken
      return Effect.succeed(lang(input.outputs, input.calls, input.hang))
    },
    closest: () => Effect.succeed({ providerID: pid, modelID: base.id }),
    getSmallModel: () => Effect.succeed(mem),
    defaultModel: () => Effect.succeed({ providerID: pid, modelID: base.id }),
  }
}

function text(sessionID: SessionID, messageID: MessageID, body: string): MessageV2.TextPart {
  return {
    id: PartID.make(`prt_${messageID}_text`),
    sessionID,
    messageID,
    type: "text",
    text: body,
  }
}

function tool(input: {
  sessionID: SessionID
  messageID: MessageID
  name: string
  command?: string
  meta?: Record<string, unknown>
}): MessageV2.ToolPart {
  return {
    id: PartID.make(`prt_${input.messageID}_tool`),
    sessionID: input.sessionID,
    messageID: input.messageID,
    type: "tool",
    callID: `call_${input.messageID}`,
    tool: input.name,
    state: {
      status: "completed",
      input: input.command ? { command: input.command } : {},
      output: "",
      title: input.name,
      metadata: input.meta ?? {},
      time: { start: 1, end: 2 },
    },
  }
}

function user(input: { sessionID: SessionID; id: MessageID; body: string }): MessageV2.WithParts {
  return {
    info: {
      id: input.id,
      sessionID: input.sessionID,
      role: "user",
      time: { created: 1 },
      agent: "code",
      model: { providerID: pid, modelID: mid },
    },
    parts: [text(input.sessionID, input.id, input.body)],
  }
}

function assistant(input: {
  sessionID: SessionID
  id: MessageID
  parentID: MessageID
  parts: MessageV2.Part[]
  time: number
  finish?: string
}): MessageV2.WithParts {
  return {
    info: {
      id: input.id,
      sessionID: input.sessionID,
      role: "assistant",
      time: { created: input.time, completed: input.time + 1 },
      parentID: input.parentID,
      modelID: mid,
      providerID: pid,
      mode: "build",
      agent: "code",
      path: { cwd: "/repo", root: "/repo" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: input.finish ?? "stop",
    },
    parts: input.parts,
  }
}

function sessions(messages: MessageV2.WithParts[]): Session.Interface {
  return {
    get: () => Effect.succeed({ parentID: undefined }),
    admit: () => Effect.succeed(null),
    messages: (input?: { limit?: number }) => Effect.succeed(input?.limit ? messages.slice(-input.limit) : messages),
  } as unknown as Session.Interface
}

function summary(input: { seen: string[]; diffs: Snapshot.FileDiff[] }): SessionSummary.Interface {
  return {
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: (current: { messages: MessageV2.WithParts[] }) => {
      input.seen.push(...current.messages.map((item) => item.info.id))
      return Effect.succeed(input.diffs)
    },
  } as SessionSummary.Interface
}

const ref = { providerID: "test", modelID: "fake-memory-model" }

describe("memory ports", () => {
  test("session port extracts the latest turn, recall markers, and all assistant steps", async () => {
    const sessionID = SessionID.make("ses_memory_adapter")
    const uid = MessageID.make("msg_user")
    const recall = MessageID.make("msg_recall")
    const shell = MessageID.make("msg_shell")
    const final = MessageID.make("msg_final")
    const diffs = [
      {
        file: "packages/opencode/src/kilocode/memory/ports.ts",
        additions: 4,
        deletions: 1,
        status: "modified" as const,
      },
    ] satisfies Snapshot.FileDiff[]
    const seen: string[] = []
    const messages = [
      user({
        sessionID,
        id: uid,
        body: "remember the package test command with OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz1234567890",
      }),
      assistant({
        sessionID,
        id: recall,
        parentID: uid,
        time: 2,
        finish: "tool-calls",
        parts: [
          tool({
            sessionID,
            messageID: recall,
            name: "kilo_memory_recall",
            meta: { count: 2, bytes: 120, tokens: 30, files: ["project.md"] },
          }),
        ],
      }),
      assistant({
        sessionID,
        id: shell,
        parentID: uid,
        time: 4,
        finish: "tool-calls",
        parts: [
          tool({
            sessionID,
            messageID: shell,
            name: "bash",
            command: "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz1234567890 bun test",
          }),
        ],
      }),
      assistant({
        sessionID,
        id: final,
        parentID: uid,
        time: 6,
        parts: [text(sessionID, final, "Run bun test from packages/opencode for CLI memory tests.")],
      }),
    ]

    const view = await Effect.runPromise(
      MemorySession.port({ sessions: sessions(messages), summary: summary({ seen, diffs }) }).readTurn({
        sessionID,
        window: 24,
      }),
    )

    expect(view).toMatchObject({
      user: "remember the package test command with [redacted]",
      assistant: "Run bun test from packages/opencode for CLI memory tests.",
      lastAssistantID: final,
      sessionModel: ref,
      recalledMemory: true,
      diffs,
    })
    expect(view?.recent).toContain("Tool kilo_memory_recall completed")
    expect(view?.recent).toContain("command=[redacted]")
    expect(view?.recent).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz1234567890")
    expect(view?.user).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz1234567890")
    expect(seen).toEqual([uid, recall, shell, final])
  })

  test("model port resolves configured models and falls back to the session model", async () => {
    const seen: string[] = []
    const port = MemoryModel.port({ provider: provider({ seen }) })

    const configured = await Effect.runPromise(port.resolve({ configured: "test/memory-config-model", session: ref }))
    const fallback = await Effect.runPromise(port.resolve({ configured: "test/missing-memory-model", session: ref }))

    expect(configured.fallback).toBeUndefined()
    expect(fallback.fallback).toEqual({ reason: "model unavailable" })
    expect(seen).toEqual(["memory-config-model", "fake-memory-model"])
  })

  test("model port falls back to the session model when the configured model has no language model", async () => {
    const seen: string[] = []
    const broken = Effect.fail(
      new ModelNotFoundError({ providerID: pid, modelID: ModelV2.ID.make("memory-config-model") }),
    )
    const port = MemoryModel.port({ provider: provider({ seen, broken }) })

    const result = await Effect.runPromise(port.resolve({ configured: "test/memory-config-model", session: ref }))

    expect(result.fallback).toEqual({ reason: "model unavailable" })
    expect(seen).toEqual(["memory-config-model", "fake-memory-model"])
  })

  test("model port falls back to the session model when the configured model's SDK fails to load", async () => {
    const seen: string[] = []
    const broken = Effect.die(new Error("sdk failed to load"))
    const port = MemoryModel.port({ provider: provider({ seen, broken }) })

    const result = await Effect.runPromise(port.resolve({ configured: "test/memory-config-model", session: ref }))

    expect(result.fallback).toEqual({ reason: "model unavailable" })
    expect(seen).toEqual(["memory-config-model", "fake-memory-model"])
  })

  test("model port sends x-opencode-session for opencode-managed memory models", async () => {
    const calls: unknown[] = []
    const port = MemoryModel.port({
      provider: provider({ providerID: ProviderV2.ID.make("opencode"), calls }),
    })
    const resolved = await Effect.runPromise(port.resolve({ session: ref }))

    await port.run({
      handle: resolved.handle,
      sessionID: "ses_memory_headers",
      system: "system",
      prompt: "prompt",
      timeoutMs: 30_000,
    })

    const opts = calls[0] as { headers?: Record<string, string> }
    expect(opts.headers?.["x-opencode-session"]).toBe("ses_memory_headers")
  })

  test("model port omits opencode headers for non-opencode memory models", async () => {
    const calls: unknown[] = []
    const port = MemoryModel.port({ provider: provider({ calls }) })
    const resolved = await Effect.runPromise(port.resolve({ session: ref }))

    await port.run({
      handle: resolved.handle,
      sessionID: "ses_memory_headers",
      system: "system",
      prompt: "prompt",
      timeoutMs: 30_000,
    })

    const opts = calls[0] as { headers?: Record<string, string> }
    expect(opts.headers?.["x-opencode-session"]).toBeUndefined()
  })

  test("model port asks OpenAI-compatible providers for a non-streaming JSON response", async () => {
    const calls: unknown[] = []
    const port = MemoryModel.port({ provider: provider({ npm: "@ai-sdk/openai-compatible", calls }) })
    const resolved = await Effect.runPromise(port.resolve({ session: ref }))

    await port.run({
      handle: resolved.handle,
      sessionID: "ses_test",
      system: "system",
      prompt: "prompt",
      timeoutMs: 30_000,
    })

    const opts = calls[0] as { providerOptions?: Record<string, { stream?: boolean }> }
    expect(opts.providerOptions?.test?.stream).toBe(false)
  })

  test("model port still disables streaming when a compatible model is registered as openai", async () => {
    const calls: unknown[] = []
    const port = MemoryModel.port({
      provider: provider({
        npm: "@ai-sdk/openai-compatible",
        providerID: ProviderV2.ID.make("openai"),
        calls,
      }),
    })
    const resolved = await Effect.runPromise(port.resolve({ session: ref }))

    await port.run({
      handle: resolved.handle,
      sessionID: "ses_test",
      system: "system",
      prompt: "prompt",
      timeoutMs: 30_000,
    })

    const opts = calls[0] as { providerOptions?: Record<string, { stream?: boolean }> }
    expect(opts.providerOptions?.openai?.stream).toBe(false)
  })

  test("model port puts stream:false on the OpenAI-compatible request body", async () => {
    const seen: unknown[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = await request.json()
        seen.push(body)
        if ((body as { stream?: boolean }).stream !== false) {
          return new Response(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "The" } }] })}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          })
        }
        return Response.json({
          id: "mem",
          object: "chat.completion",
          created: 0,
          model: "fake-memory-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: '{"topic":"t","summary":"s"}',
                reasoning_content: "The user just",
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      },
    })
    try {
      const sdk = createOpenAICompatible({
        name: "test",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        apiKey: "unused",
      })
      const port = MemoryModel.port({
        provider: {
          ...provider({ npm: "@ai-sdk/openai-compatible" }),
          getLanguage: () => Effect.succeed(sdk.languageModel("fake-memory-model")),
        },
      })
      const resolved = await Effect.runPromise(port.resolve({ session: ref }))
      const result = await port.run({
        handle: resolved.handle,
        sessionID: "ses_test",
        system: "system",
        prompt: "prompt",
        timeoutMs: 30_000,
      })

      expect((seen[0] as { stream?: boolean }).stream).toBe(false)
      expect(result.text).toBe('{"topic":"t","summary":"s"}')
    } finally {
      server.stop(true)
    }
  })

  test("model port retries a transient provider failure once", async () => {
    const calls: unknown[] = []
    const err = new APICallError({
      message: "temporarily unavailable",
      url: "https://example.com/v1/generate",
      requestBodyValues: {},
      statusCode: 503,
      responseHeaders: {},
      responseBody: '{"error":"temporarily unavailable"}',
      isRetryable: true,
    })
    const port = MemoryModel.port({ provider: provider({ outputs: [err, "{}"], calls }) })
    const resolved = await Effect.runPromise(port.resolve({ session: ref }))

    await port.run({
      handle: resolved.handle,
      sessionID: "ses_test",
      system: "system",
      prompt: "prompt",
      timeoutMs: 30_000,
    })

    expect(calls).toHaveLength(2)
    const opts = calls[0] as { providerOptions?: Record<string, { stream?: boolean }> }
    expect(opts.providerOptions?.test?.stream).toBeUndefined()
  })

  test("model port emits a structured timeout error", async () => {
    const port = MemoryModel.port({ provider: provider({ hang: true }) })
    const resolved = await Effect.runPromise(port.resolve({ session: ref }))

    await expect(
      port.run({ handle: resolved.handle, sessionID: "ses_test", system: "system", prompt: "prompt", timeoutMs: 1 }),
    ).rejects.toMatchObject({ name: "TimeoutError", message: "memory model timed out" })
  })

  test("model port clears its timeout after successful output", async () => {
    const set = globalThis.setTimeout
    const clear = globalThis.clearTimeout
    const handles = new Set<ReturnType<typeof setTimeout>>()
    const cleared = new Set<ReturnType<typeof setTimeout>>()

    ;(globalThis as { setTimeout: typeof setTimeout }).setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      const handle = set(...args)
      if (args[1] === 30_000) handles.add(handle)
      return handle
    }) as typeof setTimeout
    ;(globalThis as { clearTimeout: typeof clearTimeout }).clearTimeout = ((
      handle?: Parameters<typeof clearTimeout>[0],
    ) => {
      if (handle && handles.has(handle as ReturnType<typeof setTimeout>)) {
        cleared.add(handle as ReturnType<typeof setTimeout>)
      }
      return clear(handle)
    }) as typeof clearTimeout

    try {
      const port = MemoryModel.port({ provider: provider({ outputs: ["{}"] }) })
      const resolved = await Effect.runPromise(port.resolve({ session: ref }))

      await port.run({
        handle: resolved.handle,
        sessionID: "ses_test",
        system: "system",
        prompt: "prompt",
        timeoutMs: 30_000,
      })
    } finally {
      ;(globalThis as { setTimeout: typeof setTimeout }).setTimeout = set
      ;(globalThis as { clearTimeout: typeof clearTimeout }).clearTimeout = clear
    }

    expect(handles.size).toBe(1)
    expect(cleared.size).toBe(1)
  })
})

describe("memory turn", () => {
  function config(model?: string | null) {
    return { get: () => Effect.succeed({ memory_model: model }) }
  }

  const binding = { origin: "https://example.invalid", account: "first", organization: "first-org", locked: false }

  async function close(
    model?: string | null,
    broken?: Effect.Effect<never, ModelNotFoundError>,
    opts?: { idle?: boolean; admits: (attempt: number) => boolean },
  ) {
    await using tmp = await tmpdir()
    const ctx: InstanceContext = {
      directory: tmp.path,
      worktree: tmp.path,
      project: {
        id: ProjectV2.ID.make("memory-turn"),
        worktree: tmp.path,
        vcs: "git",
        time: { created: 0, updated: 0 },
        sandboxes: [],
      },
    }
    const sessionID = SessionID.make("ses_memory_turn")
    const uid = MessageID.make("msg_turn_user")
    const final = MessageID.make("msg_turn_final")
    const messages = [
      user({ sessionID, id: uid, body: "Which command runs the CLI memory tests?" }),
      assistant({
        sessionID,
        id: final,
        parentID: uid,
        time: 2,
        parts: [text(sessionID, final, "Run bun test from packages/opencode for CLI memory tests.")],
      }),
    ]
    const seen: string[] = []
    const bindings: (SessionPin | null | undefined)[] = []
    let attempts = 0
    let reads = 0
    const prior = Global.Path.data
    ;(Global.Path as { data: string }).data = path.join(tmp.path, "data")
    installMemoryRuntime()
    try {
      await KiloMemory.enable({ ctx })
      const root = MemoryPaths.root({ ctx })
      const memory = MemoryService.make()
      const idle = Promise.withResolvers<void>()
      let drops = 0
      const pending = {
        ...memory,
        dropLock: (id: string) => {
          memory.dropLock(id)
          drops += 1
          if (drops === 2) idle.resolve()
        },
      }
      const store = sessions(messages)
      const models = provider({
        seen,
        broken,
        outputs: ['{"topic":"memory","summary":"Found the CLI memory test command.","operations":[],"skipped":[]}'],
      })
      if (opts?.idle) {
        memory.setIdleSettle(1)
        await Effect.runPromise(
          Effect.gen(function* () {
            const now = Date.now()
            yield* memory.recordSession({
              root,
              sessionID,
              topic: "Prior turn",
              summary: "Prior digest",
              time: now,
            })
            yield* memory.commit({
              root,
              now,
              messageID: "last-turn",
              typed: true,
              digest: true,
              tokens: 0,
              count: 0,
            })
          }),
        )
      }
      await Effect.runPromise(
        MemoryTurn.close({
          sessionID,
          reason: "completed",
          sessions: {
            ...store,
            admit: (id) =>
              Effect.gen(function* () {
                expect(id).toBe(sessionID)
                expect(yield* InstanceRef).toBe(ctx)
                attempts += 1
                if (opts && !opts.admits(attempts)) {
                  return yield* new AccountContextError({
                    reason: "session_scope_changed",
                    message: "Account switched",
                  })
                }
                return binding
              }),
            messages: (input) => {
              reads += 1
              return store.messages(input)
            },
          },
          summary: summary({ seen: [], diffs: [] }),
          provider: {
            ...models,
            getLanguage: (model) =>
              Current.pipe(
                Effect.tap((value) => Effect.sync(() => bindings.push(value))),
                Effect.andThen(models.getLanguage(model)),
              ),
          },
          config: config(model),
        }).pipe(Effect.provideService(InstanceRef, ctx), Effect.provideService(MemoryService.Service, pending)),
      )
      if (opts?.idle) {
        expect(seen).toEqual([])
        await idle.promise
      }
    } finally {
      MemoryTimers.cancel(sessionID)
      ;(Global.Path as { data: string }).data = prior
    }
    return { seen, bindings, reads, attempts }
  }

  test("close runs automatic saves on the configured memory_model", async () => {
    expect(await close("test/memory-config-model")).toMatchObject({
      seen: ["memory-config-model"],
      bindings: [binding],
    })
  })

  test("close uses the session model when memory_model is unset", async () => {
    expect((await close()).seen).toEqual(["fake-memory-model"])
  })

  test("close uses the session model when memory_model is null", async () => {
    expect((await close(null)).seen).toEqual(["fake-memory-model"])
  })

  test("close falls back to the session model when memory_model is malformed", async () => {
    expect((await close("memory-config-model")).seen).toEqual(["fake-memory-model"])
  })

  test("close falls back to the session model when memory_model is unavailable", async () => {
    expect((await close("test/missing-memory-model")).seen).toEqual(["fake-memory-model"])
  })

  test("close falls back to the session model when the configured memory_model cannot load", async () => {
    const broken = Effect.die(new Error("sdk failed to load"))
    expect((await close("test/memory-config-model", broken)).seen).toEqual(["memory-config-model", "fake-memory-model"])
  })

  test("denial skips the transcript and model on turn close", async () => {
    expect(await close(undefined, undefined, { admits: () => false })).toEqual({
      seen: [],
      bindings: [],
      reads: 0,
      attempts: 1,
    })
  })

  test("idle flush re-admits the same session and supplies the current binding", async () => {
    expect(await close(undefined, undefined, { idle: true, admits: () => true })).toEqual({
      seen: ["fake-memory-model"],
      bindings: [binding],
      reads: 2,
      attempts: 2,
    })
  })

  test("idle flush skips the transcript and model if admission fails after an account switch", async () => {
    expect(await close(undefined, undefined, { idle: true, admits: (attempt) => attempt === 1 })).toEqual({
      seen: [],
      bindings: [],
      reads: 1,
      attempts: 2,
    })
  })
})
