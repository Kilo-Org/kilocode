import { describe, expect, test } from "bun:test"
import { asSchema } from "ai"
import { McpCatalog } from "@/mcp/catalog"
import { KiloToolSchema } from "@/kilocode/session/tool-schema"

const options = { toolCallId: "call_mcp", abortSignal: new AbortController().signal } as any

function clientReturning(result: unknown) {
  return {
    callTool: async () => result,
  } as any
}

function mcpTool(inputSchema: Record<string, unknown>) {
  return {
    name: "tool",
    description: "Tool",
    inputSchema: { type: "object", properties: {}, additionalProperties: false, ...inputSchema },
  } as any
}

describe("McpCatalog.convertTool input validation", () => {
  test("keeps local validation after widening the schema of an MCP tool", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({
        properties: { arg: { type: "string", enum: [""] } },
        required: ["arg"],
      }),
      clientReturning({ content: [] }),
    )

    const widened = KiloToolSchema.keepValidation(
      { type: "object", properties: { arg: { type: "string" } } },
      converted.inputSchema,
    )
    const schema = asSchema(widened)

    expect((await schema.validate?.({ arg: "" }))?.success).toBe(true)
    expect((await schema.validate?.({ arg: "other" }))?.success).toBe(false)
  })

  test("accepts string forms of numeric enums lowered for Gemini", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({
        properties: { level: { type: "integer", enum: [1, 2] } },
        required: ["level"],
      }),
      clientReturning({ content: [] }),
    )

    const widened = KiloToolSchema.keepValidation(
      { type: "object", properties: { level: { type: "string", enum: ["1", "2"] } } },
      converted.inputSchema,
    )
    const schema = asSchema(widened)

    expect((await schema.validate?.({ level: "1" }))?.success).toBe(true)
    expect((await schema.validate?.({ level: 1 }))?.success).toBe(true)
    expect((await schema.validate?.({ level: "3" }))?.success).toBe(false)
  })

  test("keeps an MCP tool usable when its schema cannot be compiled", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({ properties: { arg: { type: "string", pattern: "[" } } }),
      clientReturning({ content: [] }),
    )

    await expect(converted.execute?.({}, options)).resolves.toMatchObject({ content: [] })
  })
})
