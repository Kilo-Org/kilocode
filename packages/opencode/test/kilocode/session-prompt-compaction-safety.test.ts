// Regressions for SessionPrompt.runLoop compaction-history safety.
// Ensures Kilo's post-filterCompacted trim and post-summary media strip are
// applied before messages are serialized for the provider request.

import path from "path"
import fs from "fs/promises"
import { Global } from "@opencode-ai/core/global"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { describe, expect } from "bun:test"
import { Effect, Fiber, Layer } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable } from "@opencode-ai/core/session/sql"
import { eq } from "drizzle-orm"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "../../src/background/job"
import { Bus } from "../../src/bus"
import { GlobalBus } from "../../src/bus/global"
import { KiloSessionEvent } from "../../src/kilocode/session/event"
import { Schema } from "effect"
import { Command } from "../../src/command"
import { Config } from "../../src/config/config"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { InstanceState } from "../../src/effect/instance-state"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { Env } from "../../src/env"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Format } from "../../src/format"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { LSP } from "../../src/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "../../src/provider/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Question } from "../../src/question"
import { Session } from "../../src/session/session"
import { SessionCompaction } from "../../src/session/compaction"
import { Instruction } from "../../src/session/instruction"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SystemPrompt } from "../../src/session/system"
import { SessionSummary } from "../../src/session/summary"
import { Todo } from "../../src/session/todo"
import { Skill } from "../../src/skill"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "../../src/tool/registry"
import { Truncate } from "../../src/tool/truncate"
import { KiloSessions } from "../../src/kilo-sessions/kilo-sessions"
import * as Log from "@opencode-ai/core/util/log"
import { MemoryService } from "@kilocode/kilo-memory/effect/service"
import { provideTmpdirServer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"

Log.init({ print: false })

const ref = {
  providerID: ProviderV2.ID.make("test"),
  modelID: ModelV2.ID.make("test-model"),
}

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const plugin = Layer.mock(Plugin.Service)({
  trigger: <Name extends string, Input, Output>(_name: Name, _input: Input, output: Output) => Effect.succeed(output),
  list: () => Effect.succeed([]),
  init: () => Effect.void,
})

const mcp = Layer.succeed(
  MCP.Service,
  MCP.Service.of({
    status: () => Effect.succeed({}),
    clients: () => Effect.succeed({}),
    tools: () => Effect.succeed({}),
    prompts: () => Effect.succeed({}),
    resources: () => Effect.succeed({}),
    instructions: () => Effect.succeed([]),
    resourceTemplates: () => Effect.succeed({}),
    add: () => Effect.succeed({ status: { status: "disabled" as const } }),
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    remove: () => Effect.void, // kilocode_change
    getPrompt: () => Effect.succeed(undefined),
    readResource: () => Effect.succeed(undefined),
    startAuth: () => Effect.die("unexpected MCP auth in prompt safety tests"),
    authenticate: () => Effect.die("unexpected MCP auth in prompt safety tests"),
    finishAuth: () => Effect.die("unexpected MCP auth in prompt safety tests"),
    removeAuth: () => Effect.void,
    cancelAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

const memoryNode = LayerNode.make({ service: MemoryService.Service, layer: MemoryService.layer, deps: [] })
const serverNode = LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] })
const root = LayerNode.group([
  SessionPrompt.node,
  Session.node,
  SessionProjector.node,
  MessageV2.node,
  Snapshot.node,
  LLM.node,
  Env.node,
  AgentSvc.node,
  Command.node,
  Permission.node,
  Plugin.node,
  Config.node,
  ProviderSvc.node,
  LSP.node,
  MCP.node,
  FSUtil.node,
  BackgroundJob.node,
  SessionStatus.node,
  SessionRunState.node,
  Database.node,
  EventV2Bridge.node,
  Question.node,
  Todo.node,
  ToolRegistry.node,
  Skill.node,
  Git.node,
  Ripgrep.node,
  Format.node,
  Truncate.node,
  SessionProcessor.node,
  Image.node,
  SessionCompaction.node,
  SessionRevert.node,
  Instruction.node,
  SystemPrompt.node,
  CrossSpawnSpawner.node,
  RuntimeFlags.node,
  memoryNode,
  serverNode,
])

function makeHttp() {
  return LayerNode.compile(root, [
    [SessionSummary.node, summary],
    [Plugin.node, plugin],
    [LSP.node, lsp],
    [MCP.node, mcp],
    [RuntimeFlags.node, RuntimeFlags.layer()],
    [KiloSessions.node, KiloSessions.testLayer],
  ])
}

const it = testEffect(makeHttp())

const cfg = {
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: true,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          modalities: { input: ["text" as const, "image" as const, "pdf" as const], output: ["text" as const] },
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

const user = Effect.fn("prompt-safety.user")(function* (
  sessionID: SessionID,
  text: string,
  input?: { synthetic?: boolean; editorContext?: MessageV2.User["editorContext"]; agent?: string },
) {
  const sessions = yield* Session.Service
  const msg = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: input?.agent ?? "code",
    model: ref,
    time: { created: Date.now() },
    tools: {},
    editorContext: input?.editorContext,
  } satisfies MessageV2.User)
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
    synthetic: input?.synthetic,
  } satisfies MessageV2.TextPart)
  return msg
})

