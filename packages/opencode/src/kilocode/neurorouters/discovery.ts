import type { Model } from "@kilocode/sdk/v2"
import {
  clearDiscoveryCache,
  discoverModels as discoverCoreModels,
  type DiscoverOptions,
} from "@opencode-ai/core/kilocode/neurorouters/discovery"
import { API_URL, toModel } from "./catalog"

export { clearDiscoveryCache, type DiscoverOptions }

/** v1 projection of the shared NeuroRouters discovery keyed by model ID. */
export async function discoverModels(opts: DiscoverOptions = {}): Promise<Record<string, Model>> {
  const url = (opts.apiUrl ?? API_URL).replace(/\/+$/, "")
  const entries = await discoverCoreModels(opts)
  return Object.fromEntries(entries.map((entry) => [entry.id, toModel(entry, url)]))
}
