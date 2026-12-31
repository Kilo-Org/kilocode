import { dirname } from "node:path"
import { randomUUID } from "node:crypto"
import type { ManagedPolicyContext } from "../context"
import { resolveManagedPolicyContext } from "../context"
import type { ModelStep } from "../types"
import { v2ArgumentAliases, v2ToolNames } from "../v2-compat"
import type { FixtureState } from "./state"

const sseHeaders = { "content-type": "text/event-stream", "cache-control": "no-cache" }

export type ManagedPolicyModel = {
  id: string
  name: string
  context_length: number
  max_completion_tokens: number
  supported_parameters: string[]
  pricing: { prompt: string; completion: string }
  isFree: boolean
  architecture?: { input_modalities?: string[]; output_modalities?: string[] }
  opencode?: { family: string }
}

const managedPolicyModels: ManagedPolicyModel[] = [
  {
    id: "kilo-auto/free",
    name: "Managed Policy Model",
    context_length: 100_000,
    max_completion_tokens: 10_000,
    supported_parameters: ["tools"],
    pricing: { prompt: "0.001", completion: "0.002" },
    isFree: false,
  },
  {
    id: "gpt-5-codex",
    name: "Managed Policy Patch Model",
    context_length: 100_000,
    max_completion_tokens: 10_000,
    supported_parameters: ["tools"],
    pricing: { prompt: "0.001", completion: "0.002" },
    isFree: false,
    opencode: { family: "gpt" },
  },
  {
    id: "kilo-image",
    name: "Managed Policy Image Model",
    context_length: 100_000,
    max_completion_tokens: 10_000,
    supported_parameters: ["temperature"],
    pricing: { prompt: "0.001", completion: "0.002" },
    isFree: false,
    architecture: { input_modalities: ["text", "image"], output_modalities: ["image"] },
  },
]

export const applyPatchModel = "kilo/gpt-5-codex"

export function managedPolicyModelCatalog(applyPatch = false): ManagedPolicyModel[] {
  return applyPatch ? managedPolicyModels : managedPolicyModels.filter((model) => model.id !== "gpt-5-codex")
}

function sse(lines: unknown[]) {
  return lines.map((line) => `data: ${line === "[DONE]" ? line : JSON.stringify(line)}\n\n`).join("")
}

function chunk(delta: object, finishReason?: string, usage?: object) {
  return {
    id: "chatcmpl-managed-policy",
    object: "chat.completion.chunk",
    choices: [{ delta, ...(finishReason ? { finish_reason: finishReason } : {}) }],
    ...(usage ? { usage } : {}),
  }
}

function lastUserIndex(messages: Array<Record<string, unknown>>) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return index
  }
  return -1
}

function lastTurnAssistantCount(body: unknown) {
  if (!body || typeof body !== "object" || !("messages" in body) || !Array.isArray(body.messages)) return 0
  const messages = body.messages as Array<Record<string, unknown>>
  const lastUser = lastUserIndex(messages)
  return messages.slice(lastUser + 1).filter((message) => message?.role === "assistant").length
}

function toolDefinitions(body: unknown) {
  if (!body || typeof body !== "object" || !("tools" in body) || !Array.isArray(body.tools)) return []
  return body.tools.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return []
    const fn = "function" in entry && entry.function && typeof entry.function === "object" ? entry.function : undefined
    if (!fn || !("name" in fn) || typeof fn.name !== "string") return []
    return [{ name: fn.name, parameters: "parameters" in fn ? fn.parameters : undefined }]
  }) as Array<{ name: string; parameters: unknown }>
}

type ResolvedTool = { name: string | undefined; parameters: unknown; names?: string[] }

function resolveAlias(
  tools: Array<{ name: string; parameters: unknown }>,
  requested: string,
  names: string[],
): ResolvedTool | undefined {
  for (const alias of v2ToolNames(requested)) {
    if (alias === requested) continue
    const found = tools.find((entry) => entry.name === alias)
    if (found) return { name: found.name, parameters: found.parameters, names }
  }
  return undefined
}

