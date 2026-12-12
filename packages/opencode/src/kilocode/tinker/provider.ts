import type { Hooks, Plugin } from "@kilocode/plugin"
import { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL } from "./catalog"
import { discoverModels, type DiscoverOptions } from "./discovery"

export { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL }

function resolveKey(auth: { type: string; key?: string } | undefined): string | undefined {
  if (auth?.type === "api" && auth.key?.trim()) return auth.key.trim()
  const env = process.env.TINKER_API_KEY?.trim()
  return env || undefined
}

function resolveUrl(options: Record<string, unknown> | undefined): string {
  const custom = options?.baseURL
  return typeof custom === "string" && custom.trim() ? custom.trim() : SERVING_URL
}

export function hooks(overrides?: Pick<DiscoverOptions, "restUrl" | "serverlessUrl" | "now" | "fetch">): Hooks {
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
        const url = resolveUrl(provider.options)
        const next = await discoverModels({
          apiKey: key,
          servingUrl: url,
          ...overrides,
        })
        if (Object.keys(next).length > 0) return next
        return provider.models
      },
    },
  }
}

export const TinkerPlugin: Plugin = async () => hooks()
