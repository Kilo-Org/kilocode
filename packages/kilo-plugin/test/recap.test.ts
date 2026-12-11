import { describe, expect, test } from "bun:test"
import { Bus } from "@opencode/core/bus"
import { Command } from "@opencode/core/command"
import { Config } from "@opencode/core/config"
import { Generate } from "@opencode/core/generate"
import { KV } from "@opencode/core/kv"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost, storage } from "@opencode/core/plugin/host"
import { Rpc } from "@opencode/core/rpc"
import { SessionEvent } from "@opencode/core/session/event"
import { Agent } from "@opencode/schema/agent"
import { Document } from "@opencode/schema/config"
import { Model } from "@opencode/schema/model"
import { Money } from "@opencode/schema/money"
import { Project } from "@opencode/schema/project"
import { Provider } from "@opencode/schema/provider"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { DateTime, Effect, Fiber } from "effect"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { KiloRecap } from "../src/recap"
import { RecapGenerate } from "../src/recap/generate"

const now = DateTime.nowUnsafe()

function userMessage(id: string, text: string): SessionMessage.Info {
  return SessionMessage.User.make({
    id: SessionMessage.ID.make(id),
    type: "user",
    text,
    time: { created: now },
  })
}

function assistantMessage(id: string, text: string): SessionMessage.Info {
  return SessionMessage.Assistant.make({
    id: SessionMessage.ID.make(id),
    type: "assistant",
    agent: Agent.ID.make("code"),
    model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("test-model") }),
    content: [{ type: "text", text }],
    time: { created: now },
  })
}

function makeSessionInfo(
  id: Session.ID,
  options: { idleOffsetMs?: number; parentID?: Session.ID } = {},
): Session.Info {
  const idleMs = Date.now() - (options.idleOffsetMs ?? 0)
  return Session.Info.make({
    id,
    projectID: Project.ID.make("global"),
    ...(options.parentID ? { parentID: options.parentID } : {}),
    cost: Money.USD.make(0),
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    outcome: "succeeded",
    time: {
      created: now,
      updated: now,
      idle: DateTime.makeUnsafe(idleMs),
    },
    location: { directory: AbsolutePath.make("/tmp/recap-test") },
  })
}

