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

/** Keep `auto` in sync with the effort variants that remain available. */
export function withAuto(variants: Variants): Variants {
  const effort = Object.keys(variants).some((name) => name !== "auto" && EFFORTS.has(name))
  if (!effort) {
    if (!("auto" in variants)) return variants
    const rest = { ...variants }
    delete rest.auto
    return rest
  }
  if ("auto" in variants && Object.keys(variants.auto).length === 0) return variants
  return { ...variants, auto: {} }
}

/** Remove forced reasoning effort keys so the provider and model decide. */
export function clearReasoningEffort(options: Record<string, any>) {
  delete options.reasoningEffort
  delete options.reasoning_effort
  delete options.effort
  if (options.reasoning && typeof options.reasoning === "object") delete options.reasoning.effort
  if (options.thinkingConfig && typeof options.thinkingConfig === "object")
    delete options.thinkingConfig.thinkingLevel
  if (options.reasoningConfig && typeof options.reasoningConfig === "object")
    delete options.reasoningConfig.maxReasoningEffort
}
