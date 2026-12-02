import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"

function withoutKilo(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("kilo" in value)) return value
  const copy: { kilo?: unknown } = { ...value }
  delete copy.kilo
  return copy
}

export function publicAccountConfig<T extends { provider?: unknown; indexing?: unknown }>(config: T): T {
  if (!usesManagedKiloAccount()) return config
  const provider = withoutKilo(config.provider)
  const indexing = withoutKilo(config.indexing)
  if (provider === config.provider && indexing === config.indexing) return config
  return { ...config, provider, indexing }
}
