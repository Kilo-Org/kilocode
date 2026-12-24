import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { jsonSchema, type JSONSchema7, type Tool } from "ai"

function relax(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(relax)
  if (typeof node !== "object" || node === null) return node
  const out = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, relax(value)])) as Record<
    string,
    unknown
  >
  if (Array.isArray(out.enum) && (out.type === "integer" || out.type === "number")) {
    out.type = [out.type, "string"]
    out.enum = Array.from(new Set([...out.enum, ...out.enum.map(String)]))
  }
  return out
}

function compile(schema: JSONSchema7) {
  try {
    return new AjvJsonSchemaValidator().getValidator(relax(schema) as any)
  } catch {
    // Some MCP servers publish schemas Ajv cannot compile (for example an unresolved
    // $ref, duplicate $id or unsupported $schema). Keep the tool usable without local
    // validation instead of aborting session tool resolution.
    return undefined
  }
}

export function inputSchema(schema: JSONSchema7): Tool["inputSchema"] {
  const check = compile(schema)
  if (!check) return jsonSchema(schema)
  return jsonSchema(schema, {
    validate: (value) => {
      const result = check(value)
      if (result.valid) return { success: true as const, value: result.data }
      return { success: false as const, error: new Error(result.errorMessage) }
    },
  })
}