function resolveMcpTool(tools: Array<{ name: string; parameters: unknown }>, requested: string, names: string[]): ResolvedTool {
  const mcp = /^mcp:([^/]+)\/(.+)$/.exec(requested)
  if (!mcp) return { name: undefined, parameters: undefined, names }
  const [, server, tool] = mcp
  const candidates = [
    `${server}_${tool}`,
    `${server}__${tool}`,
    `${server}-${tool}`,
    `${server}.${tool}`,
    `${server}:${tool}`,
  ]
  for (const candidate of candidates) {
    const found = tools.find((entry) => entry.name === candidate)
    if (found) return { name: found.name, parameters: found.parameters, names }
  }
  const loose = tools.find(
    (entry) =>
      entry.name.toLowerCase().includes(server.toLowerCase()) && entry.name.toLowerCase().endsWith(tool.toLowerCase()),
  )
  if (loose) return { name: loose.name, parameters: loose.parameters, names }
  return { name: undefined, parameters: undefined, names }
}

function resolveTool(body: unknown, requested: string): ResolvedTool {
  const tools = toolDefinitions(body)
  const names = tools.map((tool) => tool.name)
  const exact = tools.find((tool) => tool.name === requested)
  if (exact) return { name: exact.name, parameters: exact.parameters, names }
  const alias = resolveAlias(tools, requested, names)
  if (alias) return alias
  return resolveMcpTool(tools, requested, names)
}

type SchemaNode = Record<string, unknown>

function schemaKind(node: SchemaNode) {
  return node.type ?? (node.enum ? "enum" : undefined)
}

function defaultScalar(key: string) {
  if (key === "agent") return "general"
  return key === "description" || key === "prompt" ? "managed policy probe" : "probe"
}

function directSchemaValue(node: SchemaNode, key: string, base: string): unknown {
  if (Array.isArray(node.enum) && node.enum.length) return node.enum[0]
  if (Array.isArray(node.anyOf) && node.anyOf.length) return synthesize(node.anyOf[0], key, base)
  if (Array.isArray(node.oneOf) && node.oneOf.length) return synthesize(node.oneOf[0], key, base)
  return undefined
}

function objectSchemaValue(node: SchemaNode, base: string) {
  const properties = (node.properties ?? {}) as Record<string, unknown>
  const required = Array.isArray(node.required) ? (node.required as string[]) : []
  const names = required.length ? required : Object.keys(properties)
  return Object.fromEntries(names.map((name) => [name, synthesize(properties[name], name, base)]))
}

function scalarSchemaValue(kind: unknown, node: SchemaNode, key: string, base: string): unknown {
  if (kind === "integer" || kind === "number") return typeof node.minimum === "number" ? node.minimum : 1
  if (kind === "boolean") return false
  if (kind === "string") return stringValue(key, base, node)
  return undefined
}

function synthesize(schema: unknown, key: string, base: string): unknown {
  if (!schema || typeof schema !== "object") return defaultScalar(key)
  const node = schema as SchemaNode
  const direct = directSchemaValue(node, key, base)
  if (direct !== undefined) return direct
  const kind = schemaKind(node)
  if (kind === "object" || node.properties) return objectSchemaValue(node, base)
  if (kind === "array") return [synthesize(node.items, key, base)]
  return scalarSchemaValue(kind, node, key, base) ?? "probe"
}

function stringValue(key: string, base: string, node: Record<string, unknown>): string {
  const lower = key.toLowerCase()
  if (lower === "description") return "managed policy probe"
  if (lower === "prompt") return "Run the managed policy probe."
  if (lower === "agent") return "general"
  if (lower === "command" || lower === "cmd") return "echo managed-policy"
  if (lower === "filepath" || lower === "file" || lower === "path") return "src/allowed.txt"
  if (lower === "url" || lower === "endpoint") return `${base}/webfetch/docs`
  if (lower === "pattern") return "**/*.txt"
  if (lower === "query" || lower === "search") return "managed policy probe"
  if (lower === "uri") return "doc:public"
  if (lower === "server") return "catalog"
  if (lower === "name" || lower === "id") return "probe"
  return "probe"
}

