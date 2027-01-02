import { expect } from "bun:test"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Agent } from "@/agent/agent"
import { MCP } from "@/mcp"
import { Permission } from "@/permission"
import { Provider } from "@/provider/provider"
import { Session } from "@/session/session"
import { MessageID, SessionID } from "@/session/schema"
import { SessionProcessor } from "@/session/processor"
import { SessionTools } from "@/session/tools"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { Plugin } from "@/plugin"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Database } from "@opencode-ai/core/database/database"
import { ProjectV2 } from "@opencode-ai/core/project"
import { InstanceRef } from "@/effect/instance-ref"
import type { InstanceContext } from "@/project/instance-context"
import { TestConfig } from "../fixture/config"
import { Effect, Layer } from "effect"
import { testEffect } from "../lib/effect"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"

const sessionID = SessionID.make("ses_mcp_link")
const messageID = MessageID.ascending()

const agent: Agent.Info = {
  name: "build",
  mode: "primary",
  options: {},
  permission: [{ permission: "*", pattern: "*", action: "allow" }],
}

const model = {
  providerID: ProviderV2.ID.make("test"),
  api: { id: "test-model" },
} as Provider.Model

const audioModel = {
  ...model,
  capabilities: {
    input: { text: true, audio: true, image: false, video: false, pdf: false },
  },
} as Provider.Model

const def = {
  name: "find",
  description: "Find a document",
  inputSchema: { type: "object", properties: {} },
} as MCPToolDef

const client = {
  callTool: async (params: { name: string }) =>
    params.name === "play"
      ? { content: [{ type: "audio" as const, mimeType: "audio/wav", data: "UklGRg==" }] }
      : { content: [{ type: "resource_link" as const, uri: "file:///tmp/notes.md", name: "notes.md" }] },
} as unknown as Client

const audio = {
  name: "play",
  description: "Play a clip",
  inputSchema: { type: "object", properties: {} },
} as MCPToolDef

const fakePlugin = Plugin.Service.of({
  init: () => Effect.void,
  list: () => Effect.succeed([]),
  trigger: (_name, _input, output) => Effect.succeed(output),
} satisfies Plugin.Interface)

const fakePermission = Permission.Service.of({
  ask: () => Effect.succeed({ manual: false }),
  reply: () => Effect.succeed(true),
  list: () => Effect.succeed([]),
  saveAlwaysRules: () => Effect.succeed(true),
  allowEverything: () => Effect.succeed(true),
  canEnableUnrestricted: () => Effect.succeed(true),
  managedState: () => Effect.succeed({ status: "personal" }),
  unattended: () => Effect.succeed(false),
  authorizationScope: () => Effect.succeed("personal"),
  pending: () => Effect.succeed(undefined),
} satisfies Permission.Interface)

const fakeTruncate = Truncate.Service.of({
  cleanup: () => Effect.void,
  write: () => Effect.succeed("output.txt"),
  output: (text: string) => Effect.succeed({ content: text, truncated: false }),
  limits: () => Effect.succeed({ maxLines: 2000, maxBytes: 50 * 1024 }),
} satisfies Truncate.Interface)

const instance = {
  directory: "/tmp",
  worktree: "/tmp",
  project: {
    id: ProjectV2.ID.make("test-project"),
    worktree: "/tmp",
    vcs: "git",
    time: { created: 0, updated: 0 },
    sandboxes: [],
  },
} satisfies InstanceContext

const sessionInfo = { id: sessionID, permission: [] } as unknown as Session.Info

const layer = Layer.mergeAll(
  Layer.succeed(Plugin.Service, fakePlugin),
  Layer.succeed(Permission.Service, fakePermission),
  Layer.succeed(
    MCP.Service,
    MCP.Service.of({
      tools: () =>
        Effect.succeed({
          docs_find: { def, client, clientName: "docs" },
          audio_play: { def: audio, client, clientName: "audio" },
        }),
      clients: () => Effect.succeed({}),
    } as Partial<MCP.Interface> as MCP.Interface),
  ),
  Layer.succeed(Truncate.Service, fakeTruncate),
  RuntimeFlags.layer(),
  Layer.mock(Agent.Service)({
    get: () => Effect.succeed(agent),
  }),
  Layer.mock(Session.Service)({
    get: () => Effect.succeed(sessionInfo),
  }),
  TestConfig.layer(),
  AppNodeBuilder.build(Database.node),
  Layer.succeed(
    ToolRegistry.Service,
    ToolRegistry.Service.of({
      ids: () => Effect.succeed([]),
      all: () => Effect.succeed([]),
      named: () => Effect.die("unused"),
      tools: () => Effect.succeed([]),
    }),
  ),
)

