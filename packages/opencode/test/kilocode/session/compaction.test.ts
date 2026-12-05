// Regression for https://github.com/Kilo-Org/kilocode/issues/15605.

import { describe, expect, test } from "bun:test"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { KiloSessionCompaction } from "@/kilocode/session/compaction"
import { KiloSessionPrompt } from "@/kilocode/session/prompt"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import type { Provider } from "@/provider/provider"

const sessionID = SessionID.make("ses_e785a0f0cffekmhc01EOj9Di4q")
const providerID = ProviderV2.ID.make("test")
const modelID = ModelV2.ID.make("test")
const tailID = "msg_187f8b40e001S9mvsP33IcPhkI"
const markerID = "msg_188181076001nj2gJkFSyHpmyu"
const summaryID = "msg_1881810980014QGeUHJi99DBE7"

const model = {
  id: modelID,
  providerID,
  api: { id: "test", url: "https://example.com", npm: "@ai-sdk/openai" },
} as Provider.Model

function user(id: string, text: string, created: number, tail?: string): MessageV2.WithParts {
  const messageID = MessageID.make(id)
  const parts: MessageV2.Part[] = tail
    ? [
        {
          id: PartID.make("prt_compact_" + id),
          sessionID,
          messageID,
          type: "compaction",
          auto: false,
          tail_start_id: MessageID.make(tail),
        },
      ]
    : [
        {
          id: PartID.make("prt_text_" + id),
          sessionID,
          messageID,
          type: "text",
          text,
        },
      ]
  return {
    info: {
      id: messageID,
      sessionID,
      role: "user",
      time: { created },
      agent: "build",
      model: { providerID, modelID },
      tools: {},
    } as MessageV2.User,
    parts,
  }
}

function assistant(
  id: string,
  parentID: string,
  text: string,
  created: number,
  opts?: { summary?: boolean; finish?: string },
): MessageV2.WithParts {
  const messageID = MessageID.make(id)
  const parts: MessageV2.Part[] = [
    { id: PartID.make("prt_step_" + id), sessionID, messageID, type: "step-start" },
    {
      id: PartID.make("prt_reason_" + id),
      sessionID,
      messageID,
      type: "reasoning",
      text: "notes",
      time: { start: created },
    },
    {
      id: PartID.make("prt_body_" + id),
      sessionID,
      messageID,
      type: "text",
      text,
    },
  ]
  return {
    info: {
      id: messageID,
      sessionID,
      role: "assistant",
      time: { created, ...(opts?.finish ? {} : { completed: created + 1 }) },
      parentID: MessageID.make(parentID),
      modelID,
      providerID,
      mode: "compaction",
      agent: "compaction",
      path: { cwd: "/", root: "/" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      summary: opts?.summary,
      finish: opts?.finish,
    } as MessageV2.Assistant,
    parts,
  }
}

// Oldest first, matching Session.messages. filterCompacted walks newest first, like MessageV2.stream.
function shape(finish?: string): MessageV2.WithParts[] {
  return [
    user("msg_pre", "PRE_TAIL_FACT alpha", 1),
    assistant("msg_pre_reply", "msg_pre", "pre reply", 2, { finish: "stop" }),
    user(tailID, "TAIL_FACT gamma", 3),
    assistant("msg_tail_reply", tailID, "tail reply", 4, { finish: "stop" }),
    user(markerID, "", 5, tailID),
    assistant(summaryID, markerID, "SUMMARY_BODY migration notes", 6, { summary: true, finish }),
    user("msg_next", "NEXT_QUESTION what changed", 7),
  ]
}

async function payload(finish?: string) {
  const chronological = shape(finish)
  const filtered = MessageV2.filterCompacted([...chronological].reverse())
  const trimmed = KiloSessionPrompt.trimBeforeLastSummary(filtered)
  return JSON.stringify(await MessageV2.toModelMessages(trimmed, model))
}

describe("compaction summary injection (#15605)", () => {
  test("a finished summary is in the next payload and replaces the pre-tail", async () => {
    const body = await payload("stop")
    expect(body).toContain("SUMMARY_BODY")
    expect(body).toContain("TAIL_FACT")
    expect(body).toContain("NEXT_QUESTION")
    expect(body).toContain("What did we do so far?")
    expect(body).not.toContain("PRE_TAIL_FACT")
  })

  test("a stored summary with no finish does not drop the pre-tail", async () => {
    const body = await payload(undefined)
    expect(body).toContain("SUMMARY_BODY")
    expect(body).toContain("PRE_TAIL_FACT")
    expect(body).toContain("TAIL_FACT")
    expect(body).toContain("NEXT_QUESTION")
  })
})

function bare(finish?: string, error?: MessageV2.Assistant["error"]): MessageV2.Assistant {
  return {
    role: "assistant",
    summary: true,
    finish,
    error,
    time: { created: 1 },
  } as MessageV2.Assistant
}

describe("KiloSessionCompaction.seal", () => {
  test("assigns unknown when the summary text was kept but step-finish never arrived", () => {
    const message = bare()
    const result = KiloSessionCompaction.seal(message, "continue")
    expect(result).toEqual({ fallback: "continue", changed: true, failed: false })
    expect(message.finish).toBe("unknown")
    expect(message.error).toBeUndefined()
    expect(message.time.completed).toEqual(expect.any(Number))
  })

  test("leaves a summary that already has finish untouched", () => {
    const message = bare("stop")
    const result = KiloSessionCompaction.seal(message, "continue")
    expect(result.changed).toBe(false)
    expect(result.failed).toBe(false)
    expect(message.finish).toBe("stop")
    expect(message.time.completed).toBeUndefined()
  })

  test("fails loudly when the summary was stored without finish and without success", () => {
    const message = bare()
    const result = KiloSessionCompaction.seal(message, "stop")
    expect(result.fallback).toBe("stop")
    expect(result.changed).toBe(true)
    expect(result.failed).toBe(true)
    expect(message.finish).toBe("error")
    expect(message.error?.name).toBe("APIError")
  })

  test("fills finish on an existing error without replacing it", () => {
    const error = new MessageV2.APIError({ message: "boom", isRetryable: false }).toObject()
    const message = bare(undefined, error)
    const result = KiloSessionCompaction.seal(message, "stop")
    expect(result.failed).toBe(false)
    expect(result.fallback).toBe("stop")
    expect(message.finish).toBe("error")
    expect(message.error).toBe(error)
  })
})
