import { expect, test } from "bun:test"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import type { Provider } from "../../src/provider/provider"

const sessionID = SessionID.make("ses_reasoning_switch")
const providerID = ProviderV2.ID.make("test")
const model: Provider.Model = {
  id: ModelV2.ID.make("test-model"),
  providerID,
  api: { id: "test-model", url: "https://example.com", npm: "@ai-sdk/openai" },
  capabilities: { reasoning: true, input: { text: true }, output: { text: true } },
} as Provider.Model

const base = (messageID: string, id: string) => ({
  id: PartID.make(id),
  sessionID,
  messageID: MessageID.make(messageID),
})

test("drops another model's reasoning when the next model reasons itself", async () => {
  const userID = MessageID.make("msg_user")
  const assistantID = MessageID.make("msg_assistant")
  const input: SessionV1.WithParts[] = [
    {
      info: {
        id: userID,
        sessionID,
        role: "user",
        time: { created: 0 },
        agent: "user",
        model: { providerID, modelID: model.id },
        tools: {},
        mode: "",
      } as SessionV1.User,
      parts: [{ ...base(userID, "prt_user"), type: "text", text: "hi" }],
    },
    {
      info: {
        id: assistantID,
        sessionID,
        role: "assistant",
        parentID: userID,
        time: { created: 0 },
        modelID: "other",
        providerID: "other",
        mode: "",
        agent: "build",
        path: { cwd: "/", root: "/" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      } as unknown as SessionV1.Assistant,
      parts: [
        { ...base(assistantID, "prt_reasoning"), type: "reasoning", text: "thinking", time: { start: 0 } },
        { ...base(assistantID, "prt_text"), type: "text", text: "done" },
      ] as SessionV1.Part[],
    },
  ]

  expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
  ])
})
