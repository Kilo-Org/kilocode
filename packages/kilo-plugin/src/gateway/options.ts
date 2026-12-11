export * as GatewayOptions from "./options.js"

import type { KiloModels } from "@kilocode/gateway-core"
import type { Model } from "@opencode/core/model"
import { Variant } from "@opencode/core/variant"
import { define } from "@opencode/plugin/effect/plugin"
import { Effect, Option, Schema } from "effect"

// Config model transforms run after the Gateway. Normalize their final settings before native hooks read them.
export const Plugin = define({
  id: "kilocode.gateway.options",
  effect: Effect.fn(function* (ctx) {
    // Account selection reads the token and organization from config and sends them as headers. Left in the
    // provider settings, they would serialize into every request body.
    yield* ctx.provider.transform((editor) => {
      if (!editor.get("kilo")) return
      editor.update("kilo", (provider) => {
        if (!provider.settings) return
        const { kilocodeToken: _token, kilocodeOrganizationId: _organization, ...settings } = provider.settings
        provider.settings = settings
      })
    })
    yield* ctx.model.transform((editor) => {
      for (const model of editor.list("kilo")) {
        const provider =
          model.package === "@opencode/ai/providers/anthropic"
            ? "anthropic"
            : model.package === "@opencode/ai/providers/google"
              ? "google"
              : model.package === "@opencode/ai/providers/openai"
                ? "openai"
                : model.package === "@opencode/ai/providers/openai-compatible"
                  ? "openai-compatible"
                  : undefined
        if (!provider) continue
        model.settings = {
          ...model.settings,
          ...request(provider, [editor.provider.get("kilo")?.provider.settings, model.settings]),
        }
        for (const variant of model.variants) {
          if (variant.settings) variant.settings = lower(provider, variant.settings)
        }
      }
    })
  }),
})

const decode = Schema.decodeUnknownOption(
  Schema.Struct({
    reasoning: Schema.optionalKey(
      Schema.Struct({
        enabled: Schema.optionalKey(Schema.Boolean),
        effort: Schema.optionalKey(Schema.String),
        max_tokens: Schema.optionalKey(Schema.Unknown),
      }),
    ),
    verbosity: Schema.optionalKey(Schema.String),
  }),
)

// Main's kiloProviderOptions accepts the shared Gateway contract for every dialect.
// Native settings remain authoritative when they are supplied explicitly.
export function lower(provider: KiloModels.AISDKProvider | undefined, options: Readonly<Record<string, unknown>>) {
  const shared = Option.getOrUndefined(decode(options))
  if (!shared || !provider || provider === "openrouter") return { ...options }
  if (provider === "anthropic")
    return {
      ...(shared.reasoning?.enabled !== undefined
        ? { thinking: { type: shared.reasoning.enabled ? "adaptive" : "disabled" } }
        : {}),
      ...(shared.verbosity !== undefined ? { effort: shared.verbosity } : {}),
      ...options,
    }
  // generateContent has no verbosity setting.
  if (provider === "google") {
    const thinkingConfig = shared.reasoning === undefined ? undefined : geminiThinking(shared.reasoning)
    return { ...(thinkingConfig ? { thinkingConfig } : {}), ...options }
  }
  return {
    ...(shared.reasoning?.effort !== undefined ? { reasoningEffort: shared.reasoning.effort } : {}),
    ...(shared.verbosity !== undefined ? { textVerbosity: shared.verbosity } : {}),
    ...(provider === "openai" && shared.reasoning?.enabled !== undefined
      ? { forceReasoning: shared.reasoning.enabled }
      : {}),
    ...options,
  }
}

// The Gateway's own Gemini mapping: off is a zero budget, and Gemini's highest thinking level serves xhigh and max.
function geminiThinking(reasoning: { enabled?: boolean; effort?: string; max_tokens?: unknown }) {
  const effort = reasoning.effort?.trim().toLowerCase() || undefined
  const budget = Number.isInteger(reasoning.max_tokens) && Number(reasoning.max_tokens) >= 0 ? Number(reasoning.max_tokens) : undefined
  if (reasoning.enabled === false || effort === "none" || (effort === undefined && budget === 0))
    return { includeThoughts: false, thinkingBudget: 0 }
  if (effort !== undefined)
    return { includeThoughts: true, thinkingLevel: effort === "xhigh" || effort === "max" ? "HIGH" : effort.toUpperCase() }
  if (budget !== undefined) return { includeThoughts: true, thinkingBudget: budget }
  if (reasoning.enabled) return { includeThoughts: true }
  return undefined
}

export function request(
  provider: KiloModels.AISDKProvider | undefined,
  layers: readonly (Readonly<Record<string, unknown>> | undefined)[],
) {
  const keys = new Set([
    "reasoning",
    "verbosity",
    "thinking",
    "effort",
    "reasoningEffort",
    "textVerbosity",
    "forceReasoning",
    "thinkingConfig",
    "store",
  ])
  return Object.assign(
    {},
    ...layers.map((layer) =>
      lower(provider, Object.fromEntries(Object.entries(layer ?? {}).filter(([key]) => keys.has(key)))),
    ),
  )
}

// kilo_port(gateway:742c02b40457) v1 kilo.ts created one Kilo SDK for all models; v2 picks the dialect per model.
export function packageFor(aiSDKProvider?: KiloModels.AISDKProvider): string {
  if (aiSDKProvider === "anthropic") return "@opencode/ai/providers/anthropic"
  if (aiSDKProvider === "google") return "@opencode/ai/providers/google"
  if (aiSDKProvider === "openai") return "@opencode/ai/providers/openai"
  if (aiSDKProvider === "openai-compatible") return "@opencode/ai/providers/openai-compatible"
  // kilo_port(gateway:0278ba0eb6aa) v1 sent Gateway provider options under the `openrouter` key.
  return "@opencode/ai/providers/openrouter"
}

// The Gateway's Gemini contract has its own thinking levels and turns reasoning off with a zero budget, unlike the
// generic Gemini variants. Gemini variants use the shared Gateway shape and lower it like the legacy Gateway variants.
export function variants(source: KiloModels.Model, base: Model.Info, supports?: readonly Variant.Support[]) {
  if (source.aiSDKProvider !== "google") return Variant.resolve(base, supports)
  return Variant.resolve({ ...base, package: packageFor() }, supports).map((variant) => ({
    ...variant,
    settings: lower(source.aiSDKProvider, variant.settings ?? {}),
  }))
}
