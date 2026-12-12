import type { Hooks, Plugin } from "@kilocode/plugin"
import * as Log from "@opencode-ai/core/util/log"
import { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL } from "./catalog"
import { discoverModels, type DiscoverOptions } from "./discovery"

export { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL }

const log = Log.create({ service: "tinker-provider" })

function resolveKey(auth: { type: string; key?: string } | undefined): string | undefined {
  if (auth?.type === "api" && auth.key?.trim()) return auth.key.trim()
  const env = process.env.TINKER_API_KEY?.trim()
  return env || undefined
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