const assistant = Effect.fn("prompt-safety.assistant")(function* (
  sessionID: SessionID,
  parentID: MessageID,
  input?: { text?: string; summary?: boolean; tokens?: MessageV2.Assistant["tokens"]; finish?: string },
) {
  const sessions = yield* Session.Service
  const msg = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "assistant",
    parentID,
    sessionID,
    mode: "code",
    agent: "code",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: input?.tokens ?? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
    finish: input?.finish ?? "end_turn",
    summary: input?.summary,
  } satisfies MessageV2.Assistant)
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text: input?.text ?? "done",
  } satisfies MessageV2.TextPart)
  return msg
})

const dangling = Effect.fn("prompt-safety.dangling")(function* (sessionID: SessionID, parentID: MessageID) {
  const sessions = yield* Session.Service
  return yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "assistant",
    parentID,
    sessionID,
    mode: "build",
    agent: "build",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
  } satisfies MessageV2.Assistant)
})

// Starts a separate Kilo process that holds a turn on the session, as a second `kilo serve` does while it waits on the provider.
const owner = Effect.fn("prompt-safety.owner")(function* (sessionID: SessionID) {
  const script = [
    `import { Effect } from "effect"`,
    `import { KiloSessionTurn } from ${JSON.stringify(path.join(import.meta.dir, "../../src/kilocode/session/turn.ts"))}`,
    `await Effect.runPromise(KiloSessionTurn.hold(process.env.TURN_SESSION, Effect.succeed(() => {})))`,
    `console.log("ready")`,
    `setInterval(() => {}, 60_000)`, // keeps the process alive until the test kills it
  ].join("\n")
  const proc = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn([process.execPath, "-e", script], {
        cwd: path.join(import.meta.dir, "../.."),
        env: { ...process.env, TURN_SESSION: sessionID },
        stdout: "pipe",
        stderr: "inherit",
      }),
    ),
    (proc) =>
      Effect.promise(() => {
        proc.kill("SIGKILL")
        return proc.exited
      }),
  )
  const out = yield* Effect.promise(async () => {
    const chunks: string[] = []
    for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
      chunks.push(chunk)
      if (chunks.join("").includes("ready")) break
    }
    return chunks.join("")
  })
  expect(out).toContain("ready")
  return proc
})

const file = Effect.fn("prompt-safety.file")(function* (
  sessionID: SessionID,
  messageID: MessageID,
  input: { mime: string; name: string; body: string },
) {
  const sessions = yield* Session.Service
  return yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "file",
    mime: input.mime,
    filename: input.name,
    url: `data:${input.mime};base64,${input.body}`,
  } satisfies MessageV2.FilePart)
})

const closes = Effect.fnUntraced(function* () {
  const ctx = yield* InstanceState.context
  const events: Schema.Schema.Type<typeof KiloSessionEvent.TurnClose.properties>[] = []
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const handler = (event: { directory?: string; payload: { type: string; properties: unknown } }) => {
        if (event.directory === ctx.directory && event.payload.type === KiloSessionEvent.TurnClose.type) {
          events.push(Schema.decodeUnknownSync(KiloSessionEvent.TurnClose.properties)(event.payload.properties))
        }
      }
      GlobalBus.on("event", handler)
      return handler
    }),
    (handler) =>
      Effect.sync(() => {
        GlobalBus.off("event", handler)
      }),
  )
  return events
})