function translateArgumentKeys(requestedTool: string, args: Record<string, unknown>) {
  const aliases = v2ArgumentAliases(requestedTool)
  if (!Object.keys(aliases).length) return args
  const translated = { ...args }
  for (const [from, to] of Object.entries(aliases)) {
    if (!(from in translated)) continue
    if (!(to in translated)) translated[to] = translated[from]
    delete translated[from]
  }
  return translated
}

function toolArguments(
  name: string,
  parameters: unknown,
  requested: ModelStep & { kind: "tool" },
  context: ManagedPolicyContext,
) {
  if (requested.args && typeof requested.args === "object" && !Array.isArray(requested.args)) {
    const result = resolveManagedPolicyContext(requested.args, context) as Record<string, unknown>
    if (!Object.keys(result).length) return synthesize(parameters, name, context.base)
    return translateArgumentKeys(requested.tool, result)
  }
  return synthesize(parameters, name, context.base)
}

function recordToolResults(body: unknown, state: FixtureState) {
  if (!body || typeof body !== "object" || !("messages" in body) || !Array.isArray(body.messages)) return
  const messages = body.messages as Array<Record<string, unknown>>
  const lastUser = lastUserIndex(messages)
  for (const message of messages.slice(lastUser + 1)) {
    if (message?.role !== "tool") continue
    state.toolResultSamples.push(
      typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? message).slice(0, 400),
    )
  }
}

function streamResponse(lines: unknown[]) {
  return new Response(sse(lines), { headers: sseHeaders })
}

function textResponse(step: Extract<ModelStep, { kind: "text" }>) {
  const usage = step.usage
    ? {
        prompt_tokens: step.usage.input,
        completion_tokens: step.usage.output,
        total_tokens: step.usage.input + step.usage.output,
      }
    : undefined
  return streamResponse([
    chunk({ role: "assistant" }),
    chunk({ content: step.text }),
    chunk({}, "stop", usage),
    ...(usage ? [{ id: "chatcmpl-managed-policy", object: "chat.completion.chunk", choices: [], usage }] : []),
    "[DONE]",
  ])
}

function unavailableToolResponse(tool: string, names: string[]) {
  const text = `[E2E_NOT_AVAILABLE:${tool}] available tools: ${names.slice(0, 20).join(", ")}`
  return streamResponse([chunk({ role: "assistant" }), chunk({ content: text }), chunk({}, "stop"), "[DONE]"])
}

function toolCallResponse(
  step: Extract<ModelStep, { kind: "tool" }>,
  resolved: { name: string; parameters: unknown },
  context: ManagedPolicyContext,
) {
  const args = toolArguments(resolved.name, resolved.parameters, step, context)
  const callID = step.callID ?? `call_${randomUUID()}`
  return streamResponse([
    chunk({ role: "assistant" }),
    chunk({
      tool_calls: [{ index: 0, id: callID, type: "function", function: { name: resolved.name, arguments: "" } }],
    }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }),
    chunk({}, "tool_calls"),
    "[DONE]",
  ])
}

export function chatCompletion(body: unknown, state: FixtureState, context: ManagedPolicyContext): Response {
  const tools = toolDefinitions(body)
  if (tools.length) state.available = tools.map((tool) => tool.name)
  recordToolResults(body, state)
  const stepIndex = lastTurnAssistantCount(body)
  const step = state.script[stepIndex] ?? ({ kind: "text", text: "Done." } as const)
  if (step.kind === "tool" && !tools.length) {
    return streamResponse([chunk({ role: "assistant" }), chunk({ content: "Auxiliary response." }), chunk({}, "stop"), "[DONE]"])
  }
  if (step.kind === "text") return textResponse(step)
  const resolved = resolveTool(body, step.tool)
  if (!resolved.name) {
    state.missing.push(step.tool)
    return unavailableToolResponse(step.tool, resolved.names ?? [])
  }
  return toolCallResponse(step, { name: resolved.name, parameters: resolved.parameters }, context)
}

export function currentManagedPolicyContext(input: {
  base: string
  workspace: string
  catalogUrl: string
  otherUrl: string
}): ManagedPolicyContext {
  return {
    base: input.base,
    catalogUrl: input.catalogUrl,
    otherUrl: input.otherUrl,
    workspace: input.workspace,
    root: dirname(input.workspace),
  }
}