const it = testEffect(layer)

it.effect("surfaces MCP resource_link tool results to the model", () =>
  Effect.gen(function* () {
    const processor = {
      message: {
        id: messageID,
        sessionID,
        role: "assistant",
        parentID: MessageID.ascending(),
        agent: "build",
        mode: "build",
        path: { cwd: "/tmp", root: "/tmp" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: ModelV2.ID.make("test-model"),
        providerID: ProviderV2.ID.make("test"),
        time: { created: 1 },
      } satisfies SessionV1.Assistant,
      metadata: () => Effect.void,
      completeToolCall: () => Effect.void,
    } satisfies Pick<SessionProcessor.Handle, "message" | "metadata" | "completeToolCall">

    const tools = yield* SessionTools.resolve({
      agent,
      model,
      session: sessionInfo,
      processor,
      namedAgentTypes: [],
      messages: [],
      promptOps: {} as never,
      memoryCache: {},
    }).pipe(Effect.provideService(InstanceRef, instance))

    const execute = tools.docs_find?.execute
    if (!execute) throw new Error("docs_find tool is missing execute")

    const output = yield* Effect.promise(() =>
      execute(
        {},
        {
          toolCallId: "call-mcp-link",
          abortSignal: new AbortController().signal,
          messages: [],
        },
      ),
    )

    expect(output).toMatchObject({
      output: "notes.md: file:///tmp/notes.md",
    })
  }),
)

it.effect("attaches MCP audio tool results instead of returning empty output", () =>
  Effect.gen(function* () {
    const processor = {
      message: {
        id: messageID,
        sessionID,
        role: "assistant",
        parentID: MessageID.ascending(),
        agent: "build",
        mode: "build",
        path: { cwd: "/tmp", root: "/tmp" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: ModelV2.ID.make("test-model"),
        providerID: ProviderV2.ID.make("test"),
        time: { created: 1 },
      } satisfies SessionV1.Assistant,
      metadata: () => Effect.void,
      completeToolCall: () => Effect.void,
    } satisfies Pick<SessionProcessor.Handle, "message" | "metadata" | "completeToolCall">

    const tools = yield* SessionTools.resolve({
      agent,
      model: audioModel,
      session: sessionInfo,
      processor,
      namedAgentTypes: [],
      messages: [],
      promptOps: {} as never,
      memoryCache: {},
    }).pipe(Effect.provideService(InstanceRef, instance))

    const execute = tools.audio_play?.execute
    if (!execute) throw new Error("audio_play tool is missing execute")

    const output = yield* Effect.promise(() =>
      execute(
        {},
        {
          toolCallId: "call-mcp-audio",
          abortSignal: new AbortController().signal,
          messages: [],
        },
      ),
    )

    expect(output).toMatchObject({
      attachments: [
        {
          type: "file",
          mime: "audio/wav",
          url: "data:audio/wav;base64,UklGRg==",
        },
      ],
    })
  }),
)

it.effect("omits MCP audio with a text placeholder when the model lacks audio input", () =>
  Effect.gen(function* () {
    const processor = {
      message: {
        id: messageID,
        sessionID,
        role: "assistant",
        parentID: MessageID.ascending(),
        agent: "build",
        mode: "build",
        path: { cwd: "/tmp", root: "/tmp" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: ModelV2.ID.make("test-model"),
        providerID: ProviderV2.ID.make("test"),
        time: { created: 1 },
      } satisfies SessionV1.Assistant,
      metadata: () => Effect.void,
      completeToolCall: () => Effect.void,
    } satisfies Pick<SessionProcessor.Handle, "message" | "metadata" | "completeToolCall">

    const tools = yield* SessionTools.resolve({
      agent,
      model,
      session: sessionInfo,
      processor,
      namedAgentTypes: [],
      messages: [],
      promptOps: {} as never,
      memoryCache: {},
    }).pipe(Effect.provideService(InstanceRef, instance))

    const execute = tools.audio_play?.execute
    if (!execute) throw new Error("audio_play tool is missing execute")

    const output = yield* Effect.promise(() =>
      execute(
        {},
        {
          toolCallId: "call-mcp-audio-gated",
          abortSignal: new AbortController().signal,
          messages: [],
        },
      ),
    )

    expect(output).toMatchObject({
      output: "[Audio MCP content omitted: this model does not support audio input]",
      attachments: [],
    })
  }),
)
