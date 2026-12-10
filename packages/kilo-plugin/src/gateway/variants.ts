export * as GatewayVariants from "./variants.js"

import type { KiloModels } from "@kilocode/gateway-core"
import { ConfigIntegration } from "@opencode/core/config/integration"
import { Variant } from "@opencode/core/variant"
import type { Entry } from "@opencode/schema/config"
import { Model } from "@opencode/schema/model"
import { GatewayOptions } from "./options.js"

// kilo_port(gateway:59f57027c538) The Gateway's reasoning_options win; its `variants` are the legacy v1 shape, so they
// only apply when reasoning_options is absent (e.g. admin-authored custom LLM variants).
export function fromModel(source: KiloModels.Model, base: Model.Info): Model.Info["variants"] {
  if (source.reasoningOptions) {
    if (!source.reasoning) return []
    return Variant.resolve(base, source.reasoningOptions)
  }
  if (source.variants && Object.keys(source.variants).length > 0)
    return Object.entries(source.variants)
      // The native picker owns "default"; empty IDs cannot select a variant.
      .filter(([name]) => name !== "" && name !== "default")
      .map(([name, options]) => ({
        id: Model.VariantID.make(name),
        settings: GatewayOptions.lower(source.aiSDKProvider, options),
      }))
  return source.reasoning ? Variant.resolve(base) : []
}

// Config variants overlay this list after the Gateway derives it, so an explicitly configured `instant` must suppress
// the legacy fallback instead of inheriting the toggle off settings through the overlay's deep merge.
export function configuredInstant(entries: readonly Entry[], providerID: string): readonly string[] {
  const models = new Set<string>()
  for (const entry of entries)
    // Integration documents overlay through their integration plugin, not the config provider overlay.
    if (entry.type === "document" && !(entry instanceof ConfigIntegration.Document))
      for (const [modelID, model] of Object.entries(entry.info.providers?.[providerID]?.models ?? {}))
        if (model.variants?.some((variant) => variant.id === "instant")) models.add(modelID)
  return [...models].sort()
}

// A stored selection may carry `instant`, the legacy off control the picker read from `opencode.variants`. v2 derives
// the toggle pair from `reasoning_options` as `none` / `thinking`. The fallback is added after the provider fold, and
// only to the catalog entry: a configured model that renames the entry, or defines its own `instant`, keeps its own
// variants instead of inheriting the toggle off settings.
export function instantAlias(
  base: Model.Info,
  options: readonly KiloModels.ReasoningOption[],
): Model.Info["variants"][number] | undefined {
  const toggle = options.filter((option) => option.type === "toggle")
  if (toggle.length === 0) return
  const off = Variant.resolve(base, toggle).find((variant) => variant.id === Model.VariantID.make("none"))
  if (!off) return
  return { ...off, id: Model.VariantID.make("instant") }
}
