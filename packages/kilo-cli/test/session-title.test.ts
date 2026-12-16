import { beforeEach, describe, expect, test } from "bun:test"
import { StreamEvent, LanguageModel, type LLMRequest } from "@opencode/ai/effect"
import { TestAI } from "@opencode/ai/testing"
import { OpenAIChat } from "@opencode/ai/protocols"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { aiClient } from "@opencode/core/effect/app-node-platform"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { KV } from "@opencode/core/kv"
import { Location } from "@opencode/core/location"
import { Model } from "@opencode/core/model"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginSupervisor } from "@opencode/core/plugin/supervisor"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTitle } from "@opencode/core/session/title"
import { Money } from "@opencode/schema/money"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { DateTime, Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { testEffect } from "../../core/test/lib/effect"
import { KiloSessionTitle } from "../src/session-title"

const now = DateTime.makeUnsafe(0)
let msgSeq = 0

function userMessage(text: string): SessionMessage.Info {
  return {
    type: "user",
    id: SessionMessage.ID.make(`msg_u${msgSeq++}`),
    text,
    time: { created: now },
  }
}

function syntheticMessage(text: string): SessionMessage.Info {
  return {
    type: "synthetic",
    id: SessionMessage.ID.make(`msg_s${msgSeq++}`),
    text,
    time: { created: now },
  }
}

function assistantToolMessage(status: "completed" | "running" | "error"): SessionMessage.Info {
  const base = {
    type: "tool" as const,
    id: `call_${msgSeq++}`,
    name: "read",
    time: { created: now },
  }
  const state =
    status === "completed"
      ? { status: "completed" as const, input: {}, content: [{ type: "text" as const, text: "ok" }] as const }
      : status === "running"
        ? { status: "running" as const, input: {}, metadata: {} }
        : { status: "error" as const, input: {}, error: { type: "unknown" as const, message: "failed" } }
  return {
    type: "assistant",
    id: SessionMessage.ID.make(`msg_a${msgSeq++}`),
    agent: Agent.defaultID,
    model: { providerID: Provider.ID.make("test"), id: Model.ID.make("test-model") },
    cost: Money.USD.zero,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    content: [{ ...base, state }],
    time: { created: now },
  }
}

describe("KiloSessionTitle.shouldRefine", () => {
  test("returns false for empty or synthetic-only messages", () => {
    expect(KiloSessionTitle.shouldRefine([])).toBe(false)
    expect(KiloSessionTitle.shouldRefine([syntheticMessage("system hint")])).toBe(false)
  })

  test("waits on 1 or 2 short user turns without completed tools", () => {
    expect(KiloSessionTitle.shouldRefine([userMessage("hi")])).toBe(false)
    expect(KiloSessionTitle.shouldRefine([userMessage("hi"), userMessage("can you help?")])).toBe(false)
  })

  test("triggers once 3 real user messages exist and ignores synthetic messages", () => {
    expect(
      KiloSessionTitle.shouldRefine([
        userMessage("hi"),
        syntheticMessage("injected"),
        userMessage("can you help?"),
      ]),
    ).toBe(false)
    expect(
      KiloSessionTitle.shouldRefine([
        userMessage("hi"),
        syntheticMessage("injected"),
        userMessage("can you help?"),
        userMessage("fix OAuth refresh race"),
      ]),
    ).toBe(true)
  })

  test("triggers early when first message is short and a tool completed", () => {
    expect(
      KiloSessionTitle.shouldRefine([userMessage("fix issue #412"), assistantToolMessage("completed")]),
    ).toBe(true)
  })

  test("does not trigger on running or failed tool calls alone", () => {
    expect(KiloSessionTitle.shouldRefine([userMessage("fix issue #412"), assistantToolMessage("running")])).toBe(
      false,
    )
    expect(KiloSessionTitle.shouldRefine([userMessage("fix issue #412"), assistantToolMessage("error")])).toBe(false)
  })

  test("waits for 3 turns when first message is already substantial", () => {
    const detailed = "x".repeat(200)
    expect(KiloSessionTitle.shouldRefine([userMessage(detailed), assistantToolMessage("completed")])).toBe(false)
    expect(
      KiloSessionTitle.shouldRefine([
        userMessage(detailed),
        assistantToolMessage("completed"),
        userMessage("follow-up"),
        userMessage("third turn"),
      ]),
    ).toBe(true)
  })
})

let requests: LLMRequest[] = []
let replies: string[] = []
let onStream: ((request: LLMRequest) => Effect.Effect<void>) | undefined
let onStoreGet: ((sessionID: Session.ID, session: Session.Info | undefined) => Effect.Effect<void>) | undefined
const model = LanguageModel.make({
  id: "title-model",
  provider: "test",
  route: OpenAIChat.route,
})
const cost = [
  {
    input: Money.USDPerMillionTokens.make(1),
    output: Money.USDPerMillionTokens.make(2),
    cache: {
      read: Money.USDPerMillionTokens.make(0.1),
      write: Money.USDPerMillionTokens.make(0.5),
    },
  },
]

const client = TestAI.layer({
  stream: (request: LLMRequest) => {
    requests.push(request)
    const text = replies.shift() ?? "Generated Title"
    const hook = onStream
    const events = Stream.make(
      StreamEvent.textDelta({ id: "title", text: `${text}\n` }),
      StreamEvent.finish({ reason: "stop" }),
    )
    if (!hook) return events
    return Stream.fromEffect(hook(request)).pipe(Stream.flatMap(() => events))
  },
  generate: () => Effect.die("unused"),
})

const runnerModels = Layer.mock(SessionRunnerModel.Service)({
  resolve: (session) =>
    Effect.succeed(
      SessionRunnerModel.resolved(model, {
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        cost,
        limit: { context: 200_000, output: 32_000 },
        variant: session.model?.variant,
      }),
    ),
})

const smallModels = Layer.mock(Model.Service, {
  small: () => Effect.succeed(undefined),
  get: () => Effect.succeed(undefined),
})

const wrappedStore = SessionStore.node.mapLayer((native) =>
  Layer.effect(
    SessionStore.Service,
    Effect.gen(function* () {
      const store = yield* SessionStore.Service
      return SessionStore.Service.of({
        ...store,
        get: (sessionID) =>
          store.get(sessionID).pipe(
            Effect.tap((session) => (onStoreGet ? onStoreGet(sessionID, session) : Effect.void)),
          ),
      })
    }),
  ).pipe(Layer.provide(native)),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      KV.node,
      SessionProjector.node,
      SessionStore.node,
      Agent.node,
      PluginHooks.node,
      SessionTitle.node,
    ]),
    [
      SessionStore.node.replace(wrappedStore),
      SessionTitle.node.replace(KiloSessionTitle.node),
      aiClient.replace(client),
      Model.node.replace(smallModels),
      SessionRunnerModel.node.replace(runnerModels),
      Location.node.replace(Location.boundNode({ directory: AbsolutePath.make("/project") })),
      PluginSupervisor.node.replace(Layer.empty),
    ],
  ),
)