describe("SessionPrompt compaction safety", () => {
  it.live("prunes a single-turn subagent payload before the provider request", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const closed = yield* closes()
        const root = yield* sessions.create({ title: "Parent" })
        const chat = yield* sessions.create({ parentID: root.id, title: "Single-turn pruning" })
        const request = yield* user(chat.id, "Complete the task")
        const outputs = ["stale-output".repeat(120_000), "recent-one", "recent-two"]
        expect(Buffer.byteLength(outputs.join(""))).toBeGreaterThan(1_250_000)
        for (const output of outputs) {
          const response = yield* assistant(chat.id, request.id, { finish: "tool-calls" })
          yield* sessions.updateMessage({ ...response, time: { ...response.time, completed: Date.now() } })
          yield* sessions.updatePart({
            id: PartID.ascending(),
            sessionID: chat.id,
            messageID: response.id,
            type: "tool",
            callID: crypto.randomUUID(),
            tool: "bash",
            state: {
              status: "completed",
              input: { command: "pwd" },
              output,
              title: "result",
              metadata: {},
              time: { start: Date.now(), end: Date.now() },
            },
          })
        }
        yield* llm.text("final answer")

        const result = yield* prompt.loop({ sessionID: chat.id })

        expect(closed).toEqual([
          {
            sessionID: chat.id,
            parentID: root.id,
            reason: "completed",
            turnId: request.id,
            requestedModel: ref,
            isAuto: false,
            continuationIds: [],
          },
        ])
        expect(yield* llm.calls).toBe(1)
        expect(result.parts.some((part) => part.type === "text" && part.text === "final answer")).toBe(true)
        const body = JSON.stringify((yield* llm.inputs).at(-1)?.messages)
        expect(Buffer.byteLength(body)).toBeLessThan(1_250_000)
        expect(body).toContain("[Old tool result content cleared]")
        expect(body).not.toContain("stale-output")
        expect(body).toContain("recent-one")
        expect(body).toContain("recent-two")
        const messages = yield* sessions.messages({ sessionID: chat.id })
        expect(messages.filter((message) => message.info.role === "user")).toHaveLength(1)
        expect(
          messages
            .flatMap((message) => message.parts)
            .filter((part) => part.type === "tool")
            .map((part) => part.state.status === "completed" && !!part.state.time.compacted),
        ).toEqual([true, false, false])
      }),
      { git: true, config: (url) => ({ ...providerCfg(url), compaction: { auto: false } }) },
    ),
  )

  it.live("closes a subtask continuation and its child with separate message IDs", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const closed = yield* closes()
        const chat = yield* sessions.create({
          title: "Subtask parent",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const start = yield* user(chat.id, "Delegate and summarize")
        yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: start.id,
          sessionID: chat.id,
          type: "subtask",
          prompt: "Reply briefly",
          description: "Inspect fixture",
          agent: "general",
          model: ref,
          command: "fixture",
        })
        yield* llm.text("child answer")
        yield* llm.text("parent answer")
        yield* prompt.loop({ sessionID: chat.id })
        const children = yield* sessions.children(chat.id)
        expect(children).toHaveLength(1)
        const child = children.at(0)!
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const ids = msgs.filter((msg) => msg.info.role === "user" && msg.info.id !== start.id).map((msg) => msg.info.id)
        expect(ids).toHaveLength(1)
        expect(closed.find((event) => event.sessionID === chat.id)).toMatchObject({
          turnId: start.id,
          requestedModel: ref,
          isAuto: false,
          continuationIds: ids,
          reason: "completed",
        })
        const nested = closed.find((event) => event.sessionID === child.id)
        expect(nested).toMatchObject({ parentID: chat.id, continuationIds: [], reason: "completed" })
        expect(nested?.turnId).toBeTruthy()
        expect([start.id, ...ids]).not.toContain(nested?.turnId)
        expect(closed).toHaveLength(2)
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("publishes the close when the stored starting model is malformed", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const closed = yield* closes()
        const chat = yield* sessions.create({ title: "Malformed model" })
        const start = yield* user(chat.id, "Answer once")
        // Stored message data is cast rather than decoded on read, so a malformed model can reach the loop.
        const { db } = yield* Database.Service
        const row = yield* db.select().from(MessageTable).where(eq(MessageTable.id, start.id)).get()
        yield* db
          .update(MessageTable)
          .set({ data: Object.assign(row!.data, { model: { providerID: "kilo" } }) })
          .where(eq(MessageTable.id, start.id))
          .run()
        yield* Effect.exit(prompt.loop({ sessionID: chat.id }))
        expect(closed).toHaveLength(1)
        const close = closed.at(0)
        expect(close).toMatchObject({ sessionID: chat.id, turnId: start.id })
        expect(close?.reason).toBeTruthy()
        expect(close).not.toHaveProperty("requestedModel")
        expect(close).not.toHaveProperty("isAuto")
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("repeats the turn id when a bare loop resumes the turn", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const closed = yield* closes()
        const chat = yield* sessions.create({ title: "Resumed turn" })
        const start = yield* user(chat.id, "Answer once")
        yield* llm.text("answer")
        yield* prompt.loop({ sessionID: chat.id })
        yield* prompt.loop({ sessionID: chat.id })
        const close = {
          sessionID: chat.id,
          parentID: undefined,
          reason: "completed",
          turnId: start.id,
          requestedModel: ref,
          isAuto: false,
          continuationIds: [],
        } as const
        expect(closed).toEqual([close, close])
        expect(yield* llm.calls).toBe(1)
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("resumes after a continuation with the latest continuation as the turn id", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const closed = yield* closes()
        const chat = yield* sessions.create({
          title: "Resumed subtask parent",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const start = yield* user(chat.id, "Delegate and summarize")
        yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: start.id,
          sessionID: chat.id,
          type: "subtask",
          prompt: "Reply briefly",
          description: "Inspect fixture",
          agent: "general",
          model: ref,
          command: "fixture",
        })
        yield* llm.text("child answer")
        yield* llm.text("parent answer")
        yield* prompt.loop({ sessionID: chat.id })
        yield* prompt.loop({ sessionID: chat.id })
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const ids = msgs.filter((msg) => msg.info.role === "user" && msg.info.id !== start.id).map((msg) => msg.info.id)
        expect(ids).toHaveLength(1)
        const parent = closed.filter((event) => event.sessionID === chat.id)
        expect(parent).toEqual([
          {
            sessionID: chat.id,
            parentID: undefined,
            reason: "completed",
            turnId: start.id,
            requestedModel: ref,
            isAuto: false,
            continuationIds: ids,
          },
          {
            sessionID: chat.id,
            parentID: undefined,
            reason: "completed",
            turnId: ids.at(0),
            requestedModel: ref,
            isAuto: false,
            continuationIds: [],
          },
        ])
        expect(closed).toHaveLength(3)
        expect(yield* llm.calls).toBe(2)
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("keeps plan reminders when pruning an oversized request", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Plan pruning" })
        const request = yield* user(chat.id, "Plan the task", { agent: "plan" })
        for (const output of ["stale-output".repeat(120_000), "recent-one", "recent-two"]) {
          const response = yield* assistant(chat.id, request.id, { finish: "tool-calls" })
          yield* sessions.updateMessage({ ...response, time: { ...response.time, completed: Date.now() } })
          yield* sessions.updatePart({
            id: PartID.ascending(),
            sessionID: chat.id,
            messageID: response.id,
            type: "tool",
            callID: crypto.randomUUID(),
            tool: "bash",
            state: {
              status: "completed",
              input: { command: "pwd" },
              output,
              title: "result",
              metadata: {},
              time: { start: Date.now(), end: Date.now() },
            },
          })
        }
        yield* llm.text("final answer")

        yield* prompt.loop({ sessionID: chat.id })

        const body = JSON.stringify((yield* llm.inputs).at(-1)?.messages)
        expect(body).not.toContain("stale-output")
        expect(body).toContain("## Plan File")
      }),
      { git: true, config: (url) => ({ ...providerCfg(url), compaction: { auto: false } }) },
    ),
  )

  it.live("compacts estimated outgoing context before the provider request", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Preflight compaction",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })

        const closed = yield* closes()
        const old = yield* user(chat.id, "x".repeat(240_000))
        yield* assistant(chat.id, old.id, { text: "old answer" })
        const current = yield* user(chat.id, "continue")
        yield* file(chat.id, current.id, { mime: "image/png", name: "current.png", body: "CURRENTIMAGE" })
        yield* llm.text("compacted history")
        yield* llm.text("final answer")

        const result = yield* prompt.loop({ sessionID: chat.id })

        expect(yield* llm.calls).toBe(2)
        expect(result.parts.some((part) => part.type === "text" && part.text === "final answer")).toBe(true)
        const inputs = yield* llm.inputs
        expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("CURRENTIMAGE")
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        expect(msgs.some((msg) => msg.info.role === "assistant" && msg.info.summary === true)).toBe(true)
        const ids = msgs
          .filter((msg) => msg.info.role === "user" && msg.info.id !== old.id && msg.info.id !== current.id)
          .map((msg) => msg.info.id)
        expect(ids.length).toBeGreaterThan(0)
        expect(closed).toEqual([
          {
            sessionID: chat.id,
            parentID: undefined,
            reason: "completed",
            turnId: current.id,
            requestedModel: ref,
            isAuto: false,
            continuationIds: ids,
          },
        ])
        const marker = msgs.flatMap((msg) => msg.parts).find((part) => part.type === "compaction")
        expect(marker?.type).toBe("compaction")
        if (marker?.type === "compaction") expect(marker.overflow).toBe(false)
      }),
      {
        git: true,
        config: (url) => ({
          ...providerCfg(url),
          compaction: {
            auto: true,
            threshold_percent: 70,
            tail_turns: 0,
            preserve_recent_tokens: 0,
          },
        }),
      },
    ),
  )

  it.live(
    "answers a pending request once after prior usage triggers compaction",
    () =>
      provideTmpdirServer(
        Effect.fnUntraced(function* ({ llm }) {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          // Explicit title so the auxiliary title-generation call is skipped and llm.calls stays exact.
          const chat = yield* sessions.create({ title: "Pending request replay" })
          const old = yield* user(chat.id, "old request")
          yield* assistant(chat.id, old.id, {
            tokens: { input: 95_000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
          })
          const editor = { activeFile: "src/app.ts", openTabs: ["src/app.ts"] }
          const pending = yield* user(chat.id, "pending request", { editorContext: editor })
          yield* file(chat.id, pending.id, { mime: "image/png", name: "pending.png", body: "PENDINGIMAGE" })
          yield* llm.text("summary")
          yield* llm.text("answer")

          const result = yield* prompt.loop({ sessionID: chat.id })

          expect(yield* llm.calls).toBe(2)
          expect(result.parts.some((part) => part.type === "text" && part.text === "answer")).toBe(true)
          const body = JSON.stringify((yield* llm.inputs).at(-1)?.messages)
          expect(body.match(/pending request/g)).toHaveLength(1)
          expect(body).toContain("PENDINGIMAGE")
          const messages = yield* sessions.messages({ sessionID: chat.id })
          const resumed = messages.findLast((msg) => msg.info.role === "user")
          expect(resumed?.info.role === "user" ? resumed.info.editorContext : undefined).toEqual(editor)
          expect(
            messages
              .flatMap((msg) => msg.parts)
              .filter((part) => part.type === "text" && part.text === "pending request" && !part.synthetic),
          ).toHaveLength(1)
        }),
        { git: true, config: providerCfg },
      ),
    30_000,
  )

  for (const finish of ["stop", "tool_calls", "length"] as const) {
    it.live(
      `does not replay completed work after a ${finish} response exceeds the budget`,
      () =>
        provideTmpdirServer(
          Effect.fnUntraced(function* ({ llm }) {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const tools = finish !== "stop"
            // Explicit title so the auxiliary title-generation call is skipped and llm.calls stays exact.
            const chat = yield* sessions.create({
              title: "Completed work no-replay",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* llm.push(
              (tools ? reply().tool("glob", { pattern: "*.txt" }) : reply().text("answer"))
                .finish(finish)
                .usage({ input: 95_000, output: 100 }),
            )
            if (tools) {
              yield* llm.text("tool progress summary")
              yield* llm.text("answer")
            }
            yield* user(chat.id, "perform this once")

            const result = yield* prompt.loop({ sessionID: chat.id })

            expect(yield* llm.calls).toBe(tools ? 3 : 1)
            expect(result.parts.some((part) => part.type === "text" && part.text === "answer")).toBe(true)
            const parts = (yield* sessions.messages({ sessionID: chat.id })).flatMap((msg) => msg.parts)
            expect(parts.filter((part) => part.type === "text" && part.text === "perform this once")).toHaveLength(1)
            expect(parts.filter((part) => part.type === "tool")).toHaveLength(tools ? 1 : 0)
          }),
          { git: true, config: providerCfg },
        ),
      30_000,
    )
  }

  it.live(
    "includes completed tool progress when a saved marker requests replay",
    () =>
      provideTmpdirServer(
        Effect.fnUntraced(function* ({ llm }) {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const compaction = yield* SessionCompaction.Service
          // Explicit title so the auxiliary title-generation call is skipped and llm.calls stays exact.
          const chat = yield* sessions.create({ title: "Saved marker replay" })
          const old = yield* user(chat.id, "old request")
          yield* assistant(chat.id, old.id)
          const request = yield* user(chat.id, "run the tool")
          const response = yield* assistant(chat.id, request.id, { finish: "tool-calls" })
          yield* sessions.updatePart({
            id: PartID.ascending(),
            sessionID: chat.id,
            messageID: response.id,
            type: "tool",
            callID: "call_glob",
            tool: "glob",
            state: {
              status: "completed",
              input: { pattern: "*.txt" },
              output: "already ran glob",
              title: "glob",
              metadata: {},
              time: { start: Date.now(), end: Date.now() },
            },
          })
          yield* compaction.create({ sessionID: chat.id, agent: "code", model: ref, auto: true, overflow: false })
          yield* llm.text("tool progress summary")
          yield* llm.text("answer")

          yield* prompt.loop({ sessionID: chat.id })

          expect(yield* llm.calls).toBe(2)
          expect(JSON.stringify((yield* llm.inputs)[0]?.messages)).toContain("already ran glob")
          const messages = yield* sessions.messages({ sessionID: chat.id })
          expect(
            messages.flatMap((msg) => msg.parts).filter((part) => part.type === "text" && part.text === "run the tool"),
          ).toHaveLength(1)
        }),
        { git: true, config: providerCfg },
      ),
    30_000,
  )

  it.live("trims plain-text summary history before provider request", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Prompt safety",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })

        const early = yield* user(chat.id, "old prompt with image")
        yield* file(chat.id, early.id, { mime: "image/png", name: "old.png", body: "OLDPAYLOAD" })
        yield* assistant(chat.id, early.id, { text: "old answer" })
        const status = yield* user(chat.id, "status?")
        yield* assistant(chat.id, status.id, { text: "summary body", summary: true })
        yield* user(chat.id, "new prompt")
        yield* llm.text("final answer")

        yield* prompt.loop({ sessionID: chat.id })

        const inputs = yield* llm.inputs
        const body = JSON.stringify(inputs.at(-1)?.messages)
        expect(body).toContain("status?")
        expect(body).toContain("summary body")
        expect(body).toContain("new prompt")
        expect(body).not.toContain("old prompt with image")
        expect(body).not.toContain("OLDPAYLOAD")
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("strips historical media before provider request", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Prompt media safety",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })

        const status = yield* user(chat.id, "status?")
        yield* assistant(chat.id, status.id, { text: "summary body", summary: true })
        const hist = yield* user(chat.id, "historical media")
        yield* file(chat.id, hist.id, { mime: "image/png", name: "hist.png", body: "HISTIMAGE" })
        yield* file(chat.id, hist.id, { mime: "application/pdf", name: "hist.pdf", body: "HISTPDF" })
        yield* user(chat.id, "current prompt")
        yield* llm.text("final answer")

        yield* prompt.loop({ sessionID: chat.id })

        const inputs = yield* llm.inputs
        const body = JSON.stringify(inputs.at(-1)?.messages)
        expect(body).toContain("[Attached image/png: hist.png]")
        expect(body).toContain("[Attached application/pdf: hist.pdf]")
        expect(body).toContain("current prompt")
        expect(body).not.toContain("HISTIMAGE")
        expect(body).not.toContain("HISTPDF")
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("preserves current media before synthetic handoff with editor context", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Prompt handoff safety",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })

        const status = yield* user(chat.id, "status?")
        yield* assistant(chat.id, status.id, { text: "summary body", summary: true })
        const hist = yield* user(chat.id, "older image")
        yield* file(chat.id, hist.id, { mime: "image/png", name: "old.png", body: "OLDIMAGE" })
        const current = yield* user(chat.id, "check this image")
        yield* file(chat.id, current.id, { mime: "image/png", name: "current.png", body: "CURRENTIMAGE" })
        yield* assistant(chat.id, current.id, { text: "handoff", summary: false })
        yield* user(chat.id, "Summarize the task tool output above and continue with your task.", {
          synthetic: true,
          editorContext: { activeFile: "src/app.ts" },
        })
        yield* llm.text("final answer")

        yield* prompt.loop({ sessionID: chat.id })

        const inputs = yield* llm.inputs
        const body = JSON.stringify(inputs.at(-1)?.messages)
        expect(body).toContain("[Attached image/png: old.png]")
        expect(body).toContain("CURRENTIMAGE")
        expect(body).toContain("src/app.ts")
        expect(body).not.toContain("OLDIMAGE")
        expect(body).not.toContain("[Attached image/png: current.png]")
      }),
      { git: true, config: providerCfg },
    ),
  )
})

