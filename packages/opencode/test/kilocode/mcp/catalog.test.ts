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

  test("accepts string forms of nullable numeric enums", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({
        properties: { level: { type: ["integer", "null"], enum: [1, 2] } },
        required: ["level"],
      }),
      clientReturning({ content: [] }),
    )

    const schema = asSchema(converted.inputSchema as any)

    expect((await schema.validate?.({ level: "1" }))?.success).toBe(true)
    expect((await schema.validate?.({ level: 1 }))?.success).toBe(true)
    expect((await schema.validate?.({ level: "3" }))?.success).toBe(false)
  })

  test("keeps oneOf branches exclusive for values valid under the original schema", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({
        properties: { value: { oneOf: [{ type: "integer", enum: [1] }, { type: "string" }] } },
        required: ["value"],
      }),
      clientReturning({ content: [] }),
    )

    const schema = asSchema(converted.inputSchema as any)

    expect((await schema.validate?.({ value: "1" }))?.success).toBe(true)
    expect((await schema.validate?.({ value: 1 }))?.success).toBe(true)
  })

  test("leaves literal JSON values untouched while traversing the schema", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({
        properties: { payload: { const: { type: "integer", enum: [1, 2] } } },
        required: ["payload"],
      }),
      clientReturning({ content: [] }),
    )

    const schema = asSchema(converted.inputSchema as any)

    expect((await schema.validate?.({ payload: { type: "integer", enum: [1, 2] } }))?.success).toBe(true)
    expect((await schema.validate?.({ payload: { type: "integer", enum: [1, 2], extra: true } }))?.success).toBe(false)
  })

  test("compiles $id schema variants without collisions", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({
        $id: "https://example.com/mcp/tool.json",
        properties: { level: { type: "integer", enum: [1, 2] } },
        required: ["level"],
      }),
      clientReturning({ content: [] }),
    )

    const schema = asSchema(converted.inputSchema as any)

    expect((await schema.validate?.({ level: 1 }))?.success).toBe(true)
    expect((await schema.validate?.({ level: "1" }))?.success).toBe(true)
    expect((await schema.validate?.({ level: "3" }))?.success).toBe(false)
  })

  test("relaxes dependency schemas whose names match data keywords", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({
        properties: { default: { type: "string" }, level: {} },
        dependencies: { default: { properties: { level: { type: "integer", enum: [1, 2] } } } },
      }),
      clientReturning({ content: [] }),
    )

    const schema = asSchema(converted.inputSchema as any)

    expect((await schema.validate?.({ default: "x", level: "1" }))?.success).toBe(true)
    expect((await schema.validate?.({ default: "x", level: "3" }))?.success).toBe(false)
  })

  test("keeps an MCP tool usable when its schema cannot be compiled", async () => {
    const converted = McpCatalog.convertTool(
      mcpTool({ properties: { arg: { type: "string", pattern: "[" } } }),
      clientReturning({ content: [] }),
    )

    await expect(converted.execute?.({}, options)).resolves.toMatchObject({ content: [] })
  })

  test("validates root anyOf arguments against the original MCP schema", async () => {
    const converted = McpCatalog.convertTool(
      {
        name: "tool",
        description: "Tool",
        inputSchema: {
          anyOf: [{ type: "object", properties: { a: { type: "string" } }, required: ["a"] }],
        },
      } as any,
      clientReturning({ content: [] }),
    )

    const schema = asSchema(converted.inputSchema as any)

    expect((await schema.validate?.({ a: "x" }))?.success).toBe(true)
    expect((await schema.validate?.({ a: 1 }))?.success).toBe(false)
  })

  test("reuses the compiled validator for an unchanged tool schema", async () => {
    const definition = mcpTool({ properties: { level: { type: "integer", enum: [1, 2] } } })
    const first = McpCatalog.convertTool(definition, clientReturning({ content: [] }))
    const second = McpCatalog.convertTool(definition, clientReturning({ content: [] }))

    expect(second.inputSchema).toBe(first.inputSchema)
  })
})
