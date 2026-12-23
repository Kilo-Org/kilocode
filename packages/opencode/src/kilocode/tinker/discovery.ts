import type { Model } from "@kilocode/sdk/v2"
import { discoverEntries, type DiscoverOptions } from "@opencode-ai/core/kilocode/tinker/discovery"
import { SERVING_URL, toModel } from "./catalog"

export * from "@opencode-ai/core/kilocode/tinker/discovery"

/** v1 projection of the shared Tinker discovery: entries keyed by model ID in discovery order. */
export async function discoverModels(opts: DiscoverOptions): Promise<Record<string, Model>> {
  const url = (opts.servingUrl ?? SERVING_URL).replace(/\/+$/, "")
  const entries = await discoverEntries(opts)
  return Object.fromEntries(entries.map((entry) => [entry.id, toModel(entry, url)]))
}