const enableTitleAgent = Effect.gen(function* () {
  const agents = yield* Agent.Service
  yield* agents.transform((editor) => {
    editor.update(Agent.ID.make("title"), (agent) => {
      agent.mode = "primary"
      agent.hidden = true
      agent.system = "You are a title generator."
    })
  })
})

const insertSession = (
  id: Session.ID,
  options?: { title?: string; parentID?: Session.ID; directory?: string },
) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id,
        project_id: Project.ID.global,
        slug: id,
        directory: options?.directory ?? "/project",
        title: options?.title,
        parent_id: options?.parentID,
        version: "test",
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
  })

const addUserMessage = (sessionID: Session.ID, text: string, metadata?: SessionMessage.Info["metadata"]) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const messageID = SessionMessage.ID.create()
    yield* bus.publish(SessionEvent.InboxEnqueued, {
      sessionID,
      inboxID: messageID,
      item: { type: "user", payload: { text, metadata }, delivery: "steer" },
    })
    yield* bus.publish(SessionEvent.InboxDelivered, {
      sessionID,
      inboxID: messageID,
    })
  })

const addAssistantToolTurn = (sessionID: Session.ID, replyText: string) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const assistantMessageID = SessionMessage.ID.create()
    const toolID = `call_${assistantMessageID}`
    yield* bus.publish(SessionEvent.Step.Started, {
      sessionID,
      assistantMessageID,
      agent: Agent.defaultID,
      model: { id: Model.ID.make("title-model"), providerID: Provider.ID.make("test") },
      started: 0,
    })
    yield* bus.publish(SessionEvent.Tool.Input.Started, {
      sessionID,
      assistantMessageID,
      id: toolID,
      name: "read",
    })
    yield* bus.publish(SessionEvent.Tool.Called, {
      sessionID,
      assistantMessageID,
      id: toolID,
      input: { path: "auth.ts" },
      executed: true,
    })
    yield* bus.publish(SessionEvent.Tool.Success, {
      sessionID,
      assistantMessageID,
      id: toolID,
      content: [{ type: "text", text: "OAuth refresh race in auth.ts" }],
      executed: true,
    })
    yield* bus.publish(SessionEvent.Text.Started, { sessionID, assistantMessageID, ordinal: 1 })
    yield* bus.publish(SessionEvent.Text.Ended, {
      sessionID,
      assistantMessageID,
      ordinal: 1,
      text: replyText,
    })
    yield* bus.publish(SessionEvent.Step.Ended, {
      sessionID,
      assistantMessageID,
      finish: "stop",
      cost: Money.USD.zero,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
  })

