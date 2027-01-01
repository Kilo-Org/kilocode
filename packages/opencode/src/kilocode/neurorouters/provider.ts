import type { Hooks, Plugin } from "@kilocode/plugin"
import * as Log from "@opencode-ai/core/util/log"
import { API_URL, CatalogProvider, ENV_VAR, overlay, PROVIDER_ID } from "./catalog"
import { discoverModels, type DiscoverOptions } from "./discovery"

export { API_URL, CatalogProvider, ENV_VAR, overlay, PROVIDER_ID }

const log = Log.create({ service: "neurorouters-provider" })

// Discovery runs automatically on Provider.list(), so it only sends stored credentials
// or NEUROROUTERS_API_KEY, and only to NeuroRouters' own API endpoint.
function resolveApiKey(auth: { type: string; key?: string } | undefined): string | undefined {
  if (auth?.type === "api" && auth.key?.trim()) return auth.key.trim()
  return process.env[ENV_VAR]?.trim() || undefined
}

export function hooks(overrides?: Pick<DiscoverOptions, "apiUrl" | "now" | "cache" | "fetch">): Hooks {
  return {
    auth: {
      provider: PROVIDER_ID,
      methods: [
        {
          type: "api",
          label: "API key",
        },
      ],
    },
    provider: {
      id: PROVIDER_ID,
      async models(provider, ctx) {
        const key = resolveApiKey(ctx.auth)
        try {
          const next = await discoverModels({
            apiKey: key,
            apiUrl: API_URL,
            ...(overrides ? { cache: false, ...overrides } : {}),
          })
          if (Object.keys(next).length > 0) return next
        } catch (err) {
          log.warn("NeuroRouters model discovery failed; falling back to catalog defaults", {
            error: err instanceof Error ? err.message : String(err),
          })
        }
        return provider.models
      },
    },
  }
}

export const NeuroRoutersPlugin: Plugin = async () => hooks()
