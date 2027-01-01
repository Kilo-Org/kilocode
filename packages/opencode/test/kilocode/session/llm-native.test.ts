import { describe, expect, test } from "bun:test"
import { jsonSchema, tool, type Tool } from "ai"
import { Effect } from "effect"
import { ToolFailure } from "@opencode-ai/llm"
import { KiloToolSchema } from "@/kilocode/session/tool-schema"
import { validateNativeToolArguments } from "@/kilocode/session/llm/native-runtime"
import { LLMNativeRuntime } from "@/session/llm/native-runtime"

describe("kilocode.session.llm.native-runtime", () => {
  test("validates native tool arguments with the original schema before execute", async () => {
    let called = 0
    const validate = (value: unknown) => {
      const arg = (value as { arg?: unknown } | undefined)?.arg
      if (arg === "") return { success: true as const, value }
      return { success: false as const, error: new Error("arg must be an empty string") }
    }
    const execute = async () => {
      called += 1
      return { output: "ok" }
    }
    const original = tool({
      inputSchema: jsonSchema({ type: "object", properties: { arg: { type: "string", enum: [""] } } }, { validate }),
      execute,
    })
    const widened = KiloToolSchema.keepValidation(
      { type: "object", properties: { arg: { type: "string" } } },
      original.inputSchema,
    )
    const item: Tool = { description: "mcp", inputSchema: widened, execute }

    await expect(validateNativeToolArguments(item, { arg: "other" })).rejects.toThrow("empty string")
    await expect(validateNativeToolArguments(item, { arg: "" })).resolves.toEqual({ arg: "" })
    expect(called).toBe(0)
  })

  test("native runtime validates before execute and maps failures to ToolFailure", async () => {
    let called = 0
    const validate = (value: unknown) => {
      const arg = (value as { arg?: unknown } | undefined)?.arg
      if (arg === "") return { success: true as const, value }
      return { success: false as const, error: new Error("arg must be an empty string") }
    }
    const execute = async () => {
      called += 1
      return { output: "ok" }
    }
    const original = tool({
      inputSchema: jsonSchema({ type: "object", properties: { arg: { type: "string", enum: [""] } } }, { validate }),
      execute,
    })
    const widened = KiloToolSchema.keepValidation(
      { type: "object", properties: { arg: { type: "string" } } },
      original.inputSchema,
    )
    const wrapped = LLMNativeRuntime.nativeTools(
      { mcp: { description: "mcp", inputSchema: widened, execute } satisfies Tool },
      { messages: [], abort: new AbortController().signal },
    )

    const failure = await Effect.runPromise(
      Effect.flip(wrapped.mcp.execute({ arg: "other" }, { id: "call-1", name: "mcp" })),
    )
    expect(failure).toBeInstanceOf(ToolFailure)
    expect(failure.message).toContain("empty string")
    expect(called).toBe(0)

    await Effect.runPromise(wrapped.mcp.execute({ arg: "" }, { id: "call-2", name: "mcp" }))
    expect(called).toBe(1)
  })

  test("passes arguments through when the schema has no validator", async () => {
    const item: Tool = { description: "plain", inputSchema: jsonSchema({ type: "object" }) }
    const args = { value: 1 }
    expect(await validateNativeToolArguments(item, args)).toBe(args)
  })
})