const compact = (sessionID: Session.ID) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    yield* bus.publish(SessionEvent.Compaction.Started, { sessionID, reason: "auto" })
    yield* bus.publish(SessionEvent.Compaction.Ended, {
      sessionID,
      reason: "auto",
      model: { providerID: Provider.ID.make("test"), id: Model.ID.make("title-model") },
      text: "Summary of earlier turns.",
      cost: Money.USD.zero,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
  })

const waitForRename = (sessionID: Session.ID, expected: string) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const renamed = yield* Deferred.make<string>()
    yield* bus.subscribe(SessionEvent.Renamed).pipe(
      Stream.filter((event) => event.data.sessionID === sessionID && event.data.title === expected),
      Stream.take(1),
      Stream.runForEach((event) => Deferred.succeed(renamed, event.data.title)),
      Effect.forkScoped({ startImmediately: true }),
    )
    return renamed
  })

const completeTurn = (sessionID: Session.ID) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    yield* bus.publish(SessionEvent.Execution.Started, { sessionID })
    yield* bus.publish(SessionEvent.Execution.Succeeded, { sessionID })
    // Let the forked Bus subscriber process the turn-end event.
    yield* Effect.yieldNow
    yield* Effect.yieldNow
  })

beforeEach(() => {
  requests = []
  replies = []
  onStream = undefined
  onStoreGet = undefined
})