describe("SessionPrompt recovery", () => {
  it.live("recovers from a dangling assistant row before replying", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Prompt tail recovery" })
        const first = yield* user(chat.id, "Before the crash")
        const stale = yield* dangling(chat.id, first.id)

        yield* llm.text("recovered")

        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [{ type: "text", text: "Continue after the dangling assistant" }],
        })

        expect(result.info.role).toBe("assistant")
        expect(result.info.id).not.toBe(stale.id)
        expect(result.parts.some((part) => part.type === "text" && part.text === "recovered")).toBe(true)
        expect(yield* llm.calls).toBe(1)

        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const empty = msgs.filter(
          (msg) => msg.info.role === "assistant" && msg.parts.length === 0 && !msg.info.finish && !msg.info.error,
        )
        expect(empty).toHaveLength(0)
        expect(msgs.some((msg) => msg.info.id === stale.id)).toBe(false)
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("marks the session turn on disk while a reply runs, for other Kilo processes", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Turn marker" })
        const marker = path.join(Global.Path.state, "session-turn", `${chat.id}.${process.pid}`)
        const gate = Promise.withResolvers<void>()
        yield* llm.hold("done", gate.promise)

        const run = yield* prompt
          .prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "Reply while held" }] })
          .pipe(Effect.forkChild)
        yield* llm.wait(1)
        expect(yield* Effect.promise(() => fs.readFile(marker, "utf8"))).toBeString()

        gate.resolve()
        yield* Fiber.join(run)
        expect(
          yield* Effect.promise(() =>
            fs.stat(marker).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false)
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("keeps an empty assistant that another live process is still writing", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Cross-process reply" })
        const first = yield* user(chat.id, "Sent through the other process")
        const live = yield* dangling(chat.id, first.id)
        yield* owner(chat.id)

        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "Sent while the other process waits" }],
        })

        const msgs = yield* sessions.messages({ sessionID: chat.id })
        expect(msgs.some((msg) => msg.info.id === live.id)).toBe(true)
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("recovers a dangling assistant whose process crashed during the turn", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Crashed process reply" })
        const first = yield* user(chat.id, "Sent before the other process crashed")
        const stale = yield* dangling(chat.id, first.id)
        const proc = yield* owner(chat.id)
        proc.kill("SIGKILL")
        yield* Effect.promise(() => proc.exited)

        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "Sent after the crash" }],
        })

        const msgs = yield* sessions.messages({ sessionID: chat.id })
        expect(msgs.some((msg) => msg.info.id === stale.id)).toBe(false)
      }),
      { git: true, config: providerCfg },
    ),
  )

  it.live("recovers from persisted provider finish errors before replying", () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Provider finish error recovery" })
        const first = yield* user(chat.id, "before provider finish error")
        const stale = yield* sessions.updateMessage({
          id: MessageID.ascending(),
          role: "assistant",
          parentID: first.id,
          sessionID: chat.id,
          mode: "code",
          agent: "code",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: ref.modelID,
          providerID: ref.providerID,
          time: { created: Date.now() },
          finish: "error",
        } satisfies MessageV2.Assistant)
        yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: stale.id,
          sessionID: chat.id,
          type: "step-start",
        } satisfies MessageV2.StepStartPart)
        yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: stale.id,
          sessionID: chat.id,
          type: "step-finish",
          reason: "error",
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        } satisfies MessageV2.StepFinishPart)
        yield* llm.text("recovered")

        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "code",
          parts: [{ type: "text", text: "continue after provider finish error" }],
        })

        expect(result.info.role).toBe("assistant")
        expect(result.info.id).not.toBe(stale.id)
        expect(result.parts.some((part) => part.type === "text" && part.text === "recovered")).toBe(true)
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        expect(msgs.some((msg) => msg.info.id === stale.id)).toBe(false)
      }),
      { git: true, config: providerCfg },
    ),
  )
})
