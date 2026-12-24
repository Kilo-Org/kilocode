import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { jsonSchema, type JSONSchema7, type Tool } from "ai"

const DATA_KEYWORDS = new Set(["const", "enum", "default", "examples"])
const SCHEMA_MAP_KEYWORDS = new Set(["properties", "patternProperties", "definitions", "$defs", "dependentSchemas"])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function relax(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(relax)
  if (!isRecord(node)) return node
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (DATA_KEYWORDS.has(key)) {
      out[key] = value
    } else if (SCHEMA_MAP_KEYWORDS.has(key) && isRecord(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, relax(schema)]))
    } else {
      out[key] = relax(value)
    }
  }
  const type = out.type
  const numeric =
    type === "integer" ||
    type === "number" ||
    (Array.isArray(type) && type.some((entry) => entry === "integer" || entry === "number"))
  if (numeric && Array.isArray(out.enum)) {
    out.type = Array.isArray(type) ? Array.from(new Set([...type, "string"])) : [type, "string"]
    const strings = out.enum.filter((entry): entry is number => typeof entry === "number").map(String)
    out.enum = Array.from(new Set([...out.enum, ...strings]))
  }
  return out
}

function compile(schema: JSONSchema7) {
  try {
    const validator = new AjvJsonSchemaValidator()
    const original = validator.getValidator(schema as any)
    const relaxed = validator.getValidator(relax(schema) as any)
    return (value: unknown) => {
      const result = original(value)
      return result.valid ? result : relaxed(value)
    }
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
