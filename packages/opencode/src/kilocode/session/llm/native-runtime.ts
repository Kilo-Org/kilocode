import { asSchema, type Tool } from "ai"

/** Validate native tool arguments with the original tool schema before execution. */
export async function validateNativeToolArguments(item: Tool, args: unknown) {
  const schema = asSchema(item.inputSchema)
  if (!schema.validate) return args
  const result = await schema.validate(args)
  if (!result.success) throw result.error
  return result.value
}
