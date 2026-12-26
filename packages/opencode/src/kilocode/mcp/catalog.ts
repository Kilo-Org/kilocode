import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { jsonSchema, type JSONSchema7, type Tool } from "ai"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "kilocode.mcp.catalog" })

const DATA_KEYWORDS = new Set(["const", "enum", "default", "examples"])
const SCHEMA_MAP_KEYWORDS = new Set([
  "properties",
  "patternProperties",
  "definitions",
  "$defs",
  "dependentSchemas",
  "dependencies",
])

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
  let original: ReturnType<AjvJsonSchemaValidator["getValidator"]>
  try {
    original = new AjvJsonSchemaValidator().getValidator(schema as any)
  } catch (err) {
    // Some MCP servers publish schemas Ajv cannot compile (for example an unresolved
    // $ref, duplicate $id or unsupported $schema). Keep the tool usable without local
    // validation instead of aborting session tool resolution.
    log.error("failed to compile MCP tool schema; skipping local validation", { err })
    return undefined
  }
  let relaxed: ReturnType<AjvJsonSchemaValidator["getValidator"]> | undefined
  try {
    // Compile the variant on a separate instance so schemas with a top-level $id
    // do not collide with the original registration in Ajv's used-schema set.
    relaxed = new AjvJsonSchemaValidator().getValidator(relax(schema) as any)
  } catch (err) {
    // Keep the original validator when only the widened variant fails to compile.
    log.error("failed to compile relaxed MCP tool schema; keeping the original validator", { err })
  }
  return (value: unknown) => {
    const result = original(value)
    return result.valid || !relaxed ? result : relaxed(value)
  }
}

const cached = new WeakMap<object, Tool["inputSchema"]>()

export function inputSchema(
  schema: JSONSchema7,
  cacheKey?: object,
  validationSchema: JSONSchema7 = schema,
): Tool["inputSchema"] {
  if (cacheKey) {
    const existing = cached.get(cacheKey)
    if (existing) return existing
  }
  const check = compile(validationSchema)
  const compiled: Tool["inputSchema"] = check
    ? jsonSchema(schema, {
        validate: (value) => {
          const result = check(value)
          if (result.valid) return { success: true as const, value: result.data }
          return { success: false as const, error: new Error(result.errorMessage) }
        },
      })
    : jsonSchema(schema)
  if (cacheKey) cached.set(cacheKey, compiled)
  return compiled
}
