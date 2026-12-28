import type { Hooks, Plugin } from "@kilocode/plugin"
import * as Log from "@opencode-ai/core/util/log"
import { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL } from "./catalog"
import { discoverModels, type DiscoverOptions } from "./discovery"

export { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL }

const log = Log.create({ service: "tinker-provider" })

// Discovery runs automatically on Provider.list(), so it only sends stored or TINKER_API_KEY
// credentials, and only to Tinker's own endpoints. Config-controlled URLs and env names are not
// used here: a checked-in project config must not be able to route a secret to another host.
function resolveKey(auth: { type: string; key?: string } | undefined): string | undefined {
  if (auth?.type === "api" && auth.key?.trim()) return auth.key.trim()
  return process.env.TINKER_API_KEY?.trim() || undefined
}

export function hooks(
  overrides?: Pick<DiscoverOptions, "servingUrl" | "restUrl" | "serverlessUrl" | "now" | "cache" | "fetch">,
): Hooks {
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
        const key = resolveKey(ctx.auth)
        try {
          const next = await discoverModels({
            apiKey: key,
            servingUrl: SERVING_URL,
            ...(overrides ? { cache: false, ...overrides } : {}),
          })
          if (Object.keys(next).length > 0) return next
        } catch (err) {
          log.warn("Tinker model discovery failed; falling back to catalog defaults", {
            error: err instanceof Error ? err.message : String(err),
          })
        }
        return provider.models
      },
    },
  }
}

export const TinkerPlugin: Plugin = async () => hooks()
