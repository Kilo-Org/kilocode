import type { Hooks, Plugin } from "@kilocode/plugin"
import * as Log from "@opencode-ai/core/util/log"
import { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL } from "./catalog"
import { discoverModels, type DiscoverOptions } from "./discovery"

export { CatalogProvider, overlay, PROVIDER_ID, SERVING_URL }

const log = Log.create({ service: "tinker-provider" })

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function resolveKey(
  auth: { type: string; key?: string } | undefined,
  provider: { env?: readonly string[]; options?: Record<string, unknown> },
): string | undefined {
  if (auth?.type === "api" && text(auth.key)) return text(auth.key)
  const configured = text(provider.options?.apiKey)
  if (configured) return configured
  for (const name of provider.env?.length ? provider.env : ["TINKER_API_KEY"]) {
    const value = text(process.env[name])
    if (value) return value
  }
  return undefined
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
        const key = resolveKey(ctx.auth, provider)
        try {
          const next = await discoverModels({
            apiKey: key,
            servingUrl: text(provider.options?.baseURL) ?? SERVING_URL,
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