describe("KiloSessionTitle.node", () => {
  it.effect("generates initially on turn 1, refines once at 3 turns, and stops after", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting", "OAuth refresh token race", "Should not happen"]
      const sessionID = Session.ID.make("ses_title_two_stage")
      yield* insertSession(sessionID)

      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "hey")
      yield* title.generate(sessionID)
      yield* completeTurn(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("Greeting")
      expect(requests).toHaveLength(1)

      yield* addUserMessage(sessionID, "can you help me debug something?")
      yield* completeTurn(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("Greeting")
      expect(requests).toHaveLength(1)

      const refined = yield* waitForRename(sessionID, "OAuth refresh token race")
      yield* addUserMessage(sessionID, "fix the OAuth refresh token race in auth.ts")
      yield* completeTurn(sessionID)
      expect(yield* Deferred.await(refined)).toBe("OAuth refresh token race")
      expect((yield* store.get(sessionID))?.title).toBe("OAuth refresh token race")
      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1]?.messages)).toContain("Original request:")
      expect(JSON.stringify(requests[1]?.messages)).toContain("OAuth refresh token race")

      // A fourth turn must not trigger a third title generation.
      yield* addUserMessage(sessionID, "now add unit tests")
      yield* completeTurn(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("OAuth refresh token race")
      expect(requests).toHaveLength(2)
    }),
  )

  it.effect("allows refinement to keep an accurate title without retrying on later turns", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      const current = "Fix auto-approve prompt flicker"
      replies = [current, current]
      const sessionID = Session.ID.make("ses_title_keep")
      yield* insertSession(sessionID)
      const title = yield* SessionTitle.Service
      const store = yield* SessionStore.Service
      yield* addUserMessage(sessionID, "Fix flashing permission prompts during auto-approve")
      yield* title.generate(sessionID)
      expect(JSON.stringify(requests[0]?.system)).not.toContain("original objective")
      yield* addUserMessage(sessionID, `${current}\nrun tests`)
      yield* addUserMessage(sessionID, "open a PR")
      const requested = yield* Deferred.make<void>()
      onStream = () => Deferred.succeed(requested, undefined).pipe(Effect.asVoid)
      yield* completeTurn(sessionID)
      yield* Deferred.await(requested)
      const prompt = JSON.stringify(requests[1]?.messages)
      expect(prompt).toContain("run tests")
      expect(prompt).toContain(`Current title: ${current}`)
      expect(JSON.stringify(requests[1]?.system)).toContain("Return the current title exactly as written")
      expect(prompt).not.toContain("a different title")

      yield* addUserMessage(sessionID, "update the PR")
      yield* completeTurn(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe(current)
      expect(requests).toHaveLength(2)
    }),
  )

  it.effect("keeps follow-up reviews out of automatic and manual title context", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Permissions", "Auto-approve flicker", "Parallel permission requests"]
      const sessionID = Session.ID.make("ses_title_followup_review")
      yield* insertSession(sessionID)
      const title = yield* SessionTitle.Service
      yield* addUserMessage(sessionID, "Why do permission prompts flash during auto-approve?")
      yield* title.generate(sessionID)
      yield* addAssistantToolTurn(sessionID, "Concurrent permission requests overload the queue.")
      yield* addUserMessage(sessionID, "create a PR for this")
      const refined = yield* waitForRename(sessionID, "Auto-approve flicker")
      yield* addUserMessage(sessionID, "Review policy. ".repeat(800), KiloPromptInjected.command("review", "quick"))
      yield* addAssistantToolTurn(sessionID, "Uncommitted changes review scope")
      yield* completeTurn(sessionID)
      yield* Deferred.await(refined)
      yield* addUserMessage(sessionID, "Check parallel agents too")
      yield* title.generate(sessionID, { source: "manual" })

      expect(requests).toHaveLength(3)
      for (const request of requests.slice(1)) {
        const prompt = JSON.stringify(request.messages)
        expect(JSON.stringify(request.system)).toContain("original objective")
        expect(prompt).toContain("permission prompts flash")
        expect(prompt).toContain("overload the queue")
        expect(prompt).not.toContain("Review policy")
        expect(prompt).not.toContain("Uncommitted changes review scope")
      }
      expect(JSON.stringify(requests[2]?.messages)).toContain("Check parallel agents too")
      expect(JSON.stringify(requests[2]?.messages)).toContain("Reply with only a different title.")
      expect(JSON.stringify(requests[2]?.system)).not.toContain("Return the current title exactly as written")
    }),
  )

  it.effect("retains findings when a review started the session", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["OAuth review"]
      const sessionID = Session.ID.make("ses_title_initial_review")
      yield* insertSession(sessionID, { title: "Review" })
      const title = yield* SessionTitle.Service
      yield* addUserMessage(sessionID, "Review staged changes", KiloPromptInjected.command("review", "staged"))
      yield* addAssistantToolTurn(sessionID, "Found a token expiry bug")
      yield* title.generate(sessionID, { source: "manual" })
      expect(JSON.stringify(requests[0]?.messages)).toContain("Found a token expiry bug")
    }),
  )

  it.effect("refines after turn 1 when first message is short and a tool completed", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Issue #412", "Fix OAuth refresh race"]
      const sessionID = Session.ID.make("ses_title_short_tool")
      yield* insertSession(sessionID)

      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "fix issue #412")
      yield* title.generate(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("Issue #412")

      const refined = yield* waitForRename(sessionID, "Fix OAuth refresh race")
      yield* addAssistantToolTurn(sessionID, "Found an OAuth refresh race in auth.ts and fixed it.")
      yield* completeTurn(sessionID)

      expect(yield* Deferred.await(refined)).toBe("Fix OAuth refresh race")
      expect((yield* store.get(sessionID))?.title).toBe("Fix OAuth refresh race")
      expect(requests).toHaveLength(2)
    }),
  )

  it.effect("refines immediately if turn 1 with tools finished before Pass 1 completed", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Issue #412", "Fix OAuth refresh race"]
      const sessionID = Session.ID.make("ses_title_pass1_late")
      yield* insertSession(sessionID)

      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "fix issue #412")
      yield* addAssistantToolTurn(sessionID, "Found an OAuth refresh race in auth.ts.")
      yield* completeTurn(sessionID)

      const refined = yield* waitForRename(sessionID, "Fix OAuth refresh race")
      yield* title.generate(sessionID)

      expect(yield* Deferred.await(refined)).toBe("Fix OAuth refresh race")
      expect((yield* store.get(sessionID))?.title).toBe("Fix OAuth refresh race")
      expect(requests).toHaveLength(2)
    }),
  )

  it.effect("preserves a manual user rename and skips refinement", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting", "Should not overwrite"]
      const sessionID = Session.ID.make("ses_title_manual_rename")
      yield* insertSession(sessionID)

      const bus = yield* Bus.Service
      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "hi")
      yield* title.generate(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("Greeting")

      yield* bus.publish(SessionEvent.Renamed, { sessionID, title: "User custom title" })
      yield* addUserMessage(sessionID, "second turn")
      yield* addUserMessage(sessionID, "third turn")
      yield* completeTurn(sessionID)

      expect((yield* store.get(sessionID))?.title).toBe("User custom title")
      expect(requests).toHaveLength(1)
    }),
  )

  it.effect("does not refine sessions with an explicit initial title or manual regeneration", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting", "Manual refresh", "Should not happen"]
      const presetID = Session.ID.make("ses_title_preset")
      yield* insertSession(presetID, { title: "Explicit title" })
      yield* addUserMessage(presetID, "one")
      yield* addUserMessage(presetID, "two")
      yield* addUserMessage(presetID, "three")
      yield* completeTurn(presetID)

      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service
      expect((yield* store.get(presetID))?.title).toBe("Explicit title")
      expect(requests).toHaveLength(0)

      const manualID = Session.ID.make("ses_title_manual_regen")
      yield* insertSession(manualID)
      yield* addUserMessage(manualID, "hi")
      yield* title.generate(manualID)
      expect((yield* store.get(manualID))?.title).toBe("Greeting")

      // Explicit regeneration marks the session done so later turns do not auto-overwrite it.
      yield* title.generate(manualID, { source: "manual" })
      expect((yield* store.get(manualID))?.title).toBe("Manual refresh")
      yield* addUserMessage(manualID, "two")
      yield* addUserMessage(manualID, "three")
      yield* completeTurn(manualID)
      expect((yield* store.get(manualID))?.title).toBe("Manual refresh")
      expect(requests).toHaveLength(2)

      // Explicit regeneration on an untitled session (e.g. after Pass 1 failed) also marks done.
      replies = ["Manual from untitled", "Should not overwrite"]
      const untitledManualID = Session.ID.make("ses_title_manual_untitled")
      yield* insertSession(untitledManualID)
      yield* addUserMessage(untitledManualID, "hi")
      yield* title.generate(untitledManualID, { source: "manual" })
      expect((yield* store.get(untitledManualID))?.title).toBe("Manual from untitled")
      yield* addUserMessage(untitledManualID, "two")
      yield* addUserMessage(untitledManualID, "three")
      yield* completeTurn(untitledManualID)
      expect((yield* store.get(untitledManualID))?.title).toBe("Manual from untitled")
      expect(requests).toHaveLength(3)
    }),
  )

  it.effect("does not record a manual rename that lands while Pass 1 is in flight", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting", "Should not overwrite"]
      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      onStream = () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))

      const sessionID = Session.ID.make("ses_title_inflight_rename")
      yield* insertSession(sessionID)

      const bus = yield* Bus.Service
      const kv = yield* KV.Service
      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "hi")
      const pass1 = yield* title.generate(sessionID).pipe(Effect.forkScoped)
      yield* Deferred.await(started)

      // User renames while Pass 1 is streaming.
      yield* bus.publish(SessionEvent.Renamed, { sessionID, title: "User title during Pass 1" })
      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(pass1)

      expect((yield* store.get(sessionID))?.title).toBe("User title during Pass 1")
      expect(yield* kv.get(`kilo:session-title:${sessionID}`)).toBeUndefined()

      onStream = undefined
      yield* addUserMessage(sessionID, "second turn")
      yield* addUserMessage(sessionID, "third turn")
      yield* completeTurn(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("User title during Pass 1")
      expect(requests).toHaveLength(1)
    }),
  )

  it.effect("does not overwrite a manual rename that lands between runRefinement and inner.generate", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting", "Refined should abort"]
      const sessionID = Session.ID.make("ses_title_pass2_race")
      yield* insertSession(sessionID)

      const bus = yield* Bus.Service
      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "hi")
      yield* title.generate(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("Greeting")

      // Hit the exact gap between runRefinement's title check (read #2) and inner.generate's read (read #3)
      // so upstream's own CAS sees current.title === session.title and wrapBus's expectedTitle guard must abort.
      let gets = 0
      const pass2Finished = yield* Deferred.make<void>()
      onStoreGet = (id) => {
        if (id !== sessionID) return Effect.void
        gets++
        if (gets === 2) {
          return bus.publish(SessionEvent.Renamed, { sessionID, title: "User title before inner.generate" }).pipe(
            Effect.asVoid,
          )
        }
        return Effect.void
      }
      onStream = () => Deferred.succeed(pass2Finished, undefined).pipe(Effect.asVoid)

      yield* addUserMessage(sessionID, "second turn")
      yield* addUserMessage(sessionID, "third turn")
      yield* completeTurn(sessionID)
      yield* Deferred.await(pass2Finished)
      yield* Effect.yieldNow
      yield* Effect.yieldNow

      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1]?.messages)).toContain("Current title: User title before inner.generate")
      expect(JSON.stringify(requests[1]?.system)).not.toContain("Return the current title exactly as written")
      expect((yield* store.get(sessionID))?.title).toBe("User title before inner.generate")
    }),
  )

  it.effect("does not recreate KV state when a session is deleted while manual regeneration is in flight", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting", "Should not persist"]
      const sessionID = Session.ID.make("ses_title_delete_inflight")
      yield* insertSession(sessionID)

      const bus = yield* Bus.Service
      const kv = yield* KV.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "hi")
      yield* title.generate(sessionID)
      expect(yield* kv.get(`kilo:session-title:${sessionID}`)).toEqual({
        status: "initial",
        title: "Greeting",
      })

      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      onStream = () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))

      const manual = yield* title.generate(sessionID, { source: "manual" }).pipe(Effect.forkScoped)
      yield* Deferred.await(started)

      yield* bus.publish(SessionEvent.Deleted, { sessionID })
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(manual)

      expect(yield* kv.get(`kilo:session-title:${sessionID}`)).toBeUndefined()
    }),
  )

  it.effect("excludes a follow-up review even when it is the first visible request after compaction", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      const sessionID = Session.ID.make("ses_title_compacted_review")
      yield* insertSession(sessionID, { title: "Permission prompts" })
      const title = yield* SessionTitle.Service
      yield* addUserMessage(sessionID, "Fix flashing permission prompts")
      yield* compact(sessionID)
      yield* addUserMessage(sessionID, "Review policy", KiloPromptInjected.command("review", "quick"))
      yield* addAssistantToolTurn(sessionID, "Review findings")
      yield* addUserMessage(sessionID, "Handle simultaneous requests")
      yield* title.generate(sessionID, { source: "manual" })

      const prompt = JSON.stringify(requests[0]?.messages)
      expect(prompt).toContain("Fix flashing permission prompts")
      expect(prompt).toContain("Handle simultaneous requests")
      expect(prompt).not.toContain("Review policy")
      expect(prompt).not.toContain("Review findings")
    }),
  )

  it.effect("evaluates 3-turn eligibility against uncompacted history after compaction", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting", "OAuth refresh race after compaction"]
      const sessionID = Session.ID.make("ses_title_compacted")
      yield* insertSession(sessionID)

      const store = yield* SessionStore.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "hey")
      yield* title.generate(sessionID)
      yield* completeTurn(sessionID)
      expect((yield* store.get(sessionID))?.title).toBe("Greeting")

      yield* addUserMessage(sessionID, "can you help?")
      yield* completeTurn(sessionID)

      // Compact the session so store.context omits the first two user messages.
      yield* compact(sessionID)

      const refined = yield* waitForRename(sessionID, "OAuth refresh race after compaction")
      yield* addUserMessage(sessionID, "fix the OAuth refresh token race")
      yield* completeTurn(sessionID)

      expect(yield* Deferred.await(refined)).toBe("OAuth refresh race after compaction")
      expect((yield* store.get(sessionID))?.title).toBe("OAuth refresh race after compaction")
      expect(requests).toHaveLength(2)
    }),
  )

  it.effect("ignores child sessions and sessions owned by another location", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Should not run"]
      const kv = yield* KV.Service
      const store = yield* SessionStore.Service

      const parentID = Session.ID.make("ses_title_parent")
      const childID = Session.ID.make("ses_title_child")
      const foreignID = Session.ID.make("ses_title_foreign")
      yield* insertSession(parentID)
      yield* insertSession(childID, { title: "Child title", parentID })
      yield* insertSession(foreignID, { title: "Foreign title", directory: "/other" })

      yield* kv.set(`kilo:session-title:${childID}`, { status: "initial", title: "Child title" })
      yield* kv.set(`kilo:session-title:${foreignID}`, { status: "initial", title: "Foreign title" })

      for (const id of [childID, foreignID]) {
        yield* addUserMessage(id, "one")
        yield* addUserMessage(id, "two")
        yield* addUserMessage(id, "three")
        yield* completeTurn(id)
      }

      expect((yield* store.get(childID))?.title).toBe("Child title")
      expect((yield* store.get(foreignID))?.title).toBe("Foreign title")
      expect(requests).toHaveLength(0)
    }),
  )

  it.effect("cleans up KV state when a session is deleted", () =>
    Effect.gen(function* () {
      yield* enableTitleAgent
      replies = ["Greeting"]
      const sessionID = Session.ID.make("ses_title_delete")
      yield* insertSession(sessionID)

      const bus = yield* Bus.Service
      const kv = yield* KV.Service
      const title = yield* SessionTitle.Service

      yield* addUserMessage(sessionID, "hi")
      yield* title.generate(sessionID)
      expect(yield* kv.get(`kilo:session-title:${sessionID}`)).toEqual({
        status: "initial",
        title: "Greeting",
      })

      yield* bus.publish(SessionEvent.Deleted, { sessionID })
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      expect(yield* kv.get(`kilo:session-title:${sessionID}`)).toBeUndefined()
    }),
  )
})

const itGlobal = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node, KV.node, SessionProjector.node]), [
    SessionProjector.node.replace(KiloSessionTitle.cleanupNode(SessionProjector.node.mapLayer((value) => value))),
  ]),
)

describe("KiloSessionTitle.cleanupNode", () => {
  itGlobal.effect("cleans up KV state on session.deleted without any Location title subscriber", () =>
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      const kv = yield* KV.Service
      const sessionID = Session.ID.make("ses_title_orphan_delete")
      yield* insertSession(sessionID, { title: "Greeting" })
      yield* kv.set(`kilo:session-title:${sessionID}`, { status: "initial", title: "Greeting" })

      yield* bus.publish(SessionEvent.Deleted, { sessionID })
      expect(yield* kv.get(`kilo:session-title:${sessionID}`)).toBeUndefined()
    }),
  )
})