describe("RecapGenerate helpers", () => {
  test("resolves defaults, config overrides, and env overrides", () => {
    expect(RecapGenerate.resolveSettings({}, {})).toEqual({
      enabled: true,
      source: "default",
      awayMs: RecapGenerate.DEFAULT_AWAY_MS,
      minTurns: RecapGenerate.DEFAULT_MIN_TURNS,
    })
    const config = { enabled: false, away_minutes: 5, min_turns: 2, source: AbsolutePath.make("/project/kilo2.json") }
    expect(RecapGenerate.resolveSettings(config, { KILO_SESSION_RECAP: "invalid" })).toEqual({
      enabled: false,
      source: config.source,
      awayMs: 300_000,
      minTurns: 2,
    })
    expect(RecapGenerate.resolveSettings({ enabled: true }, { KILO_SESSION_RECAP: "0" })).toMatchObject({ enabled: false, source: "environment" })
    expect(RecapGenerate.resolveSettings(config, { KILO_SESSION_RECAP: " True " })).toMatchObject({ enabled: true, source: "environment" })
  })

  test("strips reasoning and labels and returns one complete sentence", () => {
    const recap = "Token refresh in auth.ts now works; retry tests come next."
    expect(RecapGenerate.clean(`<think>internal</think>\nRecap:   ${recap}\nMore detail.`)).toBe(recap)
    expect(RecapGenerate.clean("Summary:   ")).toBeNull()
    expect(RecapGenerate.clean("检查已完成。接下来运行测试。")).toBe("检查已完成。")
  })

  test("keeps a fitting opening sentence without clipping an overlong one", () => {
    const atLimit = `${"x".repeat(RecapGenerate.MAX_CHARS - 1)}.`
    expect(RecapGenerate.clean(`${atLimit} More detail.`)).toBe(atLimit)
    expect(RecapGenerate.clean(`x${atLimit}`)).toBeNull()
  })

  test("omits unfinished output and keeps a complete sentence before an ellipsized tail", () => {
    for (const ending of ["", "…", "..."]) {
      expect(RecapGenerate.clean(`Token refresh still needs${ending}`)).toBeNull()
      expect(RecapGenerate.clean(`Token refresh works. Retry tests still need${ending}`)).toBe("Token refresh works.")
    }
  })

  test("counts only real user turns and computes cursor from latest user/assistant message", () => {
    const messages: SessionMessage.Info[] = [
      userMessage("msg_1", "first"),
      assistantMessage("msg_2", "ok"),
      SessionMessage.Synthetic.make({
        id: SessionMessage.ID.make("msg_syn"),
        type: "synthetic",
        text: "internal note",
        time: { created: now },
      }),
      userMessage("msg_3", "second"),
      SessionMessage.Idle.make({
        id: SessionMessage.ID.make("msg_idle"),
        type: "idle",
        outcome: "succeeded",
        time: { created: now },
      }),
    ]
    expect(RecapGenerate.turnCount(messages)).toBe(2)
    expect(RecapGenerate.cursor(messages)).toBe("msg_3")
  })

  test("a session without an assistant reply or compaction has nothing to recap", () => {
    expect(RecapGenerate.hasConversation([])).toBe(false)
    expect(RecapGenerate.hasConversation([userMessage("msg_1", "hi")])).toBe(false)
    expect(RecapGenerate.hasConversation([userMessage("msg_2", "hi"), assistantMessage("msg_3", "ok")])).toBe(true)
  })

  test("handles compacted long sessions with summary anchor and satisfies history depth", () => {
    const compacted = SessionMessage.CompactionCompleted.make({
      id: SessionMessage.ID.make("msg_cmp"),
      type: "compaction",
      status: "completed",
      reason: "auto",
      summary: "Refactored billing pipeline to idempotent webhooks; Stripe signature verification still pending.",
      time: { created: now },
    })
    const messages: SessionMessage.Info[] = [
      compacted,
      userMessage("msg_u1", "Now implement the Stripe signature check."),
      assistantMessage("msg_a1", "Added HMAC verifier; next step is writing webhook replay tests."),
    ]
    expect(RecapGenerate.turnCount(messages)).toBe(1)
    expect(RecapGenerate.hasEnoughHistory(messages, 3)).toBe(true)
    expect(RecapGenerate.cursor([compacted])).toBe("msg_cmp")

    const transcript = RecapGenerate.renderTranscript(messages)
    expect(transcript).toContain("Earlier session summary (compacted): Refactored billing pipeline")
    expect(transcript).toContain("Added HMAC verifier; next step is writing webhook replay tests.")
  })

  test("bounds very long tool-heavy sessions while preserving original task, pivots, and latest turn", () => {
    const giant = "x".repeat(50_000)
    const messages: SessionMessage.Info[] = [
      userMessage("msg_u0", "Migrate session storage from Redis to SQLite WAL"),
      userMessage("msg_u1", "Keep read replicas working while migrating"),
    ]
    for (let index = 0; index < 45; index++) {
      messages.push(
        SessionMessage.Assistant.make({
          id: SessionMessage.ID.make(`msg_tool_${index}`),
          type: "assistant",
          agent: Agent.ID.make("code"),
          model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("test-model") }),
          content: [
            { type: "text", text: `Step ${index}: ${"detail ".repeat(400)} end-${index}` },
            {
              type: "tool",
              id: `call_${index}`,
              name: "write",
              state: {
                status: "completed",
                input: { path: `src/file-${index}.ts`, content: giant },
                content: [{ type: "text", text: giant }],
              },
              time: { created: now },
            },
          ],
          time: { created: now },
        }),
      )
    }
    messages.push(assistantMessage("msg_final", "Migration code complete; next step is running integration tests."))

    const transcript = RecapGenerate.renderTranscript(messages)
    expect(transcript.length).toBeLessThanOrEqual(RecapGenerate.MAX_TRANSCRIPT_CHARS)
    expect(transcript).toContain("Original user request: Migrate session storage from Redis to SQLite WAL")
    expect(transcript).toContain("Earlier user update: Keep read replicas working while migrating")
    expect(transcript).toContain("Migration code complete; next step is running integration tests.")
    expect(transcript).not.toContain("x".repeat(500))
  })
})

const it = testEffect(PluginTestLayer)

