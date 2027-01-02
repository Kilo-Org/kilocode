import type { AnthropicProviderOptions } from "@ai-sdk/anthropic"
import type { OpenAIResponsesProviderOptions } from "@ai-sdk/openai"
import type { OpenAICompatibleProviderOptions } from "@ai-sdk/openai-compatible"
import type { OpenRouterProviderOptions } from "@openrouter/ai-sdk-provider"

export function kiloProviderOptions(
  options: { [x: string]: any },
  claude?: { byDefault: boolean; summarized: boolean },
) {
  const result: Record<string, any> = {}
  const openrouter = options as OpenRouterProviderOptions & {
    verbosity?: "high" | "medium" | "low"
  }
  result.openrouter = openrouter
  result.openai = {
    reasoningEffort:
      openrouter.reasoning && "effort" in openrouter.reasoning ? openrouter.reasoning?.effort : undefined,
    textVerbosity: openrouter.verbosity,
    store: false,
    forceReasoning: openrouter.reasoning?.enabled,
  } satisfies OpenAIResponsesProviderOptions
  // Default-thinking Claude models still need explicit thinking controls for Auto.
  // Preserve the model's choice of effort and only disable thinking on an explicit toggle.
  const thinking =
    openrouter.reasoning?.enabled === false
      ? ({ type: "disabled" } as const)
      : openrouter.reasoning?.enabled === true || claude?.byDefault
        ? ({
            type: "adaptive",
            ...(claude && { blockBinding: { prefixMismatchBehavior: "drop_block" as const } }),
            ...(claude?.summarized && { display: "summarized" as const }),
          } as const)
        : undefined
  result.anthropic = {
    ...(thinking ? { thinking } : {}),
    effort: openrouter.verbosity,
  } satisfies AnthropicProviderOptions
  result.openaiCompatible = {
    reasoningEffort:
      openrouter.reasoning && "effort" in openrouter.reasoning ? openrouter.reasoning?.effort : undefined,
    textVerbosity: openrouter.verbosity,
  } satisfies OpenAICompatibleProviderOptions
  return result
}
