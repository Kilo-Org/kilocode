// kilocode_change - new file

/**
 * Helpers for the `auto` reasoning variant.
 *
 * `auto` is stored as an empty variant so merging it adds nothing. Providers can
 * still force an effort through their base defaults (gpt-5 defaults to medium,
 * gemini-3 to high), so the request pipeline also strips those base keys when
 * `auto` is selected.
 */

const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"])

type Variants = Record<string, Record<string, any>>

/** Whether config explicitly removes the auto variant. */
export function autoDisabled(variants: unknown): boolean {
  if (!variants || typeof variants !== "object" || Array.isArray(variants)) return false
  const auto = (variants as Record<string, unknown>).auto
  if (auto === null) return true
  return typeof auto === "object" && auto !== null && (auto as Record<string, unknown>).disabled === true
}

/** Whether a variant enables provider-native adaptive thinking. */
function isAdaptive(variant: unknown): boolean {
  if (!variant || typeof variant !== "object") return false
  const config = variant as Record<string, any>
  return (
    config.reasoningConfig?.type === "adaptive" ||
    config.thinking?.type === "adaptive" ||
    config.modelParams?.thinking?.type === "adaptive"
  )
}

/** Keep `auto` in sync with the effort variants that remain available. */
export function withAuto(variants: Variants, disabled = false): Variants {
  const effort = Object.keys(variants).some((name) => name !== "auto" && EFFORTS.has(name))
  if (disabled || !effort) {
    if (!("auto" in variants)) return variants
    const rest = { ...variants }
    delete rest.auto
    return rest
  }
  if ("auto" in variants && Object.keys(variants.auto).length === 0) return variants
  // Anthropic-family models on Bedrock, native Anthropic/Vertex, gateways, and SAP
  // need an explicit adaptive-thinking flag to think at all. Reuse the variant's
  // adaptive config but clear its effort so Auto still thinks.
  const adaptive = Object.values(variants).find((variant) => isAdaptive(variant))
  return { ...variants, auto: adaptive ? clearReasoningEffort(adaptive) : {} }
}

/** Return options with forced reasoning effort keys removed. */
export function clearReasoningEffort(options: Record<string, any>): Record<string, any> {
  const next = { ...options }
  delete next.reasoningEffort
  delete next.reasoning_effort
  delete next.effort
  if (next.reasoning && typeof next.reasoning === "object") {
    next.reasoning = { ...next.reasoning }
    delete next.reasoning.effort
  }
  if (next.thinkingConfig && typeof next.thinkingConfig === "object") {
    next.thinkingConfig = { ...next.thinkingConfig }
    delete next.thinkingConfig.thinkingLevel
  }
  if (next.reasoningConfig && typeof next.reasoningConfig === "object") {
    next.reasoningConfig = { ...next.reasoningConfig }
    delete next.reasoningConfig.maxReasoningEffort
  }
  if (next.modelParams && typeof next.modelParams === "object") {
    next.modelParams = { ...next.modelParams }
    const outputConfig = next.modelParams.output_config
    if (outputConfig && typeof outputConfig === "object") {
      next.modelParams.output_config = { ...outputConfig }
      delete next.modelParams.output_config.effort
      if (Object.keys(next.modelParams.output_config).length === 0) delete next.modelParams.output_config
    }
  }
  return next
}