it.live("enforces guards, deduplicates by cursor, handles dismiss, /recap command, and clears on execution start", () =>
  Effect.gen(function* () {
    const plugin = yield* Plugin.Service
    const baseHost = yield* PluginHost.make(plugin, "recap-test")
    const rpc = yield* Rpc.Service
    const bus = yield* Bus.Service
    const commands = yield* Command.Service

    const sessionID = Session.ID.make("ses_recap_main")
    const childID = Session.ID.make("ses_recap_child")
    let currentMessages: SessionMessage.Info[] = [
      userMessage("msg_u1", "Investigate login timeout"),
      assistantMessage("msg_a1", "Checked auth middleware"),
      userMessage("msg_u2", "Trace token refresh"),
      assistantMessage("msg_a2", "Found race on concurrent refresh"),
      userMessage("msg_u3", "Draft fix plan"),
      assistantMessage("msg_a3", "Proposed single-flight lock; ready to implement"),
    ]
    let currentIdleOffsetMs = 10_000
    const prompts: string[] = []

    const host = {
      ...baseHost,
      session: {
        ...baseHost.session,
        get: (input: { sessionID: Session.ID }) =>
          Effect.succeed(
            input.sessionID === childID
              ? makeSessionInfo(childID, { idleOffsetMs: 3 * 60 * 60_000, parentID: sessionID })
              : makeSessionInfo(sessionID, { idleOffsetMs: currentIdleOffsetMs }),
          ),
        context: () => Effect.succeed(currentMessages),
      },
      permission: {
        ...baseHost.permission,
        list: () => Effect.succeed([]),
      },
    }

    let textDelayMs = 0
    const fakeGenerate = {
      text: (input: Generate.TextInput) =>
        Effect.gen(function* () {
          if (input.generation?.temperature !== undefined) return yield* Effect.fail("Unsupported parameter: temperature")
          if (textDelayMs > 0) yield* Effect.sleep(`${textDelayMs} millis`)
          prompts.push(input.prompt)
          return `Login refresh attempt ${prompts.length} exposed a race that needs a single-flight lock.`
        }),
      image: () => Effect.die(new Error("unused")),
      decisions: () => Effect.die(new Error("unused")),
    } as unknown as Generate.Interface

    yield* KiloRecap.Plugin.effect(host).pipe(Effect.provideService(Generate.Service, fakeGenerate))

    const kv = yield* KV.Service
    const store = storage(kv, "recap-test")
    const lastSeen = (ms: number) => store.set(`seen:${sessionID}`, Date.now() - ms)
    const away = 31 * 60_000

    // Subagent session is skipped, even when its idle time alone would pass the away threshold.
    expect(yield* rpc.call("kilocode.recap", "check", { sessionID: childID })).toBeNull()
    expect(prompts).toHaveLength(0)

    // A session viewed recently is skipped, and the check marks it seen again.
    yield* lastSeen(60_000)
    expect(yield* rpc.call("kilocode.recap", "check", { sessionID })).toBeNull()
    expect(prompts).toHaveLength(0)
    expect(Date.now() - Number(yield* store.get(`seen:${sessionID}`))).toBeLessThan(5_000)

    // Last seen longer ago than the threshold triggers generation once and caches by cursorMessageID.
    yield* lastSeen(away)
    const first = (yield* rpc.call("kilocode.recap", "check", { sessionID })) as {
      status: string
      text?: string
      cursorMessageID?: string
      source?: string
    }
    expect(first).toMatchObject({
      status: "ready",
      text: "Login refresh attempt 1 exposed a race that needs a single-flight lock.",
      cursorMessageID: "msg_a3",
      source: "auto",
    })
    expect(prompts).toHaveLength(1)

    // The check marked the session seen, so checking again right away shows nothing.
    expect(yield* rpc.call("kilocode.recap", "check", { sessionID })).toBeNull()

    // Second away check at the same cursor reuses the stored recap with no extra model call.
    yield* lastSeen(away)
    const cached = yield* rpc.call("kilocode.recap", "check", { sessionID })
    expect(cached).toEqual(first)
    expect(prompts).toHaveLength(1)

    // Reporting the session as seen keeps the next check quiet.
    yield* lastSeen(away)
    expect(yield* rpc.call("kilocode.recap", "seen", { sessionID })).toEqual({})
    expect(yield* rpc.call("kilocode.recap", "check", { sessionID })).toBeNull()

    const config = yield* Config.Test
    const disabled = new Document({ type: "document", info: KiloConfigPolicy.Info.make({ session_recap: false }) })
    yield* config.setEntries([disabled])
    expect(yield* rpc.call("kilocode.recap", "settings", {})).toEqual({ enabled: false, source: "managed" })
    expect(yield* rpc.call("kilocode.recap", "get", { sessionID })).toBeNull()
    yield* config.setEntries([])
    expect(yield* rpc.call("kilocode.recap", "get", { sessionID })).toEqual(first)
    expect(prompts).toHaveLength(1)

    // Dismiss hides it and prevents auto re-trigger at the same cursor.
    yield* rpc.call("kilocode.recap", "dismiss", { sessionID })
    expect(yield* rpc.call("kilocode.recap", "get", { sessionID })).toBeNull()
    yield* lastSeen(away)
    expect(yield* rpc.call("kilocode.recap", "check", { sessionID })).toBeNull()
    expect(prompts).toHaveLength(1)

    // Manual `/recap` command regenerates even after dismiss.
    yield* config.setEntries([disabled])
    const registered = yield* commands.get("recap")
    expect(registered?.name).toBe("recap")
    yield* commands.execute({
      name: "recap",
      invocation: {
        sessionID,
        prompt: { text: "", files: [] },
        delivery: "steer",
      },
    })
    expect(prompts).toHaveLength(2)
    const manual = (yield* rpc.call("kilocode.recap", "get", { sessionID })) as {
      status: string
      text?: string
      source?: string
    }
    expect(manual).toMatchObject({
      status: "ready",
      text: "Login refresh attempt 2 exposed a race that needs a single-flight lock.",
      source: "manual",
    })
    yield* config.setEntries([])

    // Starting the next execution clears the visible recap automatically.
    yield* bus.publish(SessionEvent.Execution.Started, { sessionID })
    yield* Effect.sleep("50 millis")
    expect(yield* rpc.call("kilocode.recap", "get", { sessionID })).toBeNull()

    // Starting an execution while a recap is still generating clears the generating state too, so clients that saw
    // the generating event stop showing the spinner instead of waiting for a generation that was interrupted.
    currentMessages = [
      ...currentMessages,
      userMessage("msg_u5", "Start over with the lock implementation"),
      assistantMessage("msg_a5", "Ready to implement"),
    ]
    textDelayMs = 500
    yield* lastSeen(away)
    const pending = yield* rpc.call("kilocode.recap", "check", { sessionID }).pipe(Effect.forkScoped)
    yield* Effect.sleep("100 millis")
    yield* bus.publish(SessionEvent.Execution.Started, { sessionID })
    yield* Effect.sleep("150 millis")
    expect(yield* rpc.call("kilocode.recap", "get", { sessionID })).toBeNull()
    expect(yield* Fiber.join(pending)).toBeNull()
    textDelayMs = 0
    expect(prompts).toHaveLength(2)

    // A session never seen falls back to its idle time (e.g. one last opened before seen tracking existed).
    currentMessages = [
      ...currentMessages,
      userMessage("msg_u4", "Implement the lock"),
      assistantMessage("msg_a4", "Added lock in auth.ts; tests still need to run"),
    ]
    yield* store.remove(`seen:${sessionID}`)
    currentIdleOffsetMs = 240_000
    expect(yield* rpc.call("kilocode.recap", "check", { sessionID })).toBeNull()
    yield* store.remove(`seen:${sessionID}`)
    currentIdleOffsetMs = away
    const reopened = (yield* rpc.call("kilocode.recap", "check", { sessionID })) as {
      status: string
      cursorMessageID?: string
    }
    expect(reopened).toMatchObject({ status: "ready", cursorMessageID: "msg_a4" })
    expect(prompts).toHaveLength(3)

    // A recap an earlier generator budget clipped is hidden and regenerated at the same cursor, not kept silent.
    yield* store.set(`recap:${sessionID}`, {
      sessionID,
      status: "ready",
      text: "Login refresh needs a single-flight lock…",
      cursorMessageID: "msg_a4",
      source: "auto",
      updatedAt: Date.now(),
    })
    expect(yield* rpc.call("kilocode.recap", "get", { sessionID })).toBeNull()
    yield* lastSeen(away)
    const replaced = (yield* rpc.call("kilocode.recap", "check", { sessionID })) as {
      status: string
      text?: string
      cursorMessageID?: string
    }
    expect(replaced).toMatchObject({
      status: "ready",
      text: "Login refresh attempt 4 exposed a race that needs a single-flight lock.",
      cursorMessageID: "msg_a4",
    })
    expect(prompts).toHaveLength(4)

    // Deleting the session removes its last-seen record with the recap.
    yield* lastSeen(0)
    yield* bus.publish(SessionEvent.Deleted, { sessionID })
    yield* Effect.sleep("50 millis")
    expect(yield* store.get(`seen:${sessionID}`)).toBeUndefined()
    expect(yield* store.get(`recap:${sessionID}`)).toBeUndefined()
  }),
)
