import { describe, expect, test } from "bun:test"
import { generateText } from "ai"
import { createGoogleGenerativeAI } from "@ai-sdk/google"
import { createVertex } from "@ai-sdk/google-vertex"
import { ModelsDev } from "@opencode-ai/core/models-dev"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"

const neon = {
  reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh"] }],
} as unknown as ModelsDev.Model

function target(npm: "@ai-sdk/google" | "@ai-sdk/google-vertex") {
  return {
    id: "gemini-4-neon",
    providerID: npm === "@ai-sdk/google" ? "google" : "google-vertex",
    api: { id: "gemini-4-neon", npm, url: "" },
    capabilities: { reasoning: true },
    limit: { output: 64_000 },
  } as unknown as Provider.Model
}

function captureFetch() {
  const sent = Promise.withResolvers<any>()
  const fn = (async (_url: string, init: RequestInit) => {
    sent.resolve(JSON.parse(String(init.body)))
    return Response.json({
      candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
    })
  }) as unknown as typeof fetch
  return { sent: sent.promise, fetch: fn }
}

describe("Google xhigh thinkingLevel", () => {
  test("@ai-sdk/google accepts xhigh thinkingLevel for gemini-4-neon", async () => {
    const variants = ProviderTransform.reasoningVariants(neon, target("@ai-sdk/google"))
    expect(variants?.xhigh).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingLevel: "xhigh" },
    })

    const { sent, fetch } = captureFetch()
    const google = createGoogleGenerativeAI({ apiKey: "test", fetch })

    await generateText({
      model: google("gemini-4-neon"),
      prompt: "hi",
      providerOptions: { google: variants!.xhigh },
    })

    const body = await sent
    expect(body.generationConfig.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingLevel: "xhigh",
    })
  })

  test("@ai-sdk/google-vertex accepts xhigh thinkingLevel for gemini-4-neon", async () => {
    const variants = ProviderTransform.reasoningVariants(neon, target("@ai-sdk/google-vertex"))
    expect(variants?.xhigh).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingLevel: "xhigh" },
    })

    const { sent, fetch } = captureFetch()
    const vertex = createVertex({ apiKey: "test", fetch })

    await generateText({
      model: vertex("gemini-4-neon"),
      prompt: "hi",
      providerOptions: { vertex: variants!.xhigh },
    })

    const body = await sent
    expect(body.generationConfig.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingLevel: "xhigh",
    })
  })

  test("@ai-sdk/google patch omits empty model entries after filtering empty parts", async () => {
    const { sent, fetch } = captureFetch()
    const google = createGoogleGenerativeAI({ apiKey: "test", fetch })

    await generateText({
      model: google("gemini-4-neon"),
      messages: [
        { role: "user", content: "first" },
        { role: "assistant", content: [{ type: "text", text: "" }] },
        { role: "user", content: "second" },
      ],
    })

    const body = await sent
    expect(
      body.contents.some((c: { role: string; parts: unknown[] }) => c.role === "model" && c.parts.length === 0),
    ).toBe(false)
  })
})
